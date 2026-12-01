# Compact task, decision and evidence protocol

Use concise text and native plans; do not force serialization, a dashboard, or a database. Give each agent only relevant context. Store verbose output in accessible artifacts; return exact pointers. If an agent cannot access a file, pass only the required excerpt. No credentials or real sensitive data in handoffs or logs.

## Task record

```
T07 | goal/deliverable | required/optional | XS/S/M/L/XL | owner/session
hard deps: ...; soft deps: ...; integration deps: ...
read: ...; write: ...; contract/version: ...
acceptance: observable checks; verification risk/mode: ...
state: WAITING/READY/RUNNING/BLOCKED/FAILED/DONE/CANCELLED
attempt: ...; evidence/artifact: ...; next: ...
```

Use CHECKPOINTING/SUSPENDED only when a real safe stop/resume is supported. DONE means required evidence supports acceptance, not merely that a turn ended. FAILED is an attempt/task outcome requiring a recovery decision; BLOCKED identifies a specific prerequisite. An independent or integration test can be a separate required task. Permit downstream provisional work using a declared assumption; require revalidation at integration. Mark affected tasks stale and re-open acceptance when a contract or evidence changes. Parent closes only when mandatory children and its own acceptance pass. Keep only material status updates, not every shell command.

## Assignment to Luna

```
ID / objective / mode (implement, test design, independent verify, integrate, research)
Inputs and relevant contract versions; dependencies/assumptions
Owned write paths; other paths read-only; permission boundaries
Acceptance evidence; test-first/independence requirements
Specific escalation triggers; mandatory policy section paths/excerpts, including anticipated triggers
```

Recheck triggers when scope, evidence, dependencies or risk changes; supply newly required sections before the affected action. A worker unable to access a required section requests an exact excerpt or blocks that action. Do not give workers unrestricted access to unrelated files by instruction. In this release this is a behavioral boundary, not OS-level isolation. For independent test design, provide requirements and public interface first, not the implementor's design, test conclusions, or hidden reasoning. Confirm no inherited full history if tools expose that control; if unavailable disclose independence limits.

## Worker result (usually 60-150 tokens, expand for material risk)

```
T07 | PASS / FAIL / PARTIAL / BLOCKED / NOT_RUN
Deliverable / exact artifact location
Acceptance: criterion -> command/observation -> result; evidence pointer
Contract/decision changes, unverified behavior or blocker (if any)
Next action / new task proposal (if needed)
```

If failure, include exact failure signature, independent attempts and why they failed, minimal reproduction, and the remaining question. Avoid pasting full logs; preserve originals in permitted artifacts. Scouts return findings with paths/symbols/sources and proposed tasks, not speculative conclusions. Independent reviewers report actual findings, severity and evidence, not style-only critique.

## Shared records and messages

- Terra owns the project goal, cross-task contract index, decision index, and task ledger. Each worker owns its assigned evidence/checkpoint files and local decisions; Sol owns its consultation conclusions. Avoid concurrent editing of one central file. Report proposed central-record changes to its owner. Do not assume automatic file-based events or schema validation.
- Use decision IDs with owner, version, status (ASSUMED/PROPOSED/ACCEPTED/SUPERSEDED), evidence, rationale, affected tasks. Verified facts require an artifact or observed source. Keep original evidence instead of repeatedly summarizing summaries.
- Notify only dependents of changed contracts, invalidated assumptions, blockers, and resolutions. Example: `contract.updated auth:v2->v3 BREAKING | affected T07,T09 | path | required recheck`. Preserve existing accepted contracts when practical; Terra must approve necessary breaking changes, notify dependents, and reopen affected acceptance. No user requirement changes without approval.
- Read the authoritative record before asking another model. Direct message a known owner if supported. Otherwise route through Terra. For a question with unknown owner, use task/contract ownership to identify relevant workers; do not wake the whole pool. Process routine deltas at natural boundaries; urgent invalidation merits immediate supported notification. Owner decides; contradictory evidence triggers escalation, not a multi-agent debate.

## Checkpoint

```
Task/attempt, active session/worktree, artifact/diff location
Completed and remaining steps; exact tests/results; open errors
Contract versions and assumptions; safe resume command/next action
Write ownership; any active side effects/processes
```

Before resuming, verify artifacts and contract versions still match. Ignore stale completion from superseded attempts until reconciled. Do not transfer write ownership until the previous writer is confirmed stopped or safely isolated.

## Native capability and role defaults (only if needed)

Root uses the active model as logical Terra; launch with the appropriate supervisor model when available. The skill cannot switch models or register agents. Defaults are provisional, not measured optima. Codex: Luna Light `gpt-6-luna` none; Luna medium; scout high; Terra `gpt-6.1-terra` medium; Sol `gpt-6.2-sol` high; Astra `gpt-6.2-astra` high. Claude Code: Luna Light `haiku` low; Luna `haiku` medium; scout `haiku` high; Terra `sonnet` medium; Sol `opus` high; Astra `fable` high (only if available and authorized; otherwise an independent `opus` high/max consult if useful). Claude Code uses hyphens in `luna-light` and `luna-scout`; other names match. See the host setup reference for actual model/effort/permission limits. Do not infer that equal effort names or these role mappings mean equivalent capability or cost. Use installed roles or supported explicit overrides. Inspect actual tools for spawn, follow-up, wait, status, interrupt and close; never invent arguments. On rejection, choose cheapest adequate supported model/effort (Light low if none unsupported), report substitutions, avoid repeated probes or silent premium upgrades. Without native follow-up/compaction/interruption, use safe serial execution or a fresh handoff. Path-level read/write scopes are behavioral, not sandbox ACLs; Claude Code read-only roles also restrict available tools, subject to native enforcement. Do not launch nested writers without nonoverlapping scopes and accounted capacity; relay via Terra when coordination is uncertain. No cross-provider execution, automatic account switching, or subscription-to-dollar conversion. No uncontrolled nested delegation; Sol's evidence/advice requests are bounded. Do not impose delegation percentage targets.

Use precise evidence instead of redoing routine Luna work at Terra or requesting premium review of ordinary changes. Valid evidence may unblock dependents before an asynchronous supervisor review; unverified results stay provisional. Record measured usage/time only when exposed; do not invent prices, quota conversions or telemetry. No global/per-model budget, reserve or exhaustion machinery. User constraints and actual approvals still apply.
