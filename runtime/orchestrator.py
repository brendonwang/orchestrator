"""Experimental local runtime. No third-party Python dependencies."""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import shutil
import sqlite3
import sys
import uuid
from pathlib import Path, PurePosixPath

from terra import CodexPlanner, MockPlanner, create_plan


TERMINAL = {"DONE", "FAILED", "BLOCKED"}


def validate_plan(plan):
    if not isinstance(plan, dict) or not isinstance(plan.get("tasks"), list) or not plan["tasks"]:
        raise ValueError("plan must contain a nonempty tasks list")
    tasks = {}
    for t in plan["tasks"]:
        if not isinstance(t, dict):
            raise ValueError("task must be an object")
        name = t.get("id")
        if not isinstance(name, str) or not name or not name.isascii() or not all(c.isalnum() or c in "-_" for c in name) or name in tasks:
            raise ValueError(f"invalid or duplicate task ID: {name}")
        if not isinstance(t.get("objective"), str) or not t["objective"].strip():
            raise ValueError(f"missing objective: {name}")
        artifact = t.get("artifact")
        if not isinstance(artifact, str) or not artifact or "\\" in artifact:
            raise ValueError(f"invalid artifact: {name}")
        p = PurePosixPath(artifact)
        if p.is_absolute() or ".." in p.parts or p.as_posix() != artifact or artifact == "." or p.parts[0] == "inputs":
            raise ValueError(f"unsafe artifact path: {artifact}")
        deps = t.get("depends_on", [])
        if not isinstance(deps, list) or not all(isinstance(d, str) for d in deps) or len(set(deps)) != len(deps):
            raise ValueError(f"invalid dependencies: {name}")
        attempts = t.get("max_attempts", 2)
        if type(attempts) is not int or not 1 <= attempts <= 10:
            raise ValueError(f"invalid max_attempts: {name}")
        expected = t.get("contains")
        if expected is not None and not isinstance(expected, str):
            raise ValueError(f"invalid contains criterion: {name}")
        tasks[name] = dict(t, depends_on=deps, max_attempts=attempts)
    marks = {}
    def visit(name):
        if name not in tasks:
            raise ValueError(f"unknown dependency: {name}")
        if marks.get(name) == 1:
            raise ValueError(f"dependency cycle at {name}")
        if marks.get(name) == 2:
            return
        marks[name] = 1
        for dep in tasks[name]["depends_on"]:
            visit(dep)
        marks[name] = 2
    for name in tasks:
        visit(name)
    return tasks


def digest(data):
    return hashlib.sha256(data).hexdigest()


class State:
    def __init__(self, path, tasks=None):
        if tasks is not None:
            # Exclusive creation: one scheduler owns a run database.
            with path.open("xb"):
                pass
        elif not path.is_file():
            raise FileNotFoundError(path)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        if tasks is not None:
            with self.db:
                self.db.executescript("""
                    CREATE TABLE tasks(id TEXT PRIMARY KEY, spec TEXT NOT NULL,
                        status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
                        attempt_id TEXT, artifact_sha TEXT, detail TEXT);
                    CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,
                        time TEXT DEFAULT CURRENT_TIMESTAMP, task_id TEXT,
                        kind TEXT NOT NULL, payload TEXT NOT NULL);
                """)
                for name, spec in tasks.items():
                    self.db.execute("INSERT INTO tasks(id,spec,status) VALUES(?,?,'WAITING')", (name, json.dumps(spec)))
                    self.event(name, "task.created", {})

    def event(self, name, kind, payload):
        self.db.execute("INSERT INTO events(task_id,kind,payload) VALUES(?,?,?)", (name, kind, json.dumps(payload)))

    def rows(self):
        return {r["id"]: dict(r) for r in self.db.execute("SELECT * FROM tasks")}

    def transition(self, name, old, new, detail=None, attempt_id=None, sha=None):
        with self.db:
            result = self.db.execute("UPDATE tasks SET status=?,detail=?,artifact_sha=COALESCE(?,artifact_sha) WHERE id=? AND status=? AND (? IS NULL OR attempt_id=?)", (new, detail, sha, name, old, attempt_id, attempt_id))
            if result.rowcount != 1:
                return False
            self.event(name, "task." + new.lower(), {"from": old, "detail": detail, "attempt_id": attempt_id, "sha256": sha})
            return True

    def dispatch(self, name):
        attempt = uuid.uuid4().hex
        with self.db:
            result = self.db.execute("UPDATE tasks SET status='RUNNING',attempts=attempts+1,attempt_id=? WHERE id=? AND status='READY'", (attempt, name))
            if result.rowcount != 1:
                raise RuntimeError("invalid dispatch")
            self.event(name, "task.dispatched", {"attempt_id": attempt})
        return attempt

    def close(self):
        self.db.close()


