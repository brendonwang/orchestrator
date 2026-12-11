# Orchestrator Runtime — v1.1 development preview

This additive prototype separates mechanical scheduling from agent reasoning. The existing native skill remains unchanged. Python 3.11+; no third-party dependencies.

## Quick start: natural-language objectives with Terra

From this directory, with an installed and authenticated Codex CLI:

```sh
python orchestrator.py plan "Write a self-contained Python script that sorts a CSV" --plan-dir ./csv-plan
python orchestrator.py start "Write a self-contained Python script that sorts a CSV" --run-dir ./csv-run --workers 2
python orchestrator.py status ./csv-run
```

`plan` invokes Terra only and saves the validated task plan for inspection. `start` invokes Terra and then runs the scheduler automatically. Both default to the real Codex backend; pass `--backend mock` explicitly for a deterministic single-task fixture without AI calls. Choose different authorized models with `--terra-model MODEL` and (for `start`) `--model MODEL`. The planner defaults to at most 12 tasks, 2 planning attempts, and a 180-second timeout per call; override these using `--max-tasks`, `--planning-attempts`, and `--planning-timeout`. All output directories must be new.

Terra runs Codex in read-only mode with `--output-schema` and `--output-last-message`, so planning does not require an implementation agent. The structured decision is checked for exact fields, safe paths, bounded retries, unique IDs, existing dependencies, and cycles. Invalid output can be repaired within the planning attempt limit; a declared unsupported objective or backend failure stops immediately. No workers are dispatched until the complete plan passes validation. The model is instructed to avoid unnecessary decomposition and reject objectives that exceed the current single-file-per-task artifact model, but this is not a guarantee of semantic adequacy.

The planning directory (`--plan-dir` for preview; `<run-dir>/planning` for start) stores:

- `request.json`: original objective and planner configuration.
- `attempt-N/`: prompt, raw response, CLI trace, stderr, and validation outcome (as available).
- `plan.json`: validated scheduler-compatible plan, present only after successful planning.
- `decision.json`: rationale, attempt count, planner identity/configuration, and SHA-256 of the plan.

An automatic run also records a `run.planned` event in its SQLite journal. Failed planning leaves the logs but no scheduler database; inspect the planning directory rather than `status` in that case. Planning logs may contain sensitive user objectives; keep run directories private. Model overrides are optional and default to the host's configured model, not an assumed Terra-specific model entitlement.

To inspect a plan before executing it, pass the saved plan to the original manual command:

```sh
python orchestrator.py run csv-plan/plan.json --run-dir ./reviewed-run --backend codex --workers 2
```

## Manual-plan and scheduler demo

From this directory:

```sh
python orchestrator.py run example.json --run-dir ./demo-run --workers 2
python orchestrator.py status ./demo-run
python -m unittest discover -s tests -v
```

The default mock backend creates deterministic fixtures, not AI-generated work. For a real execution with an authenticated Codex CLI on PATH:

```sh
python orchestrator.py run example.json --run-dir ./codex-run --backend codex --workers 2
```

The example is a scheduling demonstration, not a complete application specification. Supply your own JSON task plan for actual work. A plan contains unique task IDs, objectives, one relative artifact path per task, optional `depends_on`, optional `contains` (UTF-8 substring check), and optional `max_attempts` (default 2). Each dependency must exist and the graph must be acyclic. `--model` optionally overrides the CLI's configured model. A run directory must not exist before launch.

## Runtime contract

- SQLite WAL persists task state and an append-only event journal. Each state change and its event are committed together. Attempt IDs reject stale completions. One scheduler owns a newly created run directory.
- The scheduler executes ready tasks asynchronously, bounded by `--workers`; it reacts to completed futures instead of repeatedly invoking a root model. Failed dependencies block their downstream consumers.
- Each attempt has its own workspace. Workers receive copies of accepted dependency artifacts under `inputs/<task-id>/`, with digest verification before copying. These are logical read-only inputs, not OS-enforced read-only mounts.
- The verifier checks the requested artifact exists, rejects symlinks, checks an optional substring, hashes the exact accepted bytes and publishes a separate copy. This is structural evidence only, not semantic correctness.
- Codex runs via `codex exec --json --skip-git-repo-check --sandbox workspace-write`; traces and stderr are stored per attempt. Worker outputs are not merged into an existing repository. Separate directories are not a security boundary. Only run trusted tasks and use the host's supported sandbox and permissions.
- The CLI returns 0 only when all tasks are DONE, 1 for failed/blocked/incomplete runs and 2 for input or environment errors.

## Deliberate limitations

This is not a release of the full runtime. Terra can generate the initial graph from an objective, but there is no dynamic replanning, model routing, artifact-level early unlocks, cost optimizer, integration merge, independent verifier, crash recovery, or distributed execution yet. No automatic API calls are made by the mock backend. Codex integration is implemented but not live-tested in the development environment. Interruptions can leave RUNNING rows; inspect them using `status` and create a new run. Timeouts kill the direct child process, not a guaranteed full process tree. Do not expose the run directory to untrusted processes.

Next milestones: live Codex smoke tests, dynamic Terra decisions on semantic events, Git integration, replay/recovery, enforceable verification policies, then benchmark comparisons against the native skill. The planner and scheduler have automated tests including a subprocess fixture for Codex argument and response handling; that fixture is not a live model test.
