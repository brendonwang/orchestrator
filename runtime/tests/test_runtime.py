import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from orchestrator import MockAdapter, Scheduler, State, validate_plan


def task(name, deps=(), **kwargs):
    return dict(id=name, objective=name, artifact="result.txt", depends_on=list(deps), **kwargs)


class RuntimeTests(unittest.TestCase):
    def execute(self, tasks, adapter=None):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "run"
            scheduler = Scheduler(root, {"tasks": tasks}, adapter or MockAdapter(), 2)
            rows = asyncio.run(scheduler.run())
            state = State(root / "state.db")
            events = [dict(r) for r in state.db.execute("SELECT * FROM events ORDER BY seq")]
            self.assertEqual(state.rows(), rows)
            state.close()
            return rows, events

    def test_parallel_and_dependency(self):
        rows, events = self.execute([task("a"), task("b"), task("c", ["a", "b"])])
        self.assertTrue(all(r["status"] == "DONE" for r in rows.values()))
        def index(name, kind):
            return next(i for i, e in enumerate(events) if e["task_id"] == name and e["kind"] == kind)
        self.assertLess(index("b", "task.dispatched"), index("a", "task.done"))
        self.assertGreater(index("c", "task.dispatched"), index("b", "task.done"))
        self.assertTrue(rows["c"]["artifact_sha"])

    def test_retry_then_block(self):
        rows, _ = self.execute([task("a", contains="missing"), task("b", ["a"]), task("c", ["b"])])
        self.assertEqual(rows["a"]["attempts"], 2)
        self.assertEqual([rows[x]["status"] for x in "abc"], ["FAILED", "BLOCKED", "BLOCKED"])

    def test_dependency_artifact(self):
        class ReadAdapter(MockAdapter):
            async def execute(self, t, workspace, trace):
                if t["id"] == "b":
                    assert (workspace / "inputs/a/result.txt").read_text() == "a"
                await super().execute(t, workspace, trace)
        rows, _ = self.execute([task("a"), task("b", ["a"])], ReadAdapter())
        self.assertEqual(rows["b"]["status"], "DONE")

    def test_validation(self):
        for tasks in ([task("a", ["b"])], [task("a", ["a"])], [task("a"), task("a")], [dict(task("a"), artifact="../escape")]):
            with self.subTest(tasks=tasks), self.assertRaises(ValueError):
                validate_plan({"tasks": tasks})

    def test_stale_attempt(self):
        with tempfile.TemporaryDirectory() as folder:
            state = State(Path(folder) / "state.db", validate_plan({"tasks": [task("a")]}))
            state.transition("a", "WAITING", "READY")
            attempt = state.dispatch("a")
            self.assertFalse(state.transition("a", "RUNNING", "DONE", attempt_id="wrong"))
            self.assertTrue(state.transition("a", "RUNNING", "READY", attempt_id=attempt))
            state.dispatch("a")
            self.assertFalse(state.transition("a", "RUNNING", "DONE", attempt_id=attempt))
            state.close()

    def test_symlink_rejected(self):
        class SymlinkAdapter(MockAdapter):
            async def execute(self, t, workspace, trace):
                (workspace / "result.txt").symlink_to("/etc/hosts")
        rows, _ = self.execute([task("a", max_attempts=1)], SymlinkAdapter())
        self.assertEqual(rows["a"]["status"], "FAILED")
        self.assertIn("symlink", rows["a"]["detail"])


if __name__ == "__main__":
    unittest.main()
