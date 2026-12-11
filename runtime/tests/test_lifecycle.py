import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid
from contextlib import closing
from pathlib import Path

from orchestrator import CodexAdapter, MockAdapter, Scheduler, State, validate_plan
from lifecycle import (MockLifecycle, SemanticLifecycle, WorkerFailure, classify_failure,
                       recovery_proposal, RECOVERY_SCHEMA, SOL_SCHEMA, REPORT_SCHEMA)
from terra import PlanningError, write_json

RUNTIME = Path(__file__).resolve().parents[1]
SESSION = str(uuid.uuid4())


def task(n, deps=(), **kwargs):
    return dict({"id": n, "objective": n, "artifact": "out.txt", "depends_on": list(deps),
                 "contains": None, "max_attempts": 1}, **kwargs)


def action(n, kind="retry", guidance="Fix the failure", new=(), deps=()):
    return {"task_id": n, "action": kind, "guidance": guidance,
            "new_tasks": list(new), "additional_dependencies": list(deps)}


def decision(*actions, question=""):
    return {"rationale": "Bounded recovery", "sol_question": question, "actions": list(actions)}


def narrative():
    return {"overview": "Fixture summary, not a live model response", "limitations": ["Structural checks only"], "next_steps": []}


class FixtureLifecycle:
    name = "fixture"

    def __init__(self, responses=(), report=None, delay=0):
        self.responses = iter(responses)
        self.packets, self.reports = [], []
        self.output, self.delay = report or narrative(), delay

    async def decide(self, packet, folder, validator):
        self.packets.append(packet)
        await asyncio.sleep(self.delay)
        response = next(self.responses)
        return response, validator(response)

    async def report(self, facts, folder):
        self.reports.append(facts)
        if isinstance(self.output, Exception):
            raise self.output
        return self.output


class StructuredBackend:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.calls = []

    async def request(self, prompt, schema, folder):
        self.calls.append((prompt, schema))
        response = next(self.responses)
        if isinstance(response, Exception):
            raise response
        write_json(folder / "response.json", response)


