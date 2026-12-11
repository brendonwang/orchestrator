"""Regression coverage for graph mutations and objective acceptance."""
import asyncio
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from durability import revision, read_revision, dispatch_count
from lifecycle import RECOVERY_SCHEMA, SemanticLifecycle
from objective import ObjectiveReviewer, PLAN_SCHEMA, FINAL_SCHEMA, RETRIEVAL_SCHEMA
from orchestrator import Scheduler, MockAdapter, State, inspect_status, amend_run, invalidate_run
from test_lifecycle import FixtureLifecycle, StructuredBackend, task, action, decision, narrative
from test_adversarial import OBJ, LEDGER, plan_review, final_review
from test_hardening import checks_for, stored_options

RUNTIME=Path(__file__).resolve().parents[1]


def covered(name):
    return plan_review([('covered',[name],'Total'),('covered',[name],'Sources')])


def accepted(name='a'):
    return final_review([('met',[(name,'total=42')],'Total'),('met',[(name,'source: ledger')],'Source')])


def rejected(name='a'):
    return final_review([('met',[(name,'total=42')],'Total'),('unmet',[],'Source missing')])


class FinalLifecycle(FixtureLifecycle):
    async def remediate(self,packet,folder,validator):
        return await self.decide(packet,folder,validator)


class ControlLoopTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)/'run'

    def run_tasks(self,tasks,adapter=None,life=None,responses=None,requirements=None,**kw):
        reviewer=ObjectiveReviewer(StructuredBackend(responses),attempts=1) if responses is not None else None
        scheduler=Scheduler(self.root,{'tasks':tasks},adapter or MockAdapter(),lifecycle=life,
            objective=OBJ,requirements=(requirements or LEDGER) if reviewer else None,reviewer=reviewer,
            configuration=stored_options(),**kw)
        rows=asyncio.run(asyncio.wait_for(scheduler.run(),10))
        return scheduler,rows

    def events(self,kind):
        with closing(sqlite3.connect(self.root/'state.db')) as db:
            return [json.loads(r[0]) for r in db.execute('SELECT payload FROM events WHERE kind=? ORDER BY seq',(kind,))]

    def test_shared_upstream_batch_deduplicates_roots_and_preserves_independent(self):
        class Adapter(MockAdapter):
            async def execute(self,t,w,trace):
                n=t['id']
                if n=='a':
                    (w/'out.txt').write_text('correct' if 'Upstream repair guidance' in t['objective'] else 'wrong')
                elif n in {'b','c'}:
                    if (w/'inputs/a/out.txt').read_text()=='wrong': raise RuntimeError('bad upstream')
                    (w/'out.txt').write_text(n)
                elif n=='d' and 'Recovery guidance' not in t['objective']:
                    raise RuntimeError('independent blocker')
                else: await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('b','invalidate_upstream','Repair shared upstream',deps=['a']),
                                        action('c','invalidate_upstream','Repair shared upstream',deps=['a']))])
        # A barrier ensures both failures appear in the same event batch.
        s,rows=self.run_tasks([task('a'),task('b',['a']),task('c',['a']),task('independent')],Adapter(),life,workers=4)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()),rows)
        self.assertEqual(len(life.packets),1)
        self.assertEqual(set(life.packets[0]['failures']),{'b','c'})
        invalidation=self.events('run.invalidated')[0]
        self.assertEqual(invalidation['roots'],['a'])
        self.assertEqual(set(invalidation['affected']),{'a','b','c'})
        self.assertEqual(rows['independent']['attempts'],1)
        state=State(self.root/'state.db')
        try:
            self.assertEqual(state.db.execute("SELECT COUNT(*) FROM revisions WHERE task_id='a'").fetchone()[0],2)
            self.assertEqual(json.loads(rows['a']['spec'])['objective'].count('Repair shared upstream'),1)
        finally: state.close()

    def test_mixed_batch_applies_unrelated_retry_atomically(self):
        class Adapter(MockAdapter):
            def __init__(self): self.trigger=asyncio.Event()
            async def execute(self,t,w,trace):
                if t['id']=='a': (w/'out.txt').write_text('correct' if 'Upstream repair' in t['objective'] else 'wrong')
                elif t['id']=='b' and (w/'inputs/a/out.txt').read_text()=='wrong':
                    self.trigger.set(); await asyncio.sleep(0)
                    raise RuntimeError('wrong upstream')
                elif t['id']=='c' and 'Recovery guidance' not in t['objective']:
                    await self.trigger.wait()
                    raise RuntimeError('unrelated failure')
                else: await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('b','invalidate_upstream','Repair A',deps=['a']),action('c'))])
        s,rows=self.run_tasks([task('a'),task('b',['a']),task('c')],Adapter(),life,workers=3)
        self.assertTrue(all(r['status']=='DONE' for r in rows.values()),rows)
        self.assertEqual(len(self.events('recovery.applied')),1)
        self.assertEqual(set(self.events('run.invalidated')[0]['affected']),{'a','b'})
        self.assertEqual(rows['c']['attempts'],2)

    def test_consequential_recovery_is_reviewed_before_mutation(self):
        class Fails(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='a': raise RuntimeError('wrong contract')
                await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('a','replace','Ignore sources',deps=[]))])
        review=plan_review([('covered',['a'],'Total'),('missing',[],'Source omitted')])
        s,rows=self.run_tasks([task('a',['source']),task('source')],Fails(),life,[review,
            final_review([('unmet',[],'No total'),('unmet',[],'No sources')])])
        self.assertEqual(rows['a']['status'],'FAILED')
        self.assertEqual(json.loads(rows['a']['spec'])['depends_on'],['source'])
        self.assertEqual(rows['a']['attempts'],1)
        self.assertIn('independent recovery plan rejected',self.events('recovery.rejected')[0]['reason'])
        self.assertFalse(self.events('recovery.applied'))

    def test_final_rejection_triggers_repair_and_fresh_review(self):
        class Adapter(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='a':
                    (w/'out.txt').write_text('total=42; source: ledger' if 'Recovery guidance' in t['objective'] else 'total=42')
                else: await super().execute(t,w,trace)
        life=FinalLifecycle([decision(action('a','retry','Include source list'))])
        s,rows=self.run_tasks([task('a'),task('unrelated')],Adapter(),life,[rejected(),covered('a'),accepted()],workers=2)
        self.assertTrue(s.objective_ok)
        self.assertEqual(len(life.packets),1)
        self.assertEqual(life.packets[0]['final_review']['status'],'UNSATISFIED')
        self.assertEqual(len(life.reports),1)
        self.assertEqual(life.reports[0]['objective_review']['status'],'REVIEWED_SATISFIED')
        state=State(self.root/'state.db')
        try:
            self.assertEqual(state.db.execute("SELECT COUNT(*) FROM revisions WHERE task_id='a'").fetchone()[0],2)
            self.assertEqual(state.db.execute("SELECT COUNT(*) FROM revisions WHERE task_id='unrelated'").fetchone()[0],1)
        finally: state.close()
        self.assertTrue(inspect_status(self.root)[1])

    def test_final_recovery_uses_same_budget_and_terminates(self):
        life=FinalLifecycle([decision(action('a','retry','Try again')),decision(action('a','retry','Try once more'))])
        s,rows=self.run_tasks([task('a',mock_output='total=42')],life=life,
            responses=[rejected(),covered('a'),rejected(),covered('a'),rejected()],max_recovery_rounds=2)
        self.assertEqual(s.rounds,2)
        self.assertFalse(s.objective_ok)
        self.assertEqual(len(self.events('decision.required')),2)
        self.assertEqual(len(life.reports),1)
        self.assertEqual(life.reports[0]['recovery_rounds'],2)

    def test_superseded_task_does_not_prevent_success_after_coverage_review(self):
        class Fails(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='obsolete': raise RuntimeError('alternative failed')
                await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('obsolete','supersede','Other approach fully satisfies objective'))])
        s,rows=self.run_tasks([task('obsolete'),task('a',mock_output='total=42; source: ledger')],Fails(),life,
                              [covered('a'),accepted()],workers=2)
        self.assertEqual(rows['obsolete']['status'],'SUPERSEDED')
        self.assertTrue(s.objective_ok)
        self.assertTrue(inspect_status(self.root)[1])
        self.assertEqual(self.events('task.superseded')[0]['previous_attempts'],1)
        result=subprocess.run([sys.executable,str(RUNTIME/'orchestrator.py'),'report',str(self.root)],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('SUPERSEDED',result.stdout)

    def test_supersede_cannot_remove_required_prerequisite_or_skip_review(self):
        class Fails(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='a': raise RuntimeError('failed')
                await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('a','supersede','Discard a'))])
        s,rows=self.run_tasks([task('a'),task('b',['a'])],Fails(),life)
        self.assertEqual(rows['a']['status'],'FAILED')
        self.assertEqual(rows['b']['status'],'BLOCKED')
        self.assertFalse(self.events('task.superseded'))

    def test_behavioral_requirement_cannot_be_satisfied_by_filename_rename(self):
        reqs=[{**LEDGER[0],'verification':'behavioral'},LEDGER[1]]
        s,rows=self.run_tasks([task('a',artifact='solution.txt',mock_output='total=42; source: ledger')],life=FixtureLifecycle(),responses=[],requirements=reqs,allow_unverified=True)
        self.assertFalse(s.objective_ok)
        self.assertEqual(s.reviewer.backend.calls,[])
        report=json.loads((self.root/'report.json').read_text())
        self.assertIn('behavioral requirements',report['facts']['missing_behavioral_checks'])

    def test_behavioral_evidence_must_bind_to_cited_deliverable(self):
        reqs=[{**LEDGER[0],'verification':'behavioral'},LEDGER[1]]
        s,rows=self.run_tasks([task('a',artifact='solution.txt',mock_output='total=42; source: ledger'),task('other')],
            life=FixtureLifecycle(),responses=[accepted()],requirements=reqs,
            checks=checks_for([sys.executable,'-c','pass'],'other'),allow_unverified=True)
        self.assertFalse(s.objective_ok)
        self.assertIn('behavioral requirement requires',json.loads((self.root/'report.json').read_text())['facts']['objective_review']['error'])

    def test_long_artifact_targeted_retrieval_is_bound_to_revision(self):
        output='filler\n'*2500+'total=42; source: ledger\n'
        requests={'requests':[{'task_id':'a','query':'total=42','offset':0,'length':120}]}
        s,rows=self.run_tasks([task('a',mock_output=output)],life=FixtureLifecycle(),responses=[requests,accepted()])
        self.assertTrue(s.objective_ok)
        self.assertEqual([schema for _,schema in s.reviewer.backend.calls],[RETRIEVAL_SCHEMA,FINAL_SCHEMA])
        facts=json.loads((self.root/'report.json').read_text())['facts']
        item=facts['tasks']['a']; window=item['audit_windows'][0]
        self.assertNotIn('total=42',item['audit_text'])
        self.assertIn('total=42',window['text'])
        self.assertGreater(window['offset'],8192)
        self.assertEqual(window['artifact_sha256'],item['artifact_sha256'])
        self.assertEqual(facts['objective_review']['coverage'][0]['evidence'][0]['revision_id'],item['revision_id'])

    def test_report_and_status_share_integrity_validation(self):
        s,rows=self.run_tasks([task('a',mock_output='total=42; source: ledger')],life=FixtureLifecycle(),responses=[accepted()])
        self.assertTrue(inspect_status(self.root)[1])
        (self.root/'artifacts/a/out.txt').unlink()
        self.assertFalse(inspect_status(self.root)[1])
        result=subprocess.run([sys.executable,str(RUNTIME/'orchestrator.py'),'report',str(self.root)],capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn('REVIEWED_SATISFIED',result.stdout)
        self.assertIn('stale',result.stderr)

    def test_recovery_graph_expansion_must_pass_strict_admission(self):
        class Fails(MockAdapter):
            async def execute(self,t,w,trace):
                raise RuntimeError('failed')
        life=FixtureLifecycle([decision(action('a','revise','Add helper',[task('helper')],['helper']))])
        s,rows=self.run_tasks([task('a')],Fails(),life,checks=checks_for([sys.executable,'-c','pass'],'a'),strict_checks=True)
        self.assertNotIn('helper',rows)
        self.assertIn('trusted checks before dispatch',self.events('recovery.rejected')[0]['reason'])
        self.assertEqual(len(self.events('task.dispatched')),1)

    def test_amendment_graph_expansion_must_pass_strict_admission(self):
        s,rows=self.run_tasks([task('a')],checks=checks_for([sys.executable,'-c','pass'],'a'),strict_checks=True)
        with self.assertRaisesRegex(ValueError,'trusted checks before dispatch'):
            amend_run(self.root,{'tasks':[task('a'),task('helper')]},'new objective','approved',[])
        state=State(self.root/'state.db')
        try: self.assertEqual(set(state.rows()),{'a'})
        finally: state.close()

    def test_retired_tasks_remain_retired_when_upstream_is_invalidated(self):
        class Fails(MockAdapter):
            async def execute(self,t,w,trace):
                if t['id']=='obsolete': raise RuntimeError('alternative failed')
                await super().execute(t,w,trace)
        life=FixtureLifecycle([decision(action('obsolete','supersede','Other approach satisfies objective'))])
        s,rows=self.run_tasks([task('a',mock_output='total=42; source: ledger'),task('obsolete',['a'])],Fails(),life,[covered('a'),accepted()])
        self.assertTrue(s.objective_ok)
        self.assertEqual(invalidate_run(self.root,['a'],'Recompute upstream'),{'a'})
        state=State(self.root/'state.db')
        try: self.assertEqual(state.rows()['obsolete']['status'],'SUPERSEDED')
        finally: state.close()
        with self.assertRaisesRegex(ValueError,'superseded tasks require'):
            invalidate_run(self.root,['obsolete'],'Do not reactivate without review')

    def test_explicit_behavioral_manual_contract_requires_checks(self):
        s,rows=self.run_tasks([task('a',verification='behavioral',artifact='solution.txt')],allow_unverified=True)
        self.assertEqual(rows['a']['status'],'DONE')
        self.assertFalse(s.objective_ok)
        self.assertFalse(inspect_status(self.root)[1])

    def test_final_repair_uses_structured_semantic_lifecycle(self):
        class Adapter(MockAdapter):
            async def execute(self,t,w,trace):
                (w/'out.txt').write_text('total=42; source: ledger' if 'Recovery guidance' in t['objective'] else 'total=42')
        backend=StructuredBackend([decision(action('a','retry','Include source list')),narrative()])
        life=SemanticLifecycle(backend,attempts=1)
        s,rows=self.run_tasks([task('a')],Adapter(),life,[rejected(),covered('a'),accepted()])
        self.assertTrue(s.objective_ok)
        self.assertEqual(backend.calls[0][1],RECOVERY_SCHEMA)
        self.assertIn('FINAL ACCEPTANCE REPAIR',backend.calls[0][0])
        self.assertEqual(len(backend.calls),2)



if __name__=='__main__': unittest.main()
