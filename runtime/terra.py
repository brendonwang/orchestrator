"""Terra: initial semantic planning, separate from deterministic scheduling."""
from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path


TASK_FIELDS = {"id", "objective", "artifact", "depends_on", "contains", "max_attempts"}
MAX_RESPONSE_BYTES = 262144
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "decision": {"type": "string", "enum": ["execute", "unsupported"]},
        "rationale": {"type": "string"},
        "tasks": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "id": {"type": "string"}, "objective": {"type": "string"},
                "artifact": {"type": "string"},
                "depends_on": {"type": "array", "items": {"type": "string"}},
                "contains": {"type": ["string", "null"]},
                "max_attempts": {"type": "integer"},
            }, "required": sorted(TASK_FIELDS),
        }},
    }, "required": ["decision", "rationale", "tasks"],
}


class PlanningError(ValueError):
    pass


class UnsupportedObjective(PlanningError):
    pass


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise PlanningError(f"duplicate JSON key: {key}")
            result[key] = value
        return result
    def constant(value):
        raise PlanningError(f"invalid JSON constant: {value}")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise PlanningError("planner response exceeds size limit")
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)


def normalize_decision(response, max_tasks, validate_plan):
    if not isinstance(response, dict) or set(response) != {"decision", "rationale", "tasks"}:
        raise PlanningError("expected exactly decision, rationale, tasks")
    rationale = response["rationale"]
    if not isinstance(rationale, str) or not rationale.strip() or len(rationale) > 4000:
        raise PlanningError("invalid planning rationale")
    tasks = response["tasks"]
    if not isinstance(tasks, list):
        raise PlanningError("tasks must be a list")
    if response["decision"] == "unsupported":
        if tasks:
            raise PlanningError("unsupported decision must have no tasks")
        raise UnsupportedObjective(rationale)
    if response["decision"] != "execute":
        raise PlanningError("invalid decision")
    if not 1 <= len(tasks) <= max_tasks:
        raise PlanningError(f"expected 1 to {max_tasks} tasks")
    for task in tasks:
        if not isinstance(task, dict) or set(task) != TASK_FIELDS:
            raise PlanningError("unexpected or missing task fields")
        for key, limit in (("id", 80), ("artifact", 240), ("objective", 30000)):
            value = task[key]
            if not isinstance(value, str) or not value.strip() or len(value) > limit:
                raise PlanningError(f"invalid task {key}")
        if any(ord(c) < 32 or ord(c) == 127 or c in ':\\' for c in task["artifact"]):
            raise PlanningError("invalid artifact characters")
        if type(task["max_attempts"]) is not int or not 1 <= task["max_attempts"] <= 3:
            raise PlanningError("max_attempts must be 1 to 3")
        criterion = task["contains"]
        if criterion is not None and (not isinstance(criterion, str) or not criterion.strip() or len(criterion) > 500):
            raise PlanningError("contains must be null or a nonempty literal of at most 500 characters")
    plan = {"tasks": tasks}
    validated = validate_plan(plan)
    return {"tasks": list(validated.values())}


def planning_prompt(objective, max_tasks, feedback=None):
    prompt = f"""You are Terra, Orchestrator's strategic coordinator. Plan only; never implement, call other agents, or modify files. Minimize unnecessary delegation and handoffs. Use one cohesive task if it suffices, otherwise create a small DAG of independently useful tasks (at most {max_tasks}).
Runtime capabilities: each task runs in a new isolated directory, produces exactly one regular file at its relative artifact path, and receives only the accepted artifacts of its direct dependencies at inputs/<task-id>/<artifact>. There is no shared repository checkout, multi-file merge, dynamic replanning, or semantic test runner yet. If the objective cannot be fulfilled under these constraints, return decision=unsupported, a precise rationale, and an empty task list. Do not claim unsupported capabilities. A single self-contained source file or report can be feasible; modifying an existing repository is not.
For execute, specify unique ASCII IDs (letters, numbers, hyphens, underscores), relative safe artifact paths, actual task dependencies, self-contained objectives that explain inputs and observable acceptance requirements, a literal contains check only if meaningful (otherwise null), and 1-3 max_attempts. Include a final synthesis task only if needed; it must directly depend on every artifact it needs. Do not insert needless architecture tasks. Never invent external access, completed work, or test results. The rationale should explain the decomposition and limitations. Return only the structured decision.
User objective (JSON string): {json.dumps(objective, ensure_ascii=False)}"""
    if feedback:
        prompt += "\nPrevious response was invalid. Repair this validation error: " + json.dumps(feedback[:2000])
    return prompt