class LifecycleTests(unittest.TestCase):
    def execute(self, tasks, adapter, lifecycle=None, **kwargs):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "run"
            scheduler = Scheduler(root, {"tasks": tasks}, adapter, lifecycle=lifecycle,
                                  objective="fixture objective", **kwargs)
            rows = asyncio.run(asyncio.wait_for(scheduler.run(), 5))
            with closing(sqlite3.connect(root / "state.db")) as db:
                db.row_factory = sqlite3.Row
                events = [dict(r) for r in db.execute("SELECT * FROM events ORDER BY seq")]
            report = json.loads((root / "report.json").read_text()) if (root / "report.json").exists() else None
            return rows, events, report

    def test_failure_informed_fresh_retry(self):
        class Repair(MockAdapter):
            async def execute(self, t, w, trace):
                if "_runtime_retry" not in t:
                    (w / "out.txt").write_text("bad candidate")
                else:
                    retry = t["_runtime_retry"]
                    assert retry["kind"] == "verification"
                    assert "contains criterion failed" in retry["message"]
                    assert (w / retry["unverified_candidate"]).read_text() == "bad candidate"
                    assert not (w / "out.txt").exists()
                    (w / "out.txt").write_text("fixed")
        life = FixtureLifecycle()
        rows, events, report = self.execute([task("a", max_attempts=2, contains="fixed")], Repair(), life)
        self.assertEqual(rows["a"]["status"], "DONE")
        self.assertEqual(rows["a"]["attempts"], 2)
        self.assertFalse(life.packets)
        self.assertEqual(len(life.reports), 1)
        self.assertTrue(report["facts"]["all_structural_checks_passed"])
        self.assertTrue(any(e["kind"] == "worker.retry_context" for e in events))

    def test_transient_retries_without_terra(self):
        class Transient(MockAdapter):
            async def execute(self, t, w, trace):
                if "_runtime_retry" not in t:
                    raise TimeoutError("fixture timeout")
                assert t["_runtime_retry"]["kind"] == "transient"
                await super().execute(t, w, trace)
        life = FixtureLifecycle()
        rows, _, _ = self.execute([task("a", max_attempts=2)], Transient(), life)
        self.assertEqual(rows["a"]["status"], "DONE")
        self.assertFalse(life.packets)

    def test_revise_adds_repair_task_and_continues_unaffected_work(self):
        class Repair(MockAdapter):
            async def execute(self, t, w, trace):
                if t["id"] == "a" and "Recovery guidance" not in t["objective"]:
                    raise RuntimeError("unexpected interface assumption")
                if t["id"] == "a":
                    assert (w / "inputs/advice/out.txt").exists()
                    assert t["contains"] == "original criterion"
                    assert t["objective"].startswith("original objective")
                    (w / "out.txt").write_text("original criterion")
                else:
                    await super().execute(t, w, trace)
        life = FixtureLifecycle([decision(action("a", "revise", "Use the repair contract", [task("advice")], ["advice"]))], delay=.10)
        rows, events, report = self.execute([task("a", objective="original objective", contains="original criterion", max_attempts=3),
                                             task("independent"), task("downstream", ["a"])], Repair(), life, workers=2)
        self.assertTrue(all(r["status"] == "DONE" for r in rows.values()))
        self.assertEqual(rows["a"]["attempts"], 2)
        self.assertEqual(life.packets[0]["failures"]["a"]["kind"], "ambiguous")
        def seq(name, kind):
            return next(e["seq"] for e in events if e["task_id"] == name and e["kind"] == kind)
        self.assertLess(seq("independent", "task.done"), seq(None, "recovery.applied"))
        self.assertLess(seq("advice", "task.done"), seq("a", "task.done"))
        self.assertLess(seq("a", "task.done"), seq("downstream", "task.dispatched"))
        self.assertEqual(len(report["facts"]["recovery_decisions"]), 1)

    def test_batch_and_sol_consultation(self):
        class Repair(MockAdapter):
            async def execute(self, t, w, trace):
                if "Recovery guidance" not in t["objective"]:
                    raise RuntimeError("fixture blocker")
                await super().execute(t, w, trace)
        terra = StructuredBackend([decision(question="How should we fix the blocker?"),
                                   decision(action("a"), action("b")), narrative()])
        sol = StructuredBackend([{"advice": "Use a deterministic algorithm", "limitations": []}])
        life = SemanticLifecycle(terra, sol, attempts=1)
        rows, events, report = self.execute([task("a"), task("b")], Repair(), life, workers=2)
        self.assertTrue(all(r["status"] == "DONE" for r in rows.values()))
        requests = [e for e in events if e["kind"] == "decision.required"]
        self.assertEqual(len(requests), 1)
        self.assertEqual(set(json.loads(requests[0]["payload"])["failures"]), {"a", "b"})
        self.assertEqual([schema for _, schema in terra.calls], [RECOVERY_SCHEMA, RECOVERY_SCHEMA, REPORT_SCHEMA])
        self.assertEqual(sol.calls[0][1], SOL_SCHEMA)
        self.assertIn("Use a deterministic algorithm", terra.calls[1][0])
        self.assertTrue(report["facts"]["all_structural_checks_passed"])

    def test_invalid_batch_is_atomic_and_blocks_dependents(self):
        class Bad(MockAdapter):
            async def execute(self, t, w, trace):
                if t["id"] in {"a", "b"}:
                    raise RuntimeError("failure")
                await super().execute(t, w, trace)
        life = FixtureLifecycle([decision(action("a", "revise", "repair", [task("new")], ["new"]),
                                          action("b", "revise", "cycle", deps=["b"]))])
        rows, events, report = self.execute([task("a"), task("b"), task("downstream", ["a"])], Bad(), life, workers=2)
        self.assertNotIn("new", rows)
        self.assertEqual([rows[n]["status"] for n in ("a", "b", "downstream")], ["FAILED", "FAILED", "BLOCKED"])
        self.assertFalse(report["facts"]["all_structural_checks_passed"])
        self.assertTrue(any(e["kind"] == "recovery.rejected" for e in events))
        self.assertFalse(any(e["kind"] == "recovery.applied" for e in events))

    def test_recovery_validation_guards(self):
        tasks = validate_plan({"tasks": [task("a"), task("done"), task("consumer", ["a"])]})
        rows = {"a": {"status": "RECOVERING", "attempts": 1}, "done": {"status": "DONE"}, "consumer": {"status": "WAITING"}}
        failures = {"a": {"attempt_id": "x"}}
        for response in (decision(action("done")), decision(action("a", "revise", "cycle", deps=["consumer"])),
                         decision(action("a", "revise", "unrelated", [task("new")], [])),
                         decision(action("a", "revise", "limit", [task("new")], ["new"])),
                         decision(action("a", "retry", "bad", [task("new")], [])),
                         decision(action("a"), action("a")), decision(question="Sol?", *[action("a")])):
            with self.subTest(response=response), self.assertRaises(ValueError):
                recovery_proposal(response, tasks, rows, failures, 3, validate_plan)
        p, changed, abandoned = recovery_proposal(decision(action("a")), tasks, rows, failures, 3, validate_plan)
        self.assertEqual(p["done"], tasks["done"])
        self.assertEqual(p["a"]["contains"], tasks["a"]["contains"])
        self.assertEqual(p["a"]["artifact"], tasks["a"]["artifact"])
        self.assertEqual(changed, {"a"})
        self.assertFalse(abandoned)

    def test_recovery_budget_prevents_infinite_loop(self):
        class Fail(MockAdapter):
            async def execute(self, t, w, trace):
                raise RuntimeError("never succeeds")
        life = FixtureLifecycle([decision(action("a"))])
        rows, _, report = self.execute([task("a")], Fail(), life, max_recovery_rounds=1)
        self.assertEqual(rows["a"]["status"], "FAILED")
        self.assertEqual(rows["a"]["attempts"], 2)
        self.assertIn("round limit", rows["a"]["detail"])
        self.assertEqual(len(life.packets), 1)
        self.assertFalse(report["facts"]["all_structural_checks_passed"])

    def test_integrity_and_environment_are_not_retried(self):
        class Unsafe(MockAdapter):
            async def execute(self, t, w, trace):
                if t["id"] == "a":
                    (w / "out.txt").symlink_to("/etc/hosts")
                else:
                    raise FileNotFoundError("missing executable")
        life = FixtureLifecycle()
        rows, _, report = self.execute([task("a", max_attempts=3), task("b", max_attempts=3)], Unsafe(), life)
        self.assertEqual([rows[n]["status"] for n in ("a", "b")], ["FAILED", "FAILED"])
        self.assertEqual([rows[n]["attempts"] for n in ("a", "b")], [1, 1])
        self.assertFalse(life.packets)
        self.assertEqual(report["facts"]["tasks"]["a"]["last_failure"]["kind"], "integrity")
        self.assertEqual(report["facts"]["tasks"]["b"]["last_failure"]["kind"], "environment")

    def test_report_fallback_preserves_actual_status(self):
        life = FixtureLifecycle(report=PlanningError("report service unavailable"))
        rows, events, report = self.execute([task("a")], MockAdapter(), life)
        self.assertEqual(rows["a"]["status"], "DONE")
        self.assertTrue(report["facts"]["all_structural_checks_passed"])
        self.assertIsNone(report["narrative"])
        self.assertIn("unavailable", report["report_error"])
        self.assertTrue(any(e["kind"] == "run.reported" for e in events))

    def test_report_rechecks_accepted_artifact_digest(self):
        class Corrupt(MockAdapter):
            async def execute(self, t, w, trace):
                if t["id"] == "b":
                    (w.parents[3] / "artifacts/a/out.txt").write_text("changed after acceptance")
                await super().execute(t, w, trace)
        rows, _, report = self.execute([task("a"), task("b", ["a"])], Corrupt(), FixtureLifecycle())
        self.assertTrue(all(r["status"] == "DONE" for r in rows.values()))
        self.assertFalse(report["facts"]["all_structural_checks_passed"])
        self.assertFalse(report["facts"]["tasks"]["a"]["accepted_bytes_match"])

    def test_report_facts_do_not_accept_model_claim(self):
        class Fail(MockAdapter):
            async def execute(self, t, w, trace):
                raise RuntimeError("failure")
        life = FixtureLifecycle([decision(action("a", "abandon", ""))], report={"overview": "All tasks succeeded (incorrect fixture claim)", "limitations": [], "next_steps": []})
        rows, _, report = self.execute([task("a")], Fail(), life)
        self.assertEqual(rows["a"]["status"], "FAILED")
        self.assertFalse(report["facts"]["all_structural_checks_passed"])
        self.assertEqual(report["narrative_source"], "fixture")

    @unittest.skipIf(os.name == "nt", "POSIX fixture executable")
    def test_exact_codex_session_resume(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake = root / "codex"
            fake.write_text(f"#!{sys.executable}\n" + f"SESSION={SESSION!r}\n" + '''import json, sys
from pathlib import Path
args = sys.argv[1:]
assert args[0] == 'exec'
assert args[args.index('--sandbox')+1] == 'workspace-write'
assert args[-1] == '-'
prompt = sys.stdin.read()
if 'resume' in args:
    assert args[args.index('resume')+1] == SESSION
    assert 'resume_exact_session' in prompt
    assert Path('out.txt').read_text() == 'bad'
    Path('out.txt').write_text('fixed')
else:
    Path('out.txt').write_text('bad')
print(json.dumps({'type':'thread.started','thread_id':SESSION}))
print(json.dumps({'type':'turn.completed','usage':{}}))
''')
            fake.chmod(0o700)
            rows, events, report = self.execute([task("a", max_attempts=2, contains="fixed")],
                CodexAdapter(executable=str(fake), resume_workers=True), FixtureLifecycle())
            self.assertEqual(rows["a"]["status"], "DONE")
            self.assertEqual(rows["a"]["attempts"], 2)
            retry = next(json.loads(e["payload"]) for e in events if e["kind"] == "worker.retry_context")
            self.assertEqual(retry["mode"], "resume_exact_session")

    def test_changed_contract_never_resumes_previous_session(self):
        class Repair(MockAdapter):
            resume_workers = True
            async def execute(self, t, w, trace):
                trace.write_text(json.dumps({"type": "thread.started", "thread_id": SESSION}) + "\n")
                if "Recovery guidance" not in t["objective"]:
                    (w / "out.txt").write_text("bad")
                else:
                    assert "_resume_session" not in t
                    assert t["_runtime_retry"]["mode"] == "fresh_attempt"
                    (w / "out.txt").write_text("fixed")
        rows, _, _ = self.execute([task("a", contains="fixed")], Repair(), FixtureLifecycle([decision(action("a"))]))
        self.assertEqual(rows["a"]["status"], "DONE")

    def test_semantic_invalid_response_repair(self):
        class Repair(MockAdapter):
            async def execute(self, t, w, trace):
                if "Recovery guidance" not in t["objective"]:
                    raise RuntimeError("failure")
                await super().execute(t, w, trace)
        terra = StructuredBackend([decision(action("not-a-task")), decision(action("a")), narrative()])
        rows, _, _ = self.execute([task("a")], Repair(), SemanticLifecycle(terra, attempts=2))
        self.assertEqual(rows["a"]["status"], "DONE")
        self.assertIn("Repair this validation error", terra.calls[1][0])

    def test_mock_cli_reporting_and_manual_compatibility(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            cmd = [sys.executable, str(RUNTIME / "orchestrator.py")]
            start = subprocess.run(cmd + ["start", "Report", "--backend", "mock", "--run-dir", str(folder / "run")], capture_output=True, text=True)
            self.assertEqual(start.returncode, 0, start.stderr)
            self.assertEqual(json.loads(start.stdout)["deliver"]["status"], "DONE")
            report = subprocess.run(cmd + ["report", str(folder / "run")], capture_output=True, text=True)
            self.assertEqual(report.returncode, 0, report.stderr)
            self.assertIn("Runtime-verified structural status: PASS", report.stdout)
            self.assertIn("mock run", report.stdout)
            manual = subprocess.run(cmd + ["run", str(RUNTIME / "example.json"), "--run-dir", str(folder / "manual")], capture_output=True, text=True)
            self.assertEqual(manual.returncode, 0, manual.stderr)
            self.assertFalse((folder / "manual/report.json").exists())
            reviewed = subprocess.run(cmd + ["run", str(RUNTIME / "example.json"), "--run-dir", str(folder / "reviewed"), "--terra-objective", "Reviewed plan"], capture_output=True, text=True)
            self.assertEqual(reviewed.returncode, 0, reviewed.stderr)
            self.assertTrue((folder / "reviewed/report.json").exists())


if __name__ == "__main__":
    unittest.main()
