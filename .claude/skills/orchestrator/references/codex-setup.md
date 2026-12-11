# Codex installation and smoke check

This release is instruction-driven. It uses native Codex subagents, not an App Server scheduler, custom runtime, MCP service, background daemon, or additional dependency. The skill is complete by itself as instructions; custom roles must be copied into the native agent directory to activate their model settings. Do not assume that loading SKILL.md registers TOML agents or switches the root model.

## Install

**Repository-local:** Copy the complete `orchestrator/` skill directory to `.agents/skills/orchestrator/`. Copy the seven TOML files in its `assets/codex/agents/` into `.codex/agents/`. Start Codex in the trusted repository. Preserve any existing skill, agent or config by backing it up and reviewing conflicts first.

**Personal:** Copy the complete `orchestrator/` skill to `~/.agents/skills/orchestrator/`; copy the seven TOML files to `~/.codex/agents/`. Use the repository-local approach if you want project-only defaults. These are the documented default locations; if your installation uses another configuration root, follow its native settings. Avoid duplicate skill names at both scopes.

The dual-host overlay archive includes the Codex repository-local paths; unpack into a temporary directory and copy the `.agents/skills/orchestrator/` and `.codex/agents/` folders after inspecting conflicts. It does not contain a live `.codex/config.toml`. `assets/codex/config.example.toml` is optional; merge its fields only if desired. No permission or provider settings are changed.

## Launch and use

```
codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'
```

Or select Terra and medium effort using the model picker (`/model` in CLI). Do not permanently change your default model unless you want to. Then prompt:

```
$orchestrator Implement <feature>. Use Luna-first delegation and verify the actual acceptance requirements. Report limitations and model substitutions.
```

For strict cost minimization add `lambda=0`; for a different time preference, supply a dollar/minute lambda when actual monetary estimates are available. The default is provisional $0.05/min. No budget constraints are added by the skill.

**Native waiting:** When available, call `collaboration.wait_agent` directly, not `clock.sleep` or a `list_agents` loop, after dispatching actionable work. The Depot pilot's native tool schema exposed optional `timeout_ms` (600000–3600000, default 1500000); it wakes on mailbox or final-status updates and new user input, and returns a notification summary, not message content. Verify the actual live schema rather than assuming those names/ranges in every build. With no earlier deadline, a supported 600000 ms wait is a reasonable checkpoint; it returns early on activity. If a real deadline is shorter than the native minimum, use the bounded fallback in [root-waiting.md](root-waiting.md).

## Local smoke check (requires an authenticated Codex installation)

1. Run `codex --version`. Use `/model` or, on versions that support it, `codex debug models` to check availability of the four configured model IDs and efforts. API catalog inclusion does not guarantee account/client access. If `none` is unsupported for Luna Light, edit that one TOML to `low`; verify substitutions explicitly. If Terra is unavailable, select an authorized root model and note that it is playing the logical role.
2. Restart Codex if skill/agent changes are not detected. Confirm `$orchestrator` appears in the skill selector; ask the primary to identify available custom agent roles and native tools, without spawning a probe for each role. If custom roles are absent, check directory locations and repository trust settings; do not turn off safety controls.
3. Run a tiny read-only smoke assignment, e.g. `$orchestrator Use one luna_scout to identify this repository's test command, citing its file. Return without modifying files.` Inspect `/subagents` or native activity for the actual role and result; a model's claimed invocation alone is not enough.
4. Check one Luna Ops outcome using `luna_ops` with explicit OBSERVE/OPERATE/RECOVER modes and actual tool/session scope. In a disposable fixture induce one recoverable invalid argument or session error; inspect native calls for schema correction, safe reattachment, compact evidence, and no Terra takeover. Confirm browser/runtime tools are actually exposed to the worker; use a capable authorized worker or minimal root fallback otherwise. Test an OBSERVE-only assignment, uncertain side effect and checkpoint/resume before using sensitive workflows. No permission expansion. Also run a scoped A utility and B mechanical edit, try a protected/semantic edit (must route to Luna), and reassign a related idle Ops worker with a fresh contract if supported. See [operations.md](operations.md), [ops-profiles.md](ops-profiles.md) and regression scenarios in [benchmark.md](benchmark.md).
5. Run a small disposable fixture with two independent tasks plus one integration check. Confirm separate write scopes, actual test-first behavior, fresh independent context when requested, successful follow-up/reuse, and final test outcomes. Inspect actual native calls, not just the root's summary.
6. In a disposable fixture, run two asynchronous native workers, one with a delayed result. Verify actual root trace uses mailbox wait while blocked, wakes on a material result, handles the receipt rather than polling and reconciles final evidence. Exercise timeout and shorter-deadline fallback if supported; record NOT_RUN for unavailable capabilities. Test Sol-to-Luna/Astra routing only when needed or via a bounded evaluation. If nested calls or direct peer messaging are unavailable, the root relays the request. Do not increase permissions just to make routing work.

## Limits

The root manually enforces the scheduling policy with native spawn/follow-up/wait/close/steer tools exposed by the client. Native agents inherit parent sandbox/approval permissions. File scopes and read-only scout behavior are instructions, not separate sandbox ACLs. No automatic dependency scheduler, lease fencing, event bus, auto-dispatch, exact dollar metering, task dashboard or cross-session durable store is installed. Model availability and actual runtime behavior require local verification. See [benchmark.md](benchmark.md) for evaluation guidance.

## Official reference links (checked 2026-11-30)

- https://developers.openai.com/codex/subagents (agent definitions, lifecycle, permissions)
- https://developers.openai.com/codex/skills (skill discovery and locations)
- https://developers.openai.com/codex/config-reference (configuration fields)
- https://developers.openai.com/codex/cli/reference (CLI model and config options)
- https://developers.openai.com/api/docs/models (model identifiers and advertised efforts)

## Compact loading

The root entrypoint contains the minimum operating policy. Do not eagerly read all references, reopen the skill in assigned agents, or copy root instructions into each assignment. Role TOMLs are self-contained for routine work without triggered policies. The entrypoint lists mandatory observable triggers: load the matching sections before the action, even when work was labeled routine. Supply the applicable sections to workers; request missing excerpts and recheck triggers on material changes. Specialized techniques/examples are optional when useful. Actual Codex token overhead, inherited context and caching depend on the client; this package changes instruction text, not native context injection.


## V1.0.7 control-plane smoke

Confirm final-result delivery, one authoritative receipt per phase, timely early material events, native wait, and supported dispatch batching. Measure actual root model calls; no host-level deduplication or parallel batch capability is assumed. Inspect same-identity conflicts and safe stop separately. See `benchmark.md` v1.0.7 scenarios.
