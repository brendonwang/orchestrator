"""Acceptance scenarios supplied by the runtime owner. No live model calls."""
import asyncio
import json
import os
import subprocess
import sys
import sqlite3
import tempfile
import unittest
from pathlib import Path

from orchestrator import Scheduler, MockAdapter, validate_plan
from terra import create_plan, PlanningError
from objective import ObjectiveReviewer, REQ_SCHEMA, PLAN_SCHEMA, FINAL_SCHEMA
from test_terra import SequencePlanner, decision as plan_decision
from test_lifecycle import FixtureLifecycle, StructuredBackend, task, action, decision

OBJ = "Produce a report with an exact total and a source list."
REQ = {"requirements": [
    {"requirement": "Provide exact total", "source_quote": "an exact total"},
    {"requirement": "Provide source list", "source_quote": "a source list"},
]}
LEDGER = [{"id": f"R{i}", **r} for i,r in enumerate(REQ["requirements"], 1)]


def plan_review(coverage, mode="cohesive", omissions=()):
    return {"coverage": [{"requirement_id": f"R{i}", "status": status, "task_ids": names, "reason": reason}
                         for i, (status, names, reason) in enumerate(coverage, 1)],
            "decomposition": mode, "reason": "Fixture decomposition assessment", "omissions": list(omissions)}


def final_review(entries, conflicts=(), omissions=()):
    return {"coverage": [{"requirement_id": f"R{i}", "status": status,
                          "evidence": [{"task_id": name, "quote": quote} for name, quote in evidence], "reason": reason}
                         for i, (status, evidence, reason) in enumerate(entries, 1)],
            "conflicts": list(conflicts), "omissions": list(omissions)}


