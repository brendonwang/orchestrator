"""End-to-end regression tests for evidence-bound recovery and acceptance."""
import asyncio
import copy
import json
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from contextlib import closing

from check_review import approved_requirement_checks
from durability import config_get, revision
from execution import git, repo_config
from lifecycle import recovery_proposal
from objective import ObjectiveReviewer, validate_final_review, extend_requirements
from orchestrator import Scheduler, MockAdapter, State, inspect_status, validate_plan
from test_lifecycle import FixtureLifecycle, StructuredBackend, task, action, decision
from test_control_loop import FinalLifecycle, accepted, covered, rejected
from test_adversarial import OBJ, LEDGER, plan_review, final_review
from test_hardening import checks_for, stored_options


class EvidenceRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)/'run'

    def execute(self,tasks,adapter=None,life=None,review=None,requirements=None,**kwargs):
        s=Scheduler(self.root,{'tasks':tasks},adapter or MockAdapter(),configuration=stored_options(),
                    lifecycle=life,objective=OBJ,reviewer=ObjectiveReviewer(StructuredBackend(review),attempts=1) if review is not None else None,
                    requirements=requirements if requirements is not None else LEDGER if review is not None else None,**kwargs)
        rows=asyncio.run(asyncio.wait_for(s.run(),15))
        return s,rows,json.loads((self.root/'report.json').read_text())['facts']

    def events(self,kind):
        with closing(sqlite3.connect(self.root/'state.db')) as db:
            return [json.loads(row[0]) for row in db.execute('SELECT payload FROM events WHERE kind=? ORDER BY seq',(kind,))]

    def repo(self):
        p=Path(self.tmp.name)/'source';p.mkdir();git(p,'init');(p/'app.py').write_text('result=0\n');git(p,'add','-A');git(p,'commit','-m','base');return p

    @unittest.skipUnless(shutil.which('git'),'Git required')
    def test_failed_integration_command_is_actionable_and_repaired(self):
        source=self.repo()
        class Patch(MockAdapter):
            async def execute(self,t,w,trace):
                if '_runtime_repair_candidate' in t:
                    candidate=t['_runtime_repair_candidate']
                    assert b'+result=1' in (w/candidate['path']).read_bytes()
                    (w/'repo/app.py').write_text('result=42\n')
                else: (w/'repo/app.py').write_text('result=1\n')
        life=FinalLifecycle([decision(action('a','retry','Correct result=42'))])
        checks={'integration':[{'argv':[sys.executable,'-c',"from pathlib import Path; print('expected result=42'); assert Path('app.py').read_text()=='result=42\\n'"],'timeout':10}]}
        s,rows,facts=self.execute([task('a',artifact='change.patch',mode='patch')],Patch(),life,
                                  repository=repo_config(source),checks=checks)
        self.assertTrue(s.report_ok); self.assertEqual(s.integration['status'],'PASS')
        self.assertEqual(s.rounds,1); self.assertEqual(len(life.packets),1)
        p=life.packets[0];self.assertEqual(p['final_review']['event'],'INTEGRATION_FAILURE')
        failed=p['diagnostics']['integration'];self.assertEqual(failed['configured_checks'],1)
        self.assertFalse(failed['checks'][0]['passed']);self.assertEqual(failed['checks'][0]['check_id'],'@integration:1')
        self.assertIn('expected result=42',failed['checks'][0]['stdout_tail'])
        self.assertEqual(failed['checks'][0]['artifact_sha256'],failed['candidate_sha256'])
        self.assertEqual(failed['inputs'],failed['checks'][0]['inputs'])
        self.assertEqual(len(self.events('INTEGRATION_FAILURE')),1)
        self.assertEqual(len(self.events('worker.repair_candidate')),1)
        self.assertEqual((source/'app.py').read_text(),'result=0\n')
        self.assertTrue(inspect_status(self.root)[1])

    @unittest.skipUnless(shutil.which('git'),'Git required')
    def test_missing_integration_checks_is_not_repairable_by_terra(self):
        source=self.repo()
        class Patch(MockAdapter):
            async def execute(self,t,w,trace): (w/'repo/app.py').write_text('result=42\n')
        life=FinalLifecycle()
        s,rows,facts=self.execute([task('a',artifact='a.patch',mode='patch')],Patch(),life,repository=repo_config(source),allow_unverified=True)
        self.assertFalse(s.objective_ok);self.assertEqual(s.rounds,0);self.assertFalse(life.packets)
        self.assertIn('repository integration',facts['missing_behavioral_checks'])
        self.assertFalse(inspect_status(self.root)[1])

    def test_specific_approved_checks_required_for_each_requirement(self):
        req=[{**r,'verification':'behavioral'} for r in LEDGER]
        commands={'tasks':{'a':[{'argv':[sys.executable,'-c',"from pathlib import Path; assert 'total=42' in Path('out.txt').read_text()"],'timeout':10},
                                 {'argv':[sys.executable,'-c',"from pathlib import Path; assert 'source: ledger' in Path('out.txt').read_text()"],'timeout':10}]}}
        approval={'coverage':[{'requirement_id':'R1','status':'covered','check_ids':['a:1'],'reason':'total check'},
                             {'requirement_id':'R2','status':'covered','check_ids':['a:2'],'reason':'source check'}],
                  'adequacy':'adequate','reason':'both requirements have tests'}
        s,rows,facts=self.execute([task('a',mock_output='total=42; source: ledger')],life=FixtureLifecycle(),review=[accepted()],requirements=req,
                                  checks=commands,check_approval=approval)
        self.assertTrue(s.objective_ok);self.assertTrue(inspect_status(self.root)[1])
        self.assertEqual(facts['objective_review']['coverage'][1]['check_evidence'][0]['check_id'],'a:2')
        self.assertEqual(facts['approved_requirement_checks']['R2'][0]['check_id'],'a:2')
        for mutation in ('missing','failed','wrong_command','stale_revision','stale_inputs','unapproved'):
            with self.subTest(mutation=mutation):
                fake=copy.deepcopy(facts); tests=fake['tasks']['a']['executable_checks']
                if mutation=='missing': tests.pop()
                elif mutation=='failed': tests[1]['passed']=False
                elif mutation=='wrong_command': tests[1]['argv']=tests[0]['argv']
                elif mutation=='stale_revision': tests[1]['attempt_id']='old'
                elif mutation=='stale_inputs': tests[1]['inputs']={'dep':'old'}
                else: fake['approved_requirement_checks'].pop('R2')
                with self.assertRaisesRegex(ValueError,'specifically approved'): validate_final_review(accepted(),req,fake)

    def test_final_repair_receives_prior_accepted_candidate_and_evidence(self):
        class Adapter(MockAdapter):
            async def execute(self,t,w,trace):
                candidate=t.get('_runtime_repair_candidate')
                if candidate:
                    assert (w/candidate['path']).read_text()=='total=42'
                    assert not (w/'out.txt').exists()
                    (w/'out.txt').write_text('total=42; source: ledger')
                else: (w/'out.txt').write_text('total=42')
        life=FinalLifecycle([decision(action('a','retry','Add source list'))])
        s,rows,facts=self.execute([task('a')],Adapter(),life,[rejected(),covered('a'),accepted()])
        self.assertTrue(s.objective_ok);self.assertEqual(s.rounds,1)
        old=life.packets[0]['diagnostics']['tasks']['a']
        self.assertEqual(old['audit_text'],'total=42');self.assertTrue(old['accepted_bytes_match'])
        history=self.events('worker.repair_candidate')[0]
        self.assertEqual(history['revision_id'],old['revision_id']);self.assertEqual(history['sha256'],old['artifact_sha256'])
        self.assertNotEqual(facts['tasks']['a']['revision_id'],old['revision_id'])

    def test_independent_recovery_rejection_is_repaired_and_ledger_extended(self):
        class Adapter(MockAdapter):
            async def execute(self,t,w,trace):
                if 'Recovery guidance' not in t['objective']: raise RuntimeError('first failure')
                (w/'out.txt').write_text('total=42; source: ledger')
        life=FixtureLifecycle([decision(action('a','retry','first proposal')),decision(action('a','retry','include missing source'))])
        omit=LEDGER[1].copy();omit.pop('id')
        review=plan_review([('covered',['a'],'total')],omissions=[omit])
        s,rows,facts=self.execute([task('a')],Adapter(),life,[review,covered('a'),accepted()],requirements=LEDGER[:1])
        self.assertTrue(s.objective_ok);self.assertEqual(s.rounds,1);self.assertEqual(len(life.packets),2)
        self.assertIn('independent recovery plan rejected',life.packets[1]['recovery_review_feedback']['reason'])
        self.assertEqual(life.packets[1]['requirements'],LEDGER)
        self.assertEqual(len(self.events('recovery.proposal_rejected')),1)
        self.assertEqual(len(self.events('recovery.applied')),1)
        self.assertEqual(self.events('requirements.extended')[0]['source'],'recovery_plan_review')
        with closing(sqlite3.connect(self.root/'state.db')) as db: self.assertEqual(config_get(db,'runtime')['requirements'],LEDGER)

    def test_final_omissions_persist_even_when_recovery_disabled(self):
        omitted=LEDGER[1].copy();omitted.pop('id')
        response=final_review([('met',[('a','total=42')],'total')],omissions=[omitted])
        s,rows,facts=self.execute([task('a',mock_output='total=42')],life=FinalLifecycle(),review=[response],requirements=LEDGER[:1],max_recovery_rounds=0)
        self.assertFalse(s.objective_ok); self.assertEqual(facts['requirements'],LEDGER)
        self.assertEqual(self.events('requirements.extended')[0]['source'],'final_acceptance')
        self.assertEqual(extend_requirements(LEDGER,[omitted],OBJ),(LEDGER,[]))

    def test_retired_capacity_and_separate_historical_limit(self):
        tasks=validate_plan({'tasks':[task('obsolete'),task('a')]})
        rows={n:{'status':'RECOVERING','attempts':1} for n in tasks}
        proposal=decision(action('obsolete','supersede','unnecessary'),action('a','revise','new prerequisite',new=[task('helper')],deps=['helper']))
        p,changed,abandoned=recovery_proposal(proposal,tasks,rows,rows,2,validate_plan,max_historical_tasks=3)
        self.assertEqual(set(p),{'a','obsolete','helper'});self.assertEqual(abandoned,{'obsolete'})
        with self.assertRaisesRegex(ValueError,'historical task limit'):
            recovery_proposal(proposal,tasks,rows,rows,2,validate_plan,max_historical_tasks=2)
        with self.assertRaisesRegex(ValueError,'active task limit'):
            recovery_proposal(proposal,tasks,rows,rows,1,validate_plan,max_historical_tasks=3)


if __name__=='__main__': unittest.main()
