# Orchestrator Runtime — v1.1 development preview

This additive prototype separates mechanical scheduling from agent reasoning. The existing native skill remains unchanged. Python 3.11+; no third-party dependencies.

## Quick start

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

This is not a release of the full runtime. Planning is supplied manually (eventual Terra structured output); no dynamic replanning, model routing, artifact-level early unlocks, cost optimizer, integration merge, independent verifier, crash recovery, or distributed execution yet. No automatic API calls are made by the mock backend. Codex integration is implemented but not live-tested in the development environment. Interruptions can leave RUNNING rows; inspect them using `status` and create a new run. Timeouts kill the direct child process, not a guaranteed full process tree. Do not expose the run directory to untrusted processes.

Next milestones: structured Terra planning and decision events, Git integration, replay/recovery, enforceable verification policies, then benchmark comparisons against the native skill.
