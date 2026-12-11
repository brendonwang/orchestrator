import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from orchestrator import MockAdapter, Scheduler, validate_plan
from terra import (CodexPlanner, MockPlanner, PlanningError, UnsupportedObjective,
                   create_plan, normalize_decision, strict_json, write_json)

RUNTIME = Path(__file__).resolve().parents[1]


def task(name, deps=(), **changes):
    return dict({"id": name, "objective": name, "artifact": "out.txt", "depends_on": list(deps),
                 "contains": None, "max_attempts": 1}, **changes)


def decision(*tasks):
    return {"decision": "execute", "rationale": "Decompose only necessary independent work", "tasks": list(tasks)}


class SequencePlanner:
    name = "fixture"
    model = "test-planner"

    def __init__(self, responses):
        self.responses = iter(responses)
        self.prompts = []

    async def propose(self, prompt, objective, folder):
        self.prompts.append(prompt)
        response = next(self.responses)
        if isinstance(response, str):
            (folder / "response.json").write_text(response)
        else:
            write_json(folder / "response.json", response)


class TerraTests(unittest.TestCase):
    def test_mock_and_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "run"
            root.mkdir()
            plan, record = asyncio.run(create_plan("Write a report", root / "planning", MockPlanner(), validate_plan))
            self.assertEqual(plan["tasks"][0]["objective"], "Write a report")
            self.assertEqual(record["backend"], "mock")
            self.assertEqual(record["attempts"], 1)
            import hashlib
            self.assertEqual(record["plan_sha256"], hashlib.sha256((root / "planning/plan.json").read_bytes()).hexdigest())
            rows = asyncio.run(Scheduler(root, plan, MockAdapter(), prepared_root=True, planning_record=record).run())
            self.assertEqual(rows["deliver"]["status"], "DONE")
            with sqlite3.connect(root / "state.db") as db:
                event = db.execute("SELECT payload FROM events WHERE kind='run.planned'").fetchone()
            self.assertEqual(json.loads(event[0]), record)

    def test_repair_and_handoff(self):
        planner = SequencePlanner([decision(task("a", ["b"]), task("b", ["a"])),
                                   decision(task("a"), task("b"), task("c", ["a", "b"]))])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "run"
            plan, record = asyncio.run(create_plan("Synthesize two sources", root / "planning", planner, validate_plan))
            self.assertEqual(record["attempts"], 2)
            self.assertIn("dependency cycle", planner.prompts[1])
            self.assertEqual(json.loads((root / "planning/attempt-1/validation.json").read_text())["status"], "invalid")
            rows = asyncio.run(Scheduler(root, plan, MockAdapter(), prepared_root=True, planning_record=record).run())
            self.assertTrue(all(r["status"] == "DONE" for r in rows.values()))

    def test_rejects_exhausted_repairs(self):
        planner = SequencePlanner(["not JSON", decision(task("a", ["missing"]))])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "planning"
            with self.assertRaisesRegex(PlanningError, "after 2 attempts"):
                asyncio.run(create_plan("Test", folder, planner, validate_plan))
            self.assertFalse((folder / "plan.json").exists())
            self.assertFalse((folder.parent / "state.db").exists())
            self.assertEqual(len(planner.prompts), 2)

    def test_unsupported_is_not_retried(self):
        planner = SequencePlanner([{"decision": "unsupported", "rationale": "Requires repository merge", "tasks": []}])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "planning"
            with self.assertRaisesRegex(UnsupportedObjective, "repository merge"):
                asyncio.run(create_plan("Edit existing project", folder, planner, validate_plan))
            self.assertEqual(len(planner.prompts), 1)
            self.assertFalse((folder / "plan.json").exists())

    def test_policy_and_validation(self):
        bad = [decision(task("a", mock_output="fake")), decision(task("a", max_attempts=10)),
               decision(task("a", artifact="../escape")), decision(task("a", artifact="C:bad")),
               decision(task("a", artifact="inputs/secret")), decision(task("a", artifact="x\x00.txt")),
               decision(task("a", contains="")), decision(task("a"), task("b")),
               decision(task("a", ["a"])), decision(task("a"), task("a"))]
        for response in bad:
            with self.subTest(response=response), self.assertRaises(ValueError):
                normalize_decision(response, 1, validate_plan)
        for raw in (b'{"tasks":[],"tasks":[]}', b'{"n":NaN}', b'[] trailing'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                strict_json(raw)

    def test_plan_cli_is_preview_and_start_executes(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            base = [sys.executable, str(RUNTIME / "orchestrator.py")]
            preview = subprocess.run(base + ["plan", "Report", "--backend", "mock", "--plan-dir", str(folder / "plan")], capture_output=True, text=True)
            self.assertEqual(preview.returncode, 0, preview.stderr)
            self.assertFalse((folder / "plan/state.db").exists())
            command = base + ["start", "Report", "--backend", "mock", "--run-dir", str(folder / "run")]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["deliver"]["status"], "DONE")
            self.assertEqual(subprocess.run(command, capture_output=True).returncode, 2)
            self.assertTrue((folder / "run/planning/decision.json").exists())

    @unittest.skipIf(os.name == "nt", "fixture executable uses a POSIX shebang")
    def test_codex_adapter_with_executable_fixture(self):
        # A real subprocess checks the CLI contract; it is not a live Codex/model test.
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            fake = folder / "codex"
            fake.write_text(f"#!{sys.executable}\n" + '''import json, sys
from pathlib import Path
args = sys.argv[1:]
assert args[0] == 'exec'
assert args[args.index('--sandbox')+1] == 'read-only'
assert args[args.index('-m')+1] == 'test-terra'
assert args[-1] == '-'
assert 'fixture objective' in sys.stdin.read()
schema = json.loads(Path(args[args.index('--output-schema')+1]).read_text())
assert schema['additionalProperties'] is False
assert schema['properties']['tasks']['items']['additionalProperties'] is False
Path(args[args.index('--output-last-message')+1]).write_text(json.dumps({
'decision':'execute','rationale':'fixture','tasks':[{'id':'deliver','objective':'fixture','artifact':'result.txt','depends_on':[],'contains':None,'max_attempts':1}]}))
print(json.dumps({'type':'fixture.completed'}))
''')
            fake.chmod(0o700)
            plan, record = asyncio.run(create_plan("fixture objective", folder / "plan", CodexPlanner("test-terra", executable=str(fake)), validate_plan))
            self.assertEqual(plan["tasks"][0]["id"], "deliver")
            self.assertEqual(record["model"], "test-terra")
            self.assertIn("fixture.completed", (folder / "plan/attempt-1/trace.jsonl").read_text())

    def test_backend_failure_not_retried(self):
        class Broken(SequencePlanner):
            async def propose(self, prompt, objective, folder):
                self.prompts.append(prompt)
                raise OSError("CLI unavailable")
        planner = Broken([])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "planning"
            with self.assertRaisesRegex(PlanningError, "CLI unavailable"):
                asyncio.run(create_plan("Test", folder, planner, validate_plan))
            self.assertEqual(len(planner.prompts), 1)
            self.assertEqual(json.loads((folder / "attempt-1/validation.json").read_text())["status"], "backend_error")


if __name__ == "__main__":
    unittest.main()