class MockPlanner:
    name = "mock"
    model = None

    async def propose(self, prompt, objective, folder):
        # Deliberately not an AI-generated decomposition.
        write_json(folder / "response.json", {
            "decision": "execute", "rationale": "Deterministic single-task mock fixture; not a semantic plan.",
            "tasks": [{"id": "deliver", "objective": objective, "artifact": "result.txt",
                       "depends_on": [], "contains": None, "max_attempts": 1}],
        })
        (folder / "trace.jsonl").write_text('{"type":"mock.planned"}\n', encoding="utf-8")


class CodexPlanner:
    name = "codex"

    def __init__(self, model=None, timeout=180, executable="codex"):
        self.model, self.timeout, self.executable = model, timeout, executable

    async def propose(self, prompt, objective, folder):
        schema = folder / "schema.json"
        write_json(schema, SCHEMA)
        args = [self.executable, "exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only",
                "--output-schema", str(schema.resolve()), "--output-last-message", str((folder / "response.json").resolve())]
        if self.model:
            args += ["-m", self.model]
        args += ["-"]
        with (folder / "trace.jsonl").open("wb") as out, (folder / "stderr.log").open("wb") as err:
            process = await asyncio.create_subprocess_exec(*args, cwd=folder, stdin=asyncio.subprocess.PIPE, stdout=out, stderr=err)
            try:
                await asyncio.wait_for(process.communicate(prompt.encode("utf-8")), self.timeout)
            except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
                if process.returncode is None:
                    process.kill()
                await process.wait()
                if isinstance(exc, asyncio.TimeoutError):
                    raise PlanningError("Terra planning timed out; see planning trace") from exc
                raise
        if process.returncode:
            raise PlanningError(f"Terra Codex exited with status {process.returncode}; see planning trace")


async def create_plan(objective, folder, planner, validate_plan, max_tasks=12, max_attempts=2):
    if not isinstance(objective, str) or not objective.strip() or len(objective) > 30000:
        raise PlanningError("objective must be nonempty and at most 30000 characters")
    if type(max_tasks) is not int or not 1 <= max_tasks <= 64:
        raise PlanningError("max_tasks must be 1 to 64")
    if type(max_attempts) is not int or not 1 <= max_attempts <= 4:
        raise PlanningError("planning attempts must be 1 to 4")
    folder = folder.resolve()
    folder.mkdir(parents=True, exist_ok=False)
    request = {"objective": objective, "backend": planner.name, "model": planner.model,
               "max_tasks": max_tasks, "max_attempts": max_attempts}
    write_json(folder / "request.json", request)
    feedback = None
    for number in range(1, max_attempts + 1):
        attempt = folder / f"attempt-{number}"
        attempt.mkdir()
        prompt = planning_prompt(objective, max_tasks, feedback)
        (attempt / "prompt.txt").write_text(prompt, encoding="utf-8")
        try:
            await planner.propose(prompt, objective, attempt)
        except (OSError, PlanningError) as exc:
            write_json(attempt / "validation.json", {"status": "backend_error", "error": str(exc)})
            raise PlanningError(str(exc)) from exc
        try:
            path = attempt / "response.json"
            if path.is_symlink() or not path.is_file():
                raise PlanningError("missing regular planner response")
            with path.open("rb") as f:
                response = strict_json(f.read(MAX_RESPONSE_BYTES + 1))
            plan = normalize_decision(response, max_tasks, validate_plan)
        except UnsupportedObjective as exc:
            write_json(attempt / "validation.json", {"status": "unsupported", "error": str(exc)})
            raise
        except (ValueError, OSError, RecursionError) as exc:
            feedback = str(exc)
            write_json(attempt / "validation.json", {"status": "invalid", "error": feedback})
            continue
        write_json(attempt / "validation.json", {"status": "valid"})
        write_json(folder / "plan.json", plan)
        record = {**request, "attempts": number, "rationale": response["rationale"],
                  "plan_sha256": hashlib.sha256((folder / "plan.json").read_bytes()).hexdigest()}
        write_json(folder / "decision.json", record)
        return plan, record
    raise PlanningError(f"Terra did not produce a valid plan after {max_attempts} attempts: {feedback}")