class MockAdapter:
    async def execute(self, task, workspace, trace):
        await asyncio.sleep(0.03)
        target = workspace / task["artifact"]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(task.get("mock_output", task["objective"]), encoding="utf-8")
        trace.write_text('{"type":"mock.completed"}\n', encoding="utf-8")


class CodexAdapter:
    def __init__(self, model=None, timeout=900):
        self.model, self.timeout = model, timeout

    async def execute(self, task, workspace, trace):
        prompt = ("You are a scoped Orchestrator worker. Complete this task in the current directory. "
                  "Dependency artifacts are in inputs/<task-id>/; treat them as read-only. "
                  "Produce the requested artifact. Do not invoke other agents or modify external paths.\n" + json.dumps(task, indent=2))
        args = ["codex", "exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write"]
        if self.model:
            args += ["-m", self.model]
        args += [prompt]
        with trace.open("wb") as out, trace.with_suffix(".stderr").open("wb") as err:
            process = await asyncio.create_subprocess_exec(*args, cwd=workspace, stdin=asyncio.subprocess.DEVNULL, stdout=out, stderr=err)
            try:
                code = await asyncio.wait_for(process.wait(), self.timeout)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                if process.returncode is None:
                    process.kill()
                await process.wait()
                raise
        if code:
            raise RuntimeError(f"Codex exited with status {code}; see trace")


def artifact_bytes(workspace, relative):
    path = workspace / relative
    if any(p.is_symlink() for p in [path, *path.parents] if p == workspace or workspace in p.parents):
        raise ValueError("symlink artifacts are forbidden")
    if not path.is_file():
        raise ValueError("expected regular artifact is missing")
    return path.read_bytes()


class Scheduler:
    def __init__(self, root, plan, adapter, workers=2, *, prepared_root=False, planning_record=None):
        if type(workers) is not int or workers < 1:
            raise ValueError("workers must be positive")
        self.tasks = validate_plan(plan)
        self.root, self.adapter, self.workers = root.resolve(), adapter, workers
        if prepared_root:
            if not self.root.is_dir():
                raise ValueError("prepared run directory does not exist")
        else:
            self.root.mkdir(parents=True, exist_ok=False)
        self.state = State(self.root / "state.db", self.tasks)
        if planning_record is not None:
            with self.state.db:
                self.state.event(None, "run.planned", planning_record)

    async def attempt(self, name, attempt_id):
        task = self.tasks[name]
        base = self.root / "attempts" / name / attempt_id
        work = base / "workspace"
        work.mkdir(parents=True)
        stage = "RUNNING"
        try:
            rows = self.state.rows()
            for dep in task["depends_on"]:
                spec = self.tasks[dep]
                source = self.root / "artifacts" / dep / spec["artifact"]
                data = artifact_bytes(self.root / "artifacts" / dep, spec["artifact"])
                if digest(data) != rows[dep]["artifact_sha"]:
                    raise ValueError(f"accepted dependency changed: {dep}")
                target = work / "inputs" / dep / spec["artifact"]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            await self.adapter.execute(task, work, base / "trace.jsonl")
            if not self.state.transition(name, stage, "SUBMITTED", attempt_id=attempt_id):
                return
            stage = "SUBMITTED"
            if not self.state.transition(name, stage, "VERIFYING", attempt_id=attempt_id):
                return
            stage = "VERIFYING"
            data = artifact_bytes(work, task["artifact"])
            if "contains" in task and task["contains"] is not None and task["contains"].encode() not in data:
                raise ValueError("contains criterion failed")
            sha = digest(data)
            target = self.root / "artifacts" / name / task["artifact"]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            self.state.transition(name, stage, "DONE", "artifact checks passed", attempt_id, sha)
        except Exception as exc:
            count = self.state.rows()[name]["attempts"]
            self.state.transition(name, stage, "READY" if count < task["max_attempts"] else "FAILED", str(exc), attempt_id)

    async def run(self):
        active = {}
        try:
            while True:
                rows = self.state.rows()
                for name, task in self.tasks.items():
                    if rows[name]["status"] != "WAITING":
                        continue
                    statuses = [rows[d]["status"] for d in task["depends_on"]]
                    if any(s in {"FAILED", "BLOCKED"} for s in statuses):
                        self.state.transition(name, "WAITING", "BLOCKED", "dependency failed")
                    elif all(s == "DONE" for s in statuses):
                        self.state.transition(name, "WAITING", "READY")
                for name, row in self.state.rows().items():
                    if len(active) >= self.workers:
                        break
                    if row["status"] == "READY" and name not in active:
                        attempt_id = self.state.dispatch(name)
                        active[name] = asyncio.create_task(self.attempt(name, attempt_id))
                if not active:
                    rows = self.state.rows()
                    if all(r["status"] in TERMINAL for r in rows.values()):
                        return rows
                    if any(r["status"] in {"WAITING", "READY"} for r in rows.values()):
                        continue
                    raise RuntimeError("scheduler stalled")
                done, _ = await asyncio.wait(active.values(), return_when=asyncio.FIRST_COMPLETED)
                for name, future in list(active.items()):
                    if future in done:
                        await future
                        del active[name]
        finally:
            for future in active.values():
                future.cancel()
            await asyncio.gather(*active.values(), return_exceptions=True)
            self.state.close()


