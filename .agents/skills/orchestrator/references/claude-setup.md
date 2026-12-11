# Claude Code installation and smoke check

This release uses native Claude Code skills and subagents. The root is Terra's logical role, not a second subagent. No Agent SDK, MCP service, custom runtime, experimental agent teams, usage-credit activation or permission bypass is required. Installing a skill alone does not register its custom agents or switch the root model.

## Install

- Repository-local: copy the full `orchestrator/` directory into `.claude/skills/orchestrator/`, and its `assets/claude/agents/*.md` into `.claude/agents/`.
- Personal: copy the skill into `~/.claude/skills/orchestrator/`, and the seven definitions into `~/.claude/agents/`. Avoid same-name personal/project duplicates; personal definitions can take precedence.
- The dual-host overlay has both repository-local layouts. Extract in a temporary directory; review and copy only the host folders needed, merging directories without overwriting unrelated files. Back up conflicting Orchestrator files. Do not install a second copy at another scope. No live `settings.json`, `CLAUDE.md` or provider configuration is supplied.

## Launch and role map

From the trusted repository, start `claude --model sonnet --effort medium` (or use the model picker and effort command). Do not launch `claude --agent terra`: the installed Terra subagent is a bounded technical consultant, not the root coordinator. Invoke `/orchestrator Implement <feature>.` For strict cost minimization add `lambda=0`.

| Role | Claude agent name | Model alias | Effort | Function |
|---|---|---|---|---|
| Luna Light | luna-light | haiku | low | Classification only |
| Luna Ops | luna-ops | haiku | low | Operational execution, automation, maintenance, QA, recovery |
| Luna | luna | haiku | medium | Bounded execution and tests |
| Luna Scout | luna-scout | haiku | high | Read-only evidence |
| Terra | terra (consult only) | sonnet | medium | Root/technical supervision |
| Sol | sol | opus | high | Hard reasoning |
| Astra | astra | fable | high | Exceptional reasoning only |

Use aliases for provider portability, not an assertion of equivalent GPT capability. They may resolve differently by provider, parent model, client version or account. Haiku 5.5 can use adaptive thinking; low is not zero. The default Haiku-first strategy is provisional; if routine attempts fail, evaluate Sonnet as a worker override before paying for repeated Haiku attempts. Do not silently upgrade every Luna task. Astra's Fable alias is only for exceptional consultations when available under existing authorization; it may require additional usage credits or be restricted. Do not dispatch Fable unless existing usage authorization is confirmed, even in noninteractive runs where usage credits may be billed without a consent prompt. Do not enable paid credits, alter billing settings, bypass allowlists, or retry prohibited requests. If unavailable, use an independent authorized Opus high/max consult only if materially useful; label the substitution, or report the limit. Choose supported effort levels. Check for environment overrides, including `CLAUDE_CODE_EFFORT_LEVEL` and `CLAUDE_CODE_SUBAGENT_MODEL` with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, before interpreting routing evidence. Pin full IDs in installed agent frontmatter for reproducible benchmarks if supported.

## Native lifecycle and permissions

- Use Claude's `Agent` tool (older clients may call it `Task`) with the installed role type. Use actual exposed parameters, not Codex-specific calls. Start independent agents asynchronously when supported and use native completion notices or a supported blocking join. If only a foreground Agent invocation can deliver a result, use it when safe and no useful concurrent route remains. Do not poll on a timer, simulate Codex mailbox tools, or claim background completion without a supported delivery path. For unavailable/incompatible waiting or deadlines, see [root-waiting.md](root-waiting.md). `/agents` lists definitions; `/tasks` or the activity view shows running agents. Resume a relevant completed custom agent by native follow-up/agent ID when supported. A new invocation normally starts fresh. Never treat an Agent return or partial max-turn result as verified completion.
- Do not fork full root history for independent verification. Reuse native context compaction; keep the task record, relevant contracts and evidence pointers external to compacted history. Do not preload the whole skill into subagents (`skills:` is deliberately omitted). Pass compact assignments and exact reference paths/excerpts. Native project instructions and client context may still load.
- Sol can request bounded Luna/scout or Astra help through Agent if nested spawning is supported and Terra has authorized scopes/capacity. Otherwise return the exact request to Terra, which relays it. Do not raise native nesting/concurrency limits merely to satisfy a plan. Luna, Ops, Light, Scout, Terra consult and Astra omit Agent from their tool allowlists. Direct peer messaging is optional; use targeted native messaging if actually available, else Terra relays. No agent teams required.
- Scout has read/search tools only (no shell, edits, Agent or arbitrary MCP tools). For commands/tests request a bounded Luna assignment. Light exposes only Read because some Claude clients refuse zero-tool agents; its prompt prohibits using even Read. Classification is at most two turns, not a budget cap. Terra/Astra consults are read-only; Sol can request bounded evidence. Luna's allowlist includes file, shell, search and optional web/messaging/LSP tools; no Agent or MCP by default. Ops exposes a narrow shell/read/search allowlist; existing Bash can implement authorized class A/B changes subject to native approval and assigned scope (no automatic Edit/Write or other tool expansion); browser/computer or other external tools must be actually exposed to the worker and explicitly allowlisted locally under existing authorization. For a task requiring another authorized tool, add only that tool to the local installed executor role, choose an already capable Luna, or let Terra handle the smallest necessary action. No automatic MCP or browser permission grants. Never weaken permission settings to enable delegation. Allowlisting is not path-level access control; shell can edit files. Enforce assigned write ownership through instructions and use native worktree isolation only if supported, explicitly authorized and based on the correct repository snapshot (worktrees may not contain current uncommitted changes). Reconcile changes and rerun integration checks. Do not assume automatic merges or locks.
- Use cooperative checkpoints before stopping a worker. If safe stop/steering is absent, wait or dispatch disjoint work; never transfer write ownership while the previous writer may still act. Confirm actual stopped state. A halted subagent is not necessarily a halted shell process; reconcile side effects. Do not mistake background work for durable cross-session queue execution.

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


## V1.0.7 control-plane smoke

Confirm final-result delivery, one authoritative receipt per phase, timely early material events, native wait, and supported dispatch batching. Measure actual root model calls; no host-level deduplication or parallel batch capability is assumed. Inspect same-identity conflicts and safe stop separately. See `benchmark.md` v1.0.7 scenarios.