class AdversarialTests(unittest.TestCase):
    def execute(self, tasks, adapter, life, review=None, **kw):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "run"
            reviewer = ObjectiveReviewer(review, attempts=1) if review else None
            s = Scheduler(root, {"tasks": tasks}, adapter, lifecycle=life, objective=OBJ,
                          reviewer=reviewer, requirements=LEDGER if reviewer else None, **kw)
            rows = asyncio.run(asyncio.wait_for(s.run(), 5))
            with sqlite3.connect(root / "state.db") as db:
                events = [(n, k, json.loads(p)) for n, k, p in db.execute("SELECT task_id,kind,payload FROM events ORDER BY seq")]
            report = json.loads((root / "report.json").read_text())
            md = (root / "report.md").read_text()
            return rows, events, report, md, s.objective_ok

    def test_p0_valid_irrelevant_plan_is_rejected_and_repaired(self):
        initial = plan_decision(task("irrelevant", objective="Write a poem"))
        fixed = plan_decision(task("report", objective=OBJ))
        planner = SequencePlanner([initial, fixed])
        backend = StructuredBackend([REQ, plan_review([("missing", [], "No total"), ("missing", [], "No sources")]),
                                     plan_review([("covered", ["report"], "Total"), ("covered", ["report"], "Sources")])])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "planning"
            plan, record = asyncio.run(create_plan(OBJ, root, planner, validate_plan, reviewer=ObjectiveReviewer(backend)))
            self.assertEqual([t["id"] for t in plan["tasks"]], ["report"])
            self.assertEqual(record["attempts"], 2)
            self.assertIn("No total", planner.prompts[1])
            self.assertEqual([s for _,s in backend.calls], [REQ_SCHEMA, PLAN_SCHEMA, PLAN_SCHEMA])
            self.assertEqual(record["requirements"], LEDGER)
            self.assertFalse((root.parent / "state.db").exists())

    def test_p0_omission_outside_ledger_is_rejected(self):
        planner = SequencePlanner([plan_decision(task("total"))])
        req = {"requirements": REQ["requirements"][:1]}
        backend = StructuredBackend([req, plan_review([("covered", ["total"], "Total")], omissions=REQ["requirements"][1:])])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "planning"
            with self.assertRaisesRegex(PlanningError, "Omitted original requirement"):
                asyncio.run(create_plan(OBJ, root, planner, validate_plan, max_attempts=1, reviewer=ObjectiveReviewer(backend)))
            self.assertFalse((root / "plan.json").exists())

    def test_p0_incorrect_spec_evidence_and_targeted_replacement(self):
        class WrongSpec(MockAdapter):
            async def execute(self, t, w, trace):
                if t["id"] == "calc" and "wrong" in t["objective"]:
                    trace.write_text(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "Spec incorrectly requires negative total"}})+"\n")
                    raise RuntimeError("invalid negative-only contract")
                if t["id"] == "calc":
                    assert t["objective"] == "Compute exact total from corrected input"
                    assert t["depends_on"] == ["corrected"]
                    assert (w / "inputs/corrected/out.txt").exists()
                    assert not (w / "inputs/old").exists()
                    assert t["contains"] == "total=42"
                    (w / "out.txt").write_text("total=42")
                else:
                    await super().execute(t,w,trace)
        life = FixtureLifecycle([decision(action("calc", "replace", "Compute exact total from corrected input", [task("corrected")], ["corrected"]))])
        rows, events, report, _, _ = self.execute([task("old"), task("calc", ["old"], objective="wrong negative-only specification", contains="total=42"), task("independent"), task("consumer", ["calc"])], WrongSpec(), life, workers=2)
        self.assertTrue(all(x["status"] == "DONE" for x in rows.values()))
        f = life.packets[0]["failures"]["calc"]
        self.assertIn("negative-only", f["message"])
        self.assertIn("incorrectly requires", f["worker_message"])
        self.assertTrue(f["contract_sha256"])
        self.assertEqual(rows["calc"]["attempts"], 2)
        self.assertEqual(rows["old"]["attempts"], 1)
        self.assertEqual(rows["independent"]["attempts"], 1)
        self.assertEqual(rows["consumer"]["attempts"], 1)
        e = next(p for n,k,p in events if n=="calc" and k=="task.revised")
        self.assertIn("wrong", e["previous_spec"]["objective"])
        self.assertEqual(e["spec"]["depends_on"], ["corrected"])
        self.assertEqual(e["previous_spec"]["contains"], e["spec"]["contains"])

    def test_p0_repeated_replanning_is_bounded(self):
        class AlwaysFail(MockAdapter):
            async def execute(self,t,w,trace):
                raise RuntimeError("semantic blocker")
        life = FixtureLifecycle([decision(action("a")), decision(action("a"))])
        rows, events, report, _, _ = self.execute([task("a"), task("dependent", ["a"])], AlwaysFail(), life, max_recovery_rounds=2)
        self.assertEqual(rows["a"]["status"], "FAILED")
        self.assertEqual(rows["a"]["attempts"], 3)
        self.assertEqual(rows["dependent"]["status"], "BLOCKED")
        self.assertEqual(len(life.packets), 2)
        self.assertEqual(report["facts"]["recovery_rounds"], 2)

    def test_p0_all_done_is_not_objective_success(self):
        life = FixtureLifecycle(report={"overview": "ALL REQUIREMENTS SATISFIED", "limitations": [], "next_steps": []})
        backend = StructuredBackend([final_review([("met", [("a", "total=42")], "Total provided"), ("unmet", [], "No source list")])])
        rows, _, report, md, ok = self.execute([task("a", mock_output="total=42")], MockAdapter(), life, backend)
        self.assertEqual(rows["a"]["status"], "DONE")
        self.assertTrue(report["facts"]["all_structural_checks_passed"])
        self.assertEqual(report["facts"]["objective_review"]["status"], "UNSATISFIED")
        self.assertFalse(ok)
        self.assertNotIn("ALL REQUIREMENTS SATISFIED", md)
        self.assertEqual(life.reports[0]["objective_review"]["status"], "UNSATISFIED")

    def test_p1_unrelated_success_preserved(self):
        class FailOne(MockAdapter):
            async def execute(self,t,w,trace):
                if t["id"] == "broken": raise RuntimeError("failure")
                await super().execute(t,w,trace)
        life = FixtureLifecycle([decision(action("broken", "abandon", ""))])
        rows, _, report, _, _ = self.execute([task("broken"), task("healthy"), task("good_child", ["healthy"]), task("bad_child", ["broken"])], FailOne(), life)
        self.assertEqual([rows[n]["status"] for n in ("broken", "healthy", "good_child", "bad_child")], ["FAILED", "DONE", "DONE", "BLOCKED"])
        self.assertTrue(report["facts"]["tasks"]["healthy"]["accepted_bytes_match"])
        self.assertEqual(rows["healthy"]["attempts"], 1)

    def test_p1_simultaneous_failures_batch(self):
        class Together(MockAdapter):
            async def execute(self,t,w,trace):
                raise RuntimeError("failure " + t["id"])
        life = FixtureLifecycle([decision(action("a", "abandon", ""), action("b", "abandon", ""))])
        rows, events, _, _, _ = self.execute([task("a"), task("b")], Together(), life, workers=2)
        self.assertEqual(len(life.packets), 1)
        self.assertEqual(set(life.packets[0]["failures"]), {"a", "b"})
        self.assertEqual(sum(k=="decision.required" for _,k,_ in events), 1)
        self.assertTrue(all(r["status"]=="FAILED" for r in rows.values()))

    def test_p1_conflicting_artifacts_precede_synthesis(self):
        conflict = {"reason": "Two incompatible totals", "evidence": [{"task_id":"a", "quote":"total=42"}, {"task_id":"b", "quote":"total=41"}]}
        backend = StructuredBackend([final_review([("met", [("a", "total=42")], "One total"), ("met", [("b", "source: ledger")], "Source")], [conflict])])
        life = FixtureLifecycle()
        rows, _, report, md, ok = self.execute([task("a", mock_output="total=42"), task("b", mock_output="total=41; source: ledger")], MockAdapter(), life, backend)
        self.assertTrue(all(r["status"]=="DONE" for r in rows.values()))
        outcome = report["facts"]["objective_review"]
        self.assertEqual(outcome["status"], "CONFLICT")
        self.assertFalse(ok)
        self.assertEqual(life.reports[0]["objective_review"]["status"], "CONFLICT")
        self.assertIn("Two incompatible totals", md)
        for evidence in outcome["conflicts"][0]["evidence"]:
            self.assertEqual(evidence["artifact_sha256"], rows[evidence["task_id"]]["artifact_sha"])

    def test_p1_unnecessary_dag_replanned_cohesively(self):
        planner = SequencePlanner([plan_decision(task("plan"), task("draft", ["plan"]), task("finish", ["draft"])), plan_decision(task("report", objective=OBJ))])
        backend = StructuredBackend([REQ, plan_review([("covered", ["finish"], "Total"), ("covered", ["finish"], "Sources")], "over_decomposed"), plan_review([("covered", ["report"], "Total"), ("covered", ["report"], "Sources")])])
        with tempfile.TemporaryDirectory() as tmp:
            plan, record = asyncio.run(create_plan(OBJ, Path(tmp)/"plan", planner, validate_plan, reviewer=ObjectiveReviewer(backend)))
            self.assertEqual(len(plan["tasks"]), 1)
            self.assertEqual(record["attempts"], 2)
            self.assertIn("over_decomposed", planner.prompts[1])

    def test_fabricated_evidence_fails_closed(self):
        backend = StructuredBackend([final_review([("met", [("a", "total=42")], "False"), ("met", [("a", "source: ledger")], "False")])])
        _, _, report, _, ok = self.execute([task("a", mock_output="unrelated text")], MockAdapter(), FixtureLifecycle(), backend)
        self.assertEqual(report["facts"]["objective_review"]["status"], "UNVERIFIED")
        self.assertIn("not present", report["facts"]["objective_review"]["error"])
        self.assertFalse(ok)

    def test_positive_objective_review_is_qualified(self):
        backend = StructuredBackend([final_review([("met", [("a", "total=42")], "Total"), ("met", [("a", "source: ledger")], "Source")])])
        rows, _, report, md, ok = self.execute([task("a", mock_output="total=42; source: ledger")], MockAdapter(), FixtureLifecycle(), backend)
        self.assertTrue(ok)
        self.assertEqual(report["facts"]["objective_review"]["status"], "REVIEWED_SATISFIED")
        self.assertIn("not proof or executable tests", md)
        self.assertEqual(backend.calls[0][1], FINAL_SCHEMA)

    def test_final_review_omission_cannot_pass(self):
        backend = StructuredBackend([final_review([("met", [("a", "total=42")], "Total"), ("met", [("a", "source: ledger")], "Source")], omissions=[{"requirement": "Produce a report", "source_quote":"Produce a report"}])])
        _, _, report, md, ok = self.execute([task("a", mock_output="total=42; source: ledger")], MockAdapter(), FixtureLifecycle(), backend)
        self.assertFalse(ok)
        self.assertEqual(report["facts"]["objective_review"]["status"], "UNVERIFIED")
        self.assertIn("OMITTED ORIGINAL REQUIREMENT", md)

    def test_omitted_requirement_added_to_ledger_before_repair(self):
        planner = SequencePlanner([plan_decision(task("total")), plan_decision(task("report", objective=OBJ))])
        req = {"requirements": REQ["requirements"][:1]}
        backend = StructuredBackend([req, plan_review([("covered", ["total"], "Total")], omissions=REQ["requirements"][1:]),
                                     plan_review([("covered", ["report"], "Total"), ("covered", ["report"], "Sources")])])
        with tempfile.TemporaryDirectory() as tmp:
            plan, record = asyncio.run(create_plan(OBJ, Path(tmp)/"plan", planner, validate_plan, reviewer=ObjectiveReviewer(backend)))
            self.assertEqual(record["requirements"], LEDGER)
            self.assertIn("Provide source list", planner.prompts[1])

    @unittest.skipIf(os.name == "nt", "POSIX fixture executable")
    def test_cli_fails_when_objective_review_fails_and_status_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            fake = folder / "codex"
            fixture = {
                "requirements": REQ,
                "decision": plan_decision(task("a", objective=OBJ)),
                "decomposition": plan_review([("covered", ["a"], "Total"), ("covered", ["a"], "Sources")]),
                "conflicts": final_review([("met", [("a", "total=42")], "Total"), ("unmet", [], "Missing sources")]),
                "overview": {"overview": "INCORRECT UNCONDITIONAL SUCCESS", "limitations": [], "next_steps": []},
            }
            fake.write_text(f"#!{sys.executable}\n" + "FIXTURES=" + repr(fixture) + "\n" + '''import json, sys
from pathlib import Path
args=sys.argv[1:]
assert args[0]=='exec'
_ = sys.stdin.read()
if '--output-schema' in args:
    schema = json.loads(Path(args[args.index('--output-schema')+1]).read_text())
    for key, data in FIXTURES.items():
        if key in schema['properties']:
            Path(args[args.index('--output-last-message')+1]).write_text(json.dumps(data))
            break
    else: raise AssertionError(schema)
else:
    Path('out.txt').write_text('total=42')
print(json.dumps({'type':'turn.completed','usage':{}}))
''')
            fake.chmod(0o700)
            env = dict(os.environ, PATH=str(folder)+os.pathsep+os.environ['PATH'])
            cmd = [sys.executable, str(Path(__file__).resolve().parents[1]/"orchestrator.py")]
            run_dir = folder / "run"
            run = subprocess.run(cmd+["start", OBJ, "--run-dir", str(run_dir)], env=env, capture_output=True, text=True, timeout=15)
            self.assertEqual(run.returncode, 1, run.stderr)
            self.assertEqual(json.loads(run.stdout)["a"]["status"], "DONE")
            self.assertIn("UNSATISFIED", run.stderr)
            self.assertNotIn("INCORRECT UNCONDITIONAL SUCCESS", run.stderr)
            status = subprocess.run(cmd+["status", str(run_dir)], env=env, capture_output=True, text=True, timeout=5)
            self.assertEqual(status.returncode, 1)
            self.assertIn("UNSATISFIED", status.stderr)
            with sqlite3.connect(run_dir/"state.db") as db:
                db.execute("DELETE FROM events WHERE kind='run.reported'")
            interrupted = subprocess.run(cmd+["status", str(run_dir)], env=env, capture_output=True, text=True, timeout=5)
            self.assertEqual(interrupted.returncode, 1)
            self.assertIn("final review not committed", interrupted.stderr)

if __name__ == "__main__":
    unittest.main()
