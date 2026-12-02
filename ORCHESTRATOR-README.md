# Orchestrator

Use the same Luna-first orchestration, escalation, and test-first policies in **Codex** or **Claude Code**. No new runtime, scheduler, MCP server, experimental agent teams, or third-party API client. No budget constraints or new permission settings. The hosts run separately, not as a cross-provider model pool.

Internal release metadata is stored in `VERSION` inside the skill; the public name and invocation stay `orchestrator`. Terra applies the marginal decomposition rule in `references/scheduling.md` before deciding splits or merges of distinct deliverables; split only when expected completion cost plus weighted elapsed time improves materially, while preserving required verification. Invariants always apply; conditional policy sections must load before observable trigger events, including new risks discovered by workers. Supporting examples/techniques remain optional. See the entrypoint for exact triggers. Cost/time optimization is constrained by required acceptance, user constraints, permissions and native limits; Terra admits discretionary work only for an authorized objective or concrete user benefit justifying marginal cost/time/risk, never just to fill spare slots. Hard, soft and integration dependencies can target whole tasks or tracked versioned artifacts. Publish scoped, validated outputs early to unblock consumers without splitting cohesive tasks or declaring the producer DONE. Pin consumed versions, preserve unaffected accepted outputs on producer failure, and revalidate affected uses only. See the dependency sections in `references/protocol.md` and `references/scheduling.md`. Execution and acceptance are separate: Luna submits evidence (SUBMITTED); additional active checks use VERIFYING. Fresh Luna performs required independent verification; root Terra alone marks DONE or reopens an accepted task and accepts consequential shared contracts. Terra reviews evidence asynchronously, not by rerunning routine tests; hard task dependencies wait for DONE while scoped accepted artifacts may unblock consumers earlier.

Verification has three responsibilities: test design, actual execution/evaluation, and acceptance. Trivial/routine use the implementor for both design and verification; substantial uses independent design and an integrator/designated Luna for verification; high-risk requires both independent design and actual independent verification. An eligible independent designer may also verify, without a forced third agent. Root Terra accepts all tasks. See `references/verification.md` risk and ownership. Role provenance and independence are separate from evidence binding, allowing future scheduler checks without changing the observation schema.

Evidence is bound to the actual tested implementation, criterion revision, inputs, method and relevant conditions. Implementation-only changes can invalidate acceptance even with unchanged contracts. Terra reconciles candidate freshness before publication, DONE and final delivery; reuse unaffected evidence and rerun only necessary checks. See `references/verification.md` section 7 and `references/protocol.md`. The optional `assets/evidence.schema.json` and `references/scheduling.md` describe a future scheduler ingestion/invalidation/commit contract; V1.0.3 does not run that scheduler.

Artifact publication and dispatch are distinct: an authorized routine Luna can publish scoped evidence without a second review, but root Terra reconciles current attempt, ownership, authority, exact version, binding and consumer access into the canonical ledger before releasing hard gates. Duplicates and stale/conflicting events cannot reopen gates. Terra maintains L1 active context, L2 authoritative project state and L3 evidence/history via native plans and accessible records; load selectively and reconstruct L1 after compaction. See the publication and context sections in `references/protocol.md`; scheduler-ready event fencing and incremental projections are design-only in `references/scheduling.md`. No new database or runtime.

## V1.0.3: operational delegation

Terra compares total marginal execution cost, future root-context cost, handoff cost and elapsed time, not just reasoning difficulty. Directly handle only bounded low-overhead operations (e.g. one deterministic command or compact state check). Delegate repeated browser/GUI interactions, screenshots, noisy logs and multi-step setup as a cohesive job. New Luna Ops is a tool-capable low-effort execution tier; Luna Light remains a tool-disabled route classifier. Prefer authorized deterministic CLI/API and compact state; keep verbose observations in worker context or evidence artifacts and return a compact verified outcome. No per-click spawning. Actual tools/session access depend on the host; use the documented fallback without increasing permissions. Acceptance, ownership and evidence policies are unchanged. See the entrypoint and `references/scheduling.md`.

## Install

Extract this archive in a temporary directory. From the extracted files, copy only the desired skill and agent folders into your intended repository; review conflicts and back up any existing Orchestrator definitions before replacement. Merge folders rather than replace whole `.claude`, `.agents`, or `.codex` directories. No active config file or project-wide instruction file is included. On macOS Finder, Command-Shift-. shows hidden folders.

| Host | Skill directory | Native agents directory |
|---|---|---|
| Codex | `.agents/skills/orchestrator/` | `.codex/agents/` |
| Claude Code | `.claude/skills/orchestrator/` | `.claude/agents/` |

Both installed skill copies have identical contents. Keep them in sync if editing the shared policy. Each host discovers its own native skill; no need to install both if you use only one. Portable skill.zip contains one complete skill directory and both agent asset sets. For personal installation and detailed smoke checks see `references/codex-setup.md` or `references/claude-setup.md` in the installed skill.

## Start

Codex:

```sh
codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'
```

Prompt: `$orchestrator Implement this feature ...`

Claude Code:

```sh
claude --model sonnet --effort medium
```

Prompt: `/orchestrator Implement this feature ...`

The root session plays Terra. Do not spawn another Terra supervisor or launch Claude with `--agent terra` (that is the bounded technical consultant). For strict cost minimization append `lambda=0`. Otherwise the provisional default is $0.05 per minute when monetary estimates exist. Model availability, account authorization, resolved alias versions and effort support must be checked locally.

## Role defaults

| Role | Codex model / effort | Claude model alias / effort |
|---|---|---|
| Luna Light | gpt-6-luna / none | haiku / low |
| Luna Ops | gpt-6-luna / low | haiku / low |
| Luna | gpt-6-luna / medium | haiku / medium |
| Luna Scout | gpt-6-luna / high | haiku / high |
| Terra | gpt-6.1-terra / medium | sonnet / medium |
| Sol | gpt-6.2-sol / high | opus / high |
| Astra | gpt-6.2-astra / high | fable / high (exceptional, existing authorization only) |

These are starting configurations, not measured equivalences. Claude uses hyphens for `luna-light`, `luna-ops` and `luna-scout`; Codex uses underscores. Fable access varies; if unavailable, consider an independent authorized Opus consult, with the substitution disclosed. No automatic billing changes or premium fallback. Edit the installed native definitions to customize models. Claude's Light is prompt-restricted to classification; Read remains in its tool allowlist because some versions reject zero-tool agents. Scout has no write/shell tool, Luna has a scoped execution allowlist, and Ops has a narrow operational allowlist. GUI/MCP tools must actually be available and explicitly allowed; none are automatically installed or authorized. Existing authorization and native permissions remain in force; write ownership within the repository is policy-based.

## Verify

Use the platform-specific setup reference for live smoke tests. Static package verification checks YAML/TOML syntax, role mappings, reference paths, byte-identical shared policies and installed/asset copies, preservation of model/effort settings, evidence-schema fixture validation, and unchanged unrelated policies, and ZIP integrity. Neither an authenticated Codex nor a Claude Code session was executed in the build environment. This release has no deterministic scheduler, durable queue, cross-provider routing, automatic cost meter, or hard path locking. Actual inference savings and runtime capabilities require local measurements.
