import asyncio
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from orchestrator import (Scheduler, State, MockAdapter, invalidate_run, resume_scheduler,
                          inspect_status, amend_run, validate_plan)
from durability import revision, read_revision, dispatch_count, RunLock, config_get
from execution import repo_config, git
from lifecycle import MockLifecycle
from objective import ObjectiveReviewer
from test_lifecycle import task, action, decision, FixtureLifecycle, StructuredBackend
from test_adversarial import REQ, OBJ, final_review

RUNTIME=Path(__file__).resolve().parents[1]


def stored_options():
    return dict(backend='mock',model=None,terra_model=None,reviewer_model=None,second_reviewer_model=None,
                planning_timeout=180,semantic_attempts=2,sol_model=None,resume_workers=False,
                allow_local_tests=False,lifecycle_enabled=False)


def checks_for(argv, name='*'):
    return {'tasks':{name:[{'argv':argv,'timeout':10}]}}


class HardenedRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)/'run'

    def execute(self,tasks,adapter=None,**kw):
        s=Scheduler(self.root,{'tasks':tasks},adapter or MockAdapter(),configuration=stored_options(),**kw)
        rows=asyncio.run(asyncio.wait_for(s.run(),10))
        return s,rows

    def state(self):
        s=State(self.root/'state.db'); self.addCleanup(s.close); return s

    def test_selective_invalidation_and_revision_binding(self):
        self.execute([task('a'),task('b',['a']),task('c',['b']),task('unrelated')])
        state=self.state(); old={n:revision(state.db,n) for n in state.rows()}
        self.assertEqual(json.loads(old['b']['inputs']),{'a':old['a']['revision_id']})
        affected=invalidate_run(self.root,['a'],'wrong upstream result')
        self.assertEqual(affected,{'a','b','c'})
        self.assertEqual(state.rows()['unrelated']['status'],'DONE')
        self.assertIsNone(revision(state.db,'a'))
        self.assertFalse(inspect_status(self.root)[1])
        self.assertEqual(read_revision(self.root,old['a']),b'a')
        rows=asyncio.run(resume_scheduler(self.root).run())
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()))
        new={n:revision(state.db,n) for n in rows}
        self.assertEqual(new['unrelated']['revision_id'],old['unrelated']['revision_id'])
        self.assertNotEqual(new['a']['revision_id'],old['a']['revision_id'])
        self.assertEqual(json.loads(new['b']['inputs']),{'a':new['a']['revision_id']})
        self.assertEqual(dispatch_count(state.db),7)
        self.assertTrue(inspect_status(self.root)[1])

    def test_automatic_upstream_repair_cancels_only_affected_work(self):
        class Repair(MockAdapter):
            def __init__(self): self.interrupted=False
            async def execute(self,t,w,trace):
                if t['id']=='a':
                    (w/'out.txt').write_text('correct' if 'Upstream repair guidance' in t['objective'] else 'wrong')
                elif t['id']=='b':
                    if (w/'inputs/a/out.txt').read_text()=='wrong':
                        raise RuntimeError('upstream is wrong')
                    (w/'out.txt').write_text('b')
                elif t['id']=='c':
                    if (w/'inputs/a/out.txt').read_text()=='wrong':
                        try: await asyncio.sleep(3)
                        except asyncio.CancelledError: self.interrupted=True; raise
                    (w/'out.txt').write_text('c')
                else: await super().execute(t,w,trace)
        adapter=Repair()
        life=FixtureLifecycle([decision(action('b','invalidate_upstream','Correct upstream',[''][:0],['a']))],delay=.02)
        s,rows=self.execute([task('a'),task('b',['a']),task('c',['a']),task('unrelated')],adapter,lifecycle=life,workers=3)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()),rows)
        self.assertTrue(adapter.interrupted)
        self.assertEqual(rows['unrelated']['attempts'],1)
        state=self.state()
        self.assertEqual(state.db.execute("SELECT COUNT(*) FROM revisions WHERE task_id='a'").fetchone()[0],2)
        self.assertEqual(read_revision(self.root,revision(state.db,'a')),b'correct')
        self.assertTrue(s.report_ok)

    def test_invalidates_only_ancestors(self):
        class Broken(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='b': raise RuntimeError('bad')
                await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('b','invalidate_upstream','bad',deps=['unrelated']))])
        _,rows=self.execute([task('a'),task('b',['a']),task('unrelated')],Broken(),lifecycle=life)
        self.assertEqual(rows['b']['status'],'FAILED')
        self.assertEqual(rows['unrelated']['status'],'DONE')
        self.assertEqual(rows['unrelated']['attempts'],1)

    def test_tampered_revision_recomputed_on_resume(self):
        self.execute([task('a'),task('b',['a']),task('c')])
        state=self.state(); a=revision(state.db,'a'); c=revision(state.db,'c')
        (self.root/'revisions'/a['revision_id']/a['artifact_path']).write_text('tampered')
        self.assertFalse(inspect_status(self.root)[1])
        rows=asyncio.run(resume_scheduler(self.root).run())
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()))
        self.assertNotEqual(revision(state.db,'a')['revision_id'],a['revision_id'])
        self.assertEqual(revision(state.db,'c')['revision_id'],c['revision_id'])

    def test_interrupted_attempt_resume_and_stale_lease(self):
        s=Scheduler(self.root,{'tasks':[task('a',max_attempts=2,resources=['gpu'])]},MockAdapter(),configuration=stored_options())
        s.state.transition('a','WAITING','READY'); old=s.state.dispatch('a',['gpu'])
        # Simulate a crash after dispatch but before the attempt completed.
        s.state.close(); s.lock.close()
        rows=asyncio.run(resume_scheduler(self.root).run())
        self.assertEqual(rows['a']['status'],'DONE')
        self.assertEqual(rows['a']['attempts'],2)
        self.assertNotEqual(rows['a']['attempt_id'],old)
        state=self.state()
        self.assertEqual(state.db.execute('SELECT COUNT(*) FROM leases').fetchone()[0],0)
        self.assertFalse(state.transition('a','RUNNING','DONE',attempt_id=old))

    def test_lock_rejects_second_owner(self):
        s=Scheduler(self.root,{'tasks':[task('a')]},MockAdapter(),configuration=stored_options())
        try:
            with self.assertRaisesRegex(ValueError,'active scheduler'): RunLock(self.root)
        finally: s.state.close(); s.lock.close()

    def test_executable_checks_reject_nonfunctional_candidate(self):
        code="from pathlib import Path; assert Path('out.txt').read_text() == 'correct'"
        checks=checks_for([sys.executable,'-c',code])
        s,rows=self.execute([task('a',mock_output='plausible but wrong')],checks=checks,strict_checks=True)
        self.assertEqual(rows['a']['status'],'FAILED')
        self.assertIn('executable check',rows['a']['detail'])
        self.assertFalse(s.report_ok)
        self.assertIsNone(revision(self.state().db,'a'))

    def test_check_evidence_bound_and_candidate_immutable(self):
        checks=checks_for([sys.executable,'-c',"from pathlib import Path; assert Path('out.txt').read_text()=='a'"])
        s,rows=self.execute([task('a')],checks=checks,strict_checks=True)
        r=revision(self.state().db,'a'); e=json.loads(r['checks'])[0]
        self.assertTrue(e['passed']); self.assertEqual(e['artifact_sha256'],r['artifact_sha']); self.assertEqual(e['attempt_id'],r['revision_id'])
        self.assertTrue(s.report_ok)
        self.assertTrue(inspect_status(self.root)[1])
        (self.root/'report.md').write_text('fake success')
        self.assertFalse(inspect_status(self.root)[1])

    def test_check_cannot_mutate_accepted_candidate(self):
        checks=checks_for([sys.executable,'-c',"from pathlib import Path; Path('out.txt').write_text('mutated')"])
        _,rows=self.execute([task('a')],checks=checks)
        self.assertEqual(rows['a']['status'],'FAILED')
        self.assertIn('modified candidate',rows['a']['detail'])

    def test_strict_check_policy_preflight(self):
        with self.assertRaisesRegex(ValueError,'trusted checks'):
            Scheduler(self.root,{'tasks':[task('a')]},MockAdapter(),strict_checks=True)
        self.assertFalse(self.root.exists())

    def test_resource_lease_serializes_and_independent_work_runs(self):
        class Leased(MockAdapter):
            def __init__(self): self.gpu=0; self.concurrent=False
            async def execute(self,t,w,trace):
                if 'gpu' in t.get('resources',[]):
                    assert self.gpu==0; self.gpu+=1
                    await asyncio.sleep(.08); self.gpu-=1
                else:
                    self.concurrent=self.gpu>0
                await super().execute(t,w,trace)
        adapter=Leased()
        _,rows=self.execute([task('a',resources=['gpu']),task('b',resources=['gpu']),task('c')],adapter,workers=3)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()))
        self.assertTrue(adapter.concurrent)

    def test_global_dispatch_limit_survives_invalidation(self):
        self.execute([task('a'),task('b',['a'])],max_dispatches=2)
        invalidate_run(self.root,['a'],'bad')
        s=resume_scheduler(self.root); rows=asyncio.run(s.run())
        self.assertFalse(s.report_ok); self.assertEqual(rows['a']['status'],'FAILED')
        self.assertEqual(dispatch_count(self.state().db),2)

    def test_deadline_cancels_active_attempt_and_fails_closed(self):
        class Slow(MockAdapter):
            async def execute(self,t,w,trace): await asyncio.sleep(5)
        s,rows=self.execute([task('a')],Slow(),max_seconds=1)
        self.assertFalse(s.report_ok); self.assertTrue(s.budget_exhausted); self.assertEqual(rows['a']['status'],'FAILED')

    def test_invariants_propagated_and_amend_preserves_unaffected(self):
        class InvariantAdapter(MockAdapter):
            async def execute(self,t,w,trace):
                assert t['_runtime_invariants']==['Never modify external files']
                await super().execute(t,w,trace)
        self.execute([task('a'),task('b',['a']),task('c')],InvariantAdapter(),invariants=['Never modify external files'])
        state=self.state(); c=revision(state.db,'c')['revision_id']
        affected=amend_run(self.root,{'tasks':[task('a',objective='new objective'),task('b',['a']),task('c')]},'new requirements','approved',['a'])
        self.assertEqual(affected,{'a','b'})
        cfg=config_get(state.db,'runtime');self.assertIn('Never modify external files',cfg['objective'])
        rows=asyncio.run(resume_scheduler(self.root).run())
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()))
        self.assertEqual(c,revision(state.db,'c')['revision_id'])

    def test_secondary_reviewer_veto(self):
        good=final_review([('met',[('a','total=42')],'Total'),('met',[('a','source: ledger')],'Source')])
        bad=final_review([('unmet',[],'Wrong total'),('met',[('a','source: ledger')],'Source')])
        primary=ObjectiveReviewer(StructuredBackend([good])); second_backend=StructuredBackend([bad]); second=ObjectiveReviewer(second_backend)
        s,rows=self.execute([task('a',mock_output='total=42; source: ledger')],lifecycle=FixtureLifecycle(),objective=OBJ,
            requirements=[dict(id=f'R{i+1}',**v) for i,v in enumerate(REQ['requirements'])],reviewer=primary,secondary_reviewer=second)
        self.assertEqual(rows['a']['status'],'DONE'); self.assertFalse(s.objective_ok)
        self.assertNotIn('REVIEWED_SATISFIED',second_backend.calls[0][0])

    def test_code_text_alone_cannot_receive_semantic_success(self):
        backend=StructuredBackend([])
        s,rows=self.execute([task('a',artifact='tool.py',mock_output='print(42)')],lifecycle=FixtureLifecycle(),objective=OBJ,
            requirements=[dict(id=f'R{i+1}',**v) for i,v in enumerate(REQ['requirements'])],reviewer=ObjectiveReviewer(backend),allow_unverified=True)
        self.assertEqual(rows['a']['status'],'DONE')
        self.assertFalse(s.objective_ok)
        self.assertEqual(backend.calls,[])
        report=json.loads((self.root/'report.json').read_text())
        self.assertEqual(report['facts']['objective_review']['status'],'UNVERIFIED')
        self.assertEqual(report['facts']['missing_behavioral_checks'],['a'])

    def test_cooperative_pause_then_resume(self):
        class Pausing(MockAdapter):
            async def execute(inner,t,w,trace):
                if t['id']=='a': (self.root/'pause.request').write_text('pause')
                await super().execute(t,w,trace)
        s,rows=self.execute([task('a'),task('b',['a']),task('c',['b'])],Pausing(),workers=1)
        self.assertEqual(rows['a']['status'],'DONE')
        self.assertEqual(rows['b']['status'],'READY')
        self.assertFalse(s.report_ok)
        self.assertFalse(inspect_status(self.root)[1])
        s=resume_scheduler(self.root); rows=asyncio.run(s.run())
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()))
        self.assertEqual(rows['a']['attempts'],1)

    def test_independent_test_design_is_proposal_only(self):
        from check_review import design_checks
        # A deliberately failing command is saved, never executed by the design service.
        proposed={'commands':[{'target':'a','argv':[sys.executable,'-c','raise SystemExit(99)'],'timeout':5,'purpose':'Distinguish wrong answer'}],'limitations':[]}
        backend=StructuredBackend([REQ,proposed]); folder=Path(self.tmp.name)/'design';folder.mkdir()
        result=asyncio.run(design_checks(ObjectiveReviewer(backend),OBJ,{'tasks':[task('a')]},folder))
        self.assertEqual(result['checks']['tasks']['a'][0]['argv'][-1],'raise SystemExit(99)')
        self.assertTrue((folder/'proposed-checks.json').is_file())
        self.assertFalse(self.root.exists())

    def test_independent_check_adequacy_rejects_trivial_tests(self):
        from check_review import review_checks
        requirements=[dict(id=f'R{i+1}',**v) for i,v in enumerate(REQ['requirements'])]
        result={'coverage':[{'requirement_id':r['id'],'status':'missing','check_ids':[],'reason':'Command does nothing'} for r in requirements],
                'adequacy':'inadequate','reason':'No behavior checked'}
        with self.assertRaisesRegex(ValueError,'test review rejected'):
            asyncio.run(review_checks(ObjectiveReviewer(StructuredBackend([result])),OBJ,requirements,{'tasks':[task('a')]},checks_for([sys.executable,'-c','pass']),Path(self.tmp.name)/'review'))

    @unittest.skipUnless(shutil.which('git'),'Git required')
    def test_git_patch_integration_preserves_source(self):
        source=Path(self.tmp.name)/'source';source.mkdir();git(source,'init');(source/'main.py').write_text('base=1\n');git(source,'add','-A');git(source,'commit','-m','base')
        class Patches(MockAdapter):
            async def execute(self,t,w,trace):
                repo=w/'repo'
                if t['id']=='a': (repo/'a.py').write_text('a=2\n')
                elif t['id']=='b':
                    assert (repo/'a.py').read_text()=='a=2\n'
                    (repo/'b.py').write_text('b=3\n')
        checks={'integration':[{'argv':[sys.executable,'-c',"from pathlib import Path; assert Path('a.py').read_text()=='a=2\\n'; assert Path('b.py').read_text()=='b=3\\n'"],'timeout':5}]}
        s,rows=self.execute([task('a',artifact='a.patch',mode='patch'),task('b',['a'],artifact='b.patch',mode='patch')],Patches(),repository=repo_config(source),checks=checks,strict_checks=True)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()),rows)
        self.assertTrue(s.report_ok); self.assertEqual(s.integration['status'],'PASS'); self.assertTrue(s.integration['checks'][0]['passed'])
        self.assertFalse((source/'a.py').exists());self.assertFalse((source/'b.py').exists())
        self.assertTrue(inspect_status(self.root)[1])

    @unittest.skipUnless(shutil.which('git'),'Git required')
    def test_git_conflicting_patches_fail_closed(self):
        source=Path(self.tmp.name)/'source';source.mkdir();git(source,'init');(source/'same.txt').write_text('base\n');git(source,'add','-A');git(source,'commit','-m','base')
        class Patches(MockAdapter):
            async def execute(self,t,w,trace): (w/'repo/same.txt').write_text(t['id']+'\n')
        s,rows=self.execute([task('a',artifact='a.patch',mode='patch'),task('b',artifact='b.patch',mode='patch')],Patches(),repository=repo_config(source),allow_unverified=True)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()),rows)
        self.assertFalse(s.report_ok);self.assertEqual(s.integration['status'],'FAILED')
        self.assertEqual((source/'same.txt').read_text(),'base\n');self.assertFalse(inspect_status(self.root)[1])

    def test_direct_cli_and_explicit_check_authorization(self):
        base=[sys.executable,str(RUNTIME/'orchestrator.py')]
        plan=Path(self.tmp.name)/'checks.json';plan.write_text(json.dumps(checks_for([sys.executable,'-c','pass'])))
        command=base+['start','simple','--backend','mock','--direct','--artifact','out.txt','--run-dir',str(self.root),'--checks',str(plan)]
        denied=subprocess.run(command,capture_output=True,text=True); self.assertEqual(denied.returncode,2); self.assertFalse(self.root.exists())
        result=subprocess.run(command+['--allow-local-tests'],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(json.loads((self.root/'planning/decision.json').read_text())['route'],'operator_direct')
        denied=subprocess.run(base+['resume',str(self.root)],capture_output=True,text=True); self.assertEqual(denied.returncode,2)

if __name__=='__main__': unittest.main()
