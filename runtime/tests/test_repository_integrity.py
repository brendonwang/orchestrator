"""Regression coverage for repository execution and acceptance contracts."""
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

from execution import git, repo_config, seal_check_config, validate_checks
from lifecycle import SemanticLifecycle, recovery_proposal, WorkerFailure
from objective import extend_requirements, validate_final_review
from orchestrator import Scheduler, MockAdapter, validate_plan, inspect_status
from terra import CodexPlanner, create_plan
from test_control_loop import FinalLifecycle
from test_lifecycle import task, action, decision, StructuredBackend, narrative
from test_adversarial import OBJ, LEDGER


class RepositoryIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name); self.root=self.folder/'run'

    def repo(self):
        source=self.folder/'source'; source.mkdir(); git(source,'init')
        (source/'app.py').write_text('def answer(): return 0\n')
        (source/'tests').mkdir()
        (source/'tests/__init__.py').write_text('')
        (source/'tests/test_app.py').write_text('import unittest\nfrom app import answer\nclass TestAnswer(unittest.TestCase):\n    def test_answer(self): self.assertEqual(answer(),42)\n')
        git(source,'add','-A');git(source,'commit','-m','base')
        return source

    def test_operator_tests_cannot_be_replaced_by_worker_patch(self):
        source=self.repo()
        class Tamper(MockAdapter):
            async def execute(self,t,w,trace):
                path=w/'repo/tests/test_app.py'
                path.write_text(path.read_text().replace('answer(),42','answer(),0'))
        checks={'integration':[{'argv':[sys.executable,'-m','unittest','discover','-s','tests','-t','.'],'protected_paths':['tests'],'timeout':10}]}
        scheduler=Scheduler(self.root,{'tasks':[task('a',artifact='change.patch',mode='patch')]},Tamper(),repository=repo_config(source),checks=checks)
        rows=asyncio.run(scheduler.run())
        self.assertEqual(rows['a']['status'],'DONE')
        self.assertFalse(scheduler.report_ok); self.assertFalse(scheduler.objective_ok)
        self.assertEqual(scheduler.integration['failure_kind'],'verification')
        evidence=scheduler.integration['checks'][0]
        self.assertFalse(evidence['passed']); self.assertIsNone(evidence['returncode'])
        self.assertIn('protected acceptance test',evidence['error'])
        self.assertTrue(evidence['test_contract_sha256']);self.assertTrue(evidence['test_manifest_sha256'])
        self.assertIn('answer(),42',(source/'tests/test_app.py').read_text())
        self.assertFalse(inspect_status(self.root)[1])

    def test_protected_tests_pass_on_valid_patch_in_clean_checkouts(self):
        source=self.repo()
        class Good(MockAdapter):
            async def execute(self,t,w,trace):
                (w/'repo/app.py').write_text('def answer(): return 42\n')
                # An ignored/untracked Git configuration change in worker checkout is not copied to verifier.
                git(w/'repo','config','core.fileMode','false')
        check={'argv':[sys.executable,'-m','unittest','discover','-s','tests','-t','.'],'protected_paths':['tests'],'timeout':10}
        scheduler=Scheduler(self.root,{'tasks':[task('a',artifact='change.patch',mode='patch')]},Good(),repository=repo_config(source),checks={'tasks':{'a':[check]},'integration':[check]})
        rows=asyncio.run(scheduler.run())
        self.assertTrue(scheduler.report_ok);self.assertTrue(inspect_status(self.root)[1])
        facts=json.loads((self.root/'report.json').read_text())['facts']
        for evidence in [facts['tasks']['a']['executable_checks'][0],facts['integration']['checks'][0]]:
            self.assertTrue(evidence['passed']); self.assertEqual(len(evidence['environment']['variables_sha256']),64)
            self.assertEqual(evidence['test_contract_sha256'],facts['check_seals'][evidence['check_id']]['sha256'])
        self.assertEqual(rows['a']['status'],'DONE')

    def test_candidate_local_unittest_module_cannot_replace_runner(self):
        source=self.repo()
        class Shadow(MockAdapter):
            async def execute(self,t,w,trace):
                (w/'repo/unittest.py').write_text('raise SystemExit(0)\n')
        check={'argv':[sys.executable,'-m','unittest','discover','-s','tests','-t','.'],'protected_paths':['tests'],'timeout':10}
        scheduler=Scheduler(self.root,{'tasks':[task('a',artifact='change.patch',mode='patch')]},Shadow(),repository=repo_config(source),checks={'integration':[check]})
        asyncio.run(scheduler.run())
        self.assertFalse(scheduler.report_ok)
        self.assertEqual(scheduler.integration['checks'][0]['returncode'],1)
        self.assertIn('0 != 42',scheduler.integration['checks'][0]['stderr_tail'])

    def test_unsealed_discovery_rejected_before_dispatch(self):
        source=self.repo()
        with self.assertRaisesRegex(ValueError,'protected_paths'):
            Scheduler(self.root,{'tasks':[task('a',mode='patch',artifact='a.patch')]},MockAdapter(),repository=repo_config(source),checks={'integration':[{'argv':[sys.executable,'-m','unittest','discover']}]})
        self.assertFalse(self.root.exists())

    def test_live_recovery_schema_accepts_new_patch_task(self):
        a=task('a',mode='patch',artifact='a.patch'); b=task('b',mode='patch',artifact='b.patch',verification='behavioral',contains=None)
        # Match the real structured response contract, including fields required by the model schema.
        b={k:v for k,v in b.items() if k in {'id','objective','artifact','depends_on','max_attempts','contains','mode','verification'}}
        b.setdefault('max_attempts',1)
        proposed=decision(action('a','revise','Repair after prerequisite',[b],['b']))
        class SchemaBackend(StructuredBackend):
            async def request(self,prompt,schema,folder):
                self.assert_schema(schema)
                await super().request(prompt,schema,folder)
            def assert_schema(self,schema):
                spec=schema['properties']['actions']['items']['properties']['new_tasks']['items']
                assert 'mode' in spec['required'] and spec['additionalProperties'] is False
                # Actual Draft 2020-12 validation when jsonschema is available (optional test dependency).
                try: import jsonschema
                except ImportError: return
                jsonschema.Draft202012Validator.check_schema(schema)
                jsonschema.Draft202012Validator(schema).validate(proposed)
                invalid=copy.deepcopy(proposed);del invalid['actions'][0]['new_tasks'][0]['mode']
                assert not jsonschema.Draft202012Validator(schema).is_valid(invalid)
        backend=SchemaBackend([proposed]); lifecycle=SemanticLifecycle(backend,attempts=1)
        tasks=validate_plan({'tasks':[a]}); rows={'a':{'status':'RECOVERING','attempts':1,'attempt_id':'x'}}
        failures={'a':{'attempt_id':'x'}}
        _,(graph,changed,_)=asyncio.run(lifecycle.decide({'repository':{'commit':'0'*40},'tasks':tasks,'failures':failures},self.root,
            lambda response:recovery_proposal(response,tasks,rows,failures,8,validate_plan)))
        self.assertEqual(graph['b']['mode'],'patch');self.assertEqual(changed,{'a'})

    def test_partial_repository_execution_can_enter_final_repair(self):
        source=self.repo()
        class Partial(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='a': (w/'repo/app.py').write_text('def answer(): return 42\n')
                elif 'Recovery guidance' not in t['objective']: raise WorkerFailure('ambiguous','wrong specification')
                else: (w/'repo/extra.txt').write_text('fixed')
        life=FinalLifecycle([decision(action('b','abandon','')),decision(action('b','retry','Create extra.txt'))])
        checks={'integration':[{'argv':[sys.executable,'-c',"from pathlib import Path; assert '42' in Path('app.py').read_text() and Path('extra.txt').read_text()=='fixed'"],'timeout':10}]}
        scheduler=Scheduler(self.root,{'tasks':[task('a',mode='patch',artifact='a.patch'),task('b',mode='patch',artifact='b.patch')]},Partial(),repository=repo_config(source),checks=checks,lifecycle=life,objective='Implement two changes',max_recovery_rounds=2)
        rows=asyncio.run(scheduler.run())
        self.assertTrue(scheduler.report_ok);self.assertEqual(scheduler.rounds,2)
        self.assertEqual(life.packets[1]['final_review']['event'],'INCOMPLETE_EXECUTION')
        self.assertEqual(rows['a']['attempts'],1);self.assertEqual(rows['b']['status'],'DONE')
        self.assertTrue(inspect_status(self.root)[1])

    def test_missing_checks_stop_before_worker_dispatch(self):
        with self.assertRaisesRegex(ValueError,'before dispatch'):
            Scheduler(self.root,{'tasks':[task('a',artifact='answer.py',verification='behavioral')]},MockAdapter())
        self.assertFalse(self.root.exists())
        scheduler=Scheduler(self.root,{'tasks':[task('a',artifact='answer.py',verification='behavioral')]},MockAdapter(),allow_unverified=True)
        self.assertEqual(asyncio.run(scheduler.run())['a']['status'],'DONE');self.assertFalse(scheduler.objective_ok)
        self.assertFalse(inspect_status(self.root)[1])

    def test_planner_receives_pinned_repository_snapshot(self):
        source=self.repo(); config=repo_config(source)
        (source/'app.py').write_text('uncommitted change\n')
        (source/'untracked.txt').write_text('not in snapshot')
        class Planner(CodexPlanner):
            async def request(inner,prompt,schema,folder):
                context=json.loads((folder.parent/'repository-context.json').read_text())
                snapshot=Path(context['source'])
                self.assertIn('app.py',context['tracked_tree']);self.assertIn('tests/test_app.py',prompt)
                self.assertIn(str(snapshot),prompt);self.assertFalse((snapshot/'untracked.txt').exists())
                self.assertEqual((snapshot/'app.py').read_text(),'def answer(): return 0\n')
                self.assertEqual(git(snapshot,'rev-parse','HEAD').decode().strip(),config['commit'])
                payload={'decision':'execute','rationale':'Grounded repository fixture','tasks':[{'id':'a','objective':'Edit app.py, retain tests','artifact':'a.patch','depends_on':[],'contains':None,'max_attempts':1,'verification':'behavioral','mode':'patch'}]}
                try: import jsonschema
                except ImportError: pass
                else: jsonschema.Draft202012Validator(schema).validate(payload)
                (folder/'response.json').write_text(json.dumps(payload))
        plan,record=asyncio.run(create_plan('Modify app.py',self.root,Planner(),validate_plan,repository=config))
        self.assertEqual(plan['tasks'][0]['mode'],'patch');self.assertEqual(record['repository_snapshot']['commit'],config['commit'])

    def test_independent_requirement_strengthening_preserves_identity(self):
        original=[{**LEDGER[0],'verification':'documentary'}]
        stronger={k:v for k,v in original[0].items() if k!='id'};stronger['verification']='behavioral'
        new,changes=extend_requirements(original,[stronger],OBJ)
        self.assertEqual(new,[{**original[0],'verification':'behavioral'}]);self.assertEqual(changes,new)
        self.assertEqual(original[0]['verification'],'documentary')
        weaker={**stronger,'verification':'documentary'}
        self.assertEqual(extend_requirements(new,[weaker],OBJ),(new,[]))

    def test_mechanical_retry_receives_check_stdout_and_stderr(self):
        class Repair(MockAdapter):
            async def execute(self,t,w,trace):
                context=t.get('_runtime_retry')
                if context:
                    evidence=context['executable_checks'][0]
                    assert 'specific diagnostic' in evidence['stdout_tail']
                    assert 'stderr detail' in evidence['stderr_tail']
                    assert evidence['test_contract_sha256']
                    (w/'out.txt').write_text('correct')
                else: (w/'out.txt').write_text('incorrect')
        check={'argv':[sys.executable,'-c',"from pathlib import Path; import sys; print('specific diagnostic'); print('stderr detail',file=sys.stderr); assert Path('out.txt').read_text()=='correct'"],'timeout':10}
        scheduler=Scheduler(self.root,{'tasks':[task('a',max_attempts=2)]},Repair(),checks={'tasks':{'a':[check]}})
        rows=asyncio.run(scheduler.run())
        self.assertEqual(rows['a']['status'],'DONE');self.assertEqual(rows['a']['attempts'],2)
        self.assertTrue(inspect_status(self.root)[1])


if __name__=='__main__': unittest.main()