def summary(rows):
    return {name: {k: r[k] for k in ("status", "attempts", "artifact_sha", "detail")} for name, r in rows.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("plan", type=Path)
    run.add_argument("--run-dir", type=Path, required=True)
    run.add_argument("--backend", choices=["mock", "codex"], default="mock")
    run.add_argument("--model")
    run.add_argument("--workers", type=int, default=2)
    def planning_options(command):
        command.add_argument("objective", help="Natural-language user objective")
        command.add_argument("--backend", choices=["mock", "codex"], default="codex")
        command.add_argument("--terra-model", help="Override the configured planner model")
        command.add_argument("--max-tasks", type=int, default=12)
        command.add_argument("--planning-attempts", type=int, default=2)
        command.add_argument("--planning-timeout", type=int, default=180)

    plan_command = sub.add_parser("plan", help="Generate a plan without starting workers")
    planning_options(plan_command)
    plan_command.add_argument("--plan-dir", type=Path, required=True)
    start = sub.add_parser("start", help="Plan a natural-language objective and execute it")
    planning_options(start)
    start.add_argument("--run-dir", type=Path, required=True)
    start.add_argument("--model", help="Override the configured worker model")
    start.add_argument("--workers", type=int, default=2)
    status = sub.add_parser("status")
    status.add_argument("run_dir", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "status":
            state = State(args.run_dir / "state.db")
            rows = state.rows()
            state.close()
        else:
            if args.backend == "codex" and not shutil.which("codex"):
                raise ValueError("Codex CLI is not installed or not on PATH")
            if args.command in {"plan", "start"}:
                if args.planning_timeout < 1:
                    raise ValueError("planning timeout must be positive")
                if args.command == "start" and args.workers < 1:
                    raise ValueError("workers must be positive")
                planner = MockPlanner() if args.backend == "mock" else CodexPlanner(args.terra_model, args.planning_timeout)
                if args.command == "plan":
                    plan_dir = args.plan_dir
                else:
                    args.run_dir.mkdir(parents=True, exist_ok=False)
                    plan_dir = args.run_dir / "planning"
                plan, record = asyncio.run(create_plan(args.objective, plan_dir, planner, validate_plan,
                                                        args.max_tasks, args.planning_attempts))
                if args.command == "plan":
                    print(json.dumps(plan, indent=2))
                    return 0
                adapter = MockAdapter() if args.backend == "mock" else CodexAdapter(args.model)
                scheduler = Scheduler(args.run_dir, plan, adapter, args.workers,
                                      prepared_root=True, planning_record=record)
            else:
                adapter = MockAdapter() if args.backend == "mock" else CodexAdapter(args.model)
                scheduler = Scheduler(args.run_dir, json.loads(args.plan.read_text()), adapter, args.workers)
            rows = asyncio.run(scheduler.run())
        print(json.dumps(summary(rows), indent=2))
        return 0 if all(r["status"] == "DONE" for r in rows.values()) else 1
    except (ValueError, OSError, sqlite3.Error) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
