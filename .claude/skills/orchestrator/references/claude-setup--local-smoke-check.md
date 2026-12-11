## Local smoke check

Requires authenticated Claude Code and a trusted disposable repository. Use a current supported release; recent Claude 5.5 model aliases require sufficiently recent clients. Check `claude --version`, `/doctor`, `/model`, `/effort` and `/agents`; use `/skills` to verify the skill if available. Restart if changed definitions are not detected. Check only the necessary capabilities, do not spawn each role as a startup probe.

1. `/orchestrator Use one luna-scout to locate the test command with its source path. No writes.` Observe the actual subagent type/model and returned evidence in native activity; compare `git status` before/after.
2. In a disposable fixture request two independent code changes and integration verification. Observe specification-derived tests, genuine red/green where applicable, disjoint scopes and real test output. Verify fresh test context for substantial work. Check follow-up/resume only when useful.
3. For an ambiguous task, check that Luna Light is a bounded classifier, no tool calls and no unnecessary premium escalation. For a genuine hard case, test Sol routing and nested requests/relay, and only test Astra when authorized. If a role cannot run, report substitution; do not fabricate an invocation.
4. Check one Luna Ops outcome with explicit OBSERVE/OPERATE/RECOVER modes and actual final-state evidence. In a disposable fixture induce a recoverable tool/session error; inspect native calls for correction, safe recovery, checkpoint/resume and no Terra takeover. Test OBSERVE-only and uncertain external effects. Confirm actual browser/runtime tools are exposed and locally authorized; otherwise use the documented fallback. No permission expansion. Also run a scoped A utility and B mechanical edit, try a protected/semantic edit (must route to Luna), and reassign a related idle Ops worker with a fresh contract if supported. See [operations.md](operations.md), [ops-profiles.md](ops-profiles.md) and regression scenarios in [benchmark.md](benchmark.md).
5. Use `/context` for context breakdown and native usage information if exposed. Record actual resolved model and effort, wall-clock and acceptance results; no inferred quota-to-dollar conversion. Compare identical tasks with the native baseline. See [benchmark.md](benchmark.md).

This release is model-guided scheduling and verification. Native skills do not provide an automatic task DAG, cost meter, durable queue, hard lease fencing or cross-provider scheduler. Codex and Claude Code are alternative backends in this release; selecting a host does not let it spawn models from the other provider. Switching hosts is a user-directed handoff using the task/evidence record, not a new orchestrator hierarchy. Actual model access, tools and runtime behavior require local validation.

Official references (checked 2026-11-30):
- https://code.claude.com/docs/en/skills
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/model-config
- https://code.claude.com/docs/en/settings


