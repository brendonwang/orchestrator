# Compact task, decision and evidence protocol

Sections: [Task record](#task-record) | [Tracked artifacts and dependency targets](#tracked-artifacts-and-dependency-targets) | [Assignment to Luna](#assignment-to-luna) | [Worker result (usually 60-150 tokens, expand for material risk)](#worker-result-usually-60-150-tokens-expand-for-material-risk) | [Shared records and messages](#shared-records-and-messages) | [Checkpoint](#checkpoint) | [Native capability and role defaults (only if needed)](#native-capability-and-role-defaults-only-if-needed).

Use concise text and native plans; do not force serialization, a dashboard, or a database. Give each agent only relevant context. Store verbose output in accessible artifacts; return exact pointers. If an agent cannot access a file, pass only the required excerpt. No credentials or real sensitive data in handoffs or logs.

## Task record

```
T07 | goal/deliverable | required/optional | XS/S/M/L/XL | owner/session
hard deps: ...; soft deps: ...; integration deps: ...
produces: ...; consumed: ... (tracked artifact IDs/versions, omit if none)
read: ...; write: ...; contract/version: ...
acceptance: observable checks; verification risk/mode: ...
state: WAITING/READY/RUNNING/BLOCKED/FAILED/DONE/CANCELLED
attempt: ...; evidence/artifact: ...; next: ...
```

Use CHECKPOINTING/SUSPENDED only when a real safe stop/resume is supported. DONE means required evidence supports acceptance, not merely that a turn ended. FAILED is an attempt/task outcome requiring a recovery decision; BLOCKED identifies a specific prerequisite. An independent or integration test can be a separate required task. Permit downstream provisional work using a declared assumption; require revalidation at integration. Mark affected tasks stale and re-open acceptance when a contract or evidence changes. Parent closes only when mandatory children and its own acceptance pass. Keep only material status updates, not every shell command.

## Tracked artifacts and dependency targets

Keep execution units separate from prerequisite units. Register only outputs that materially unlock other work, establish shared contracts, or justify independent verification/recovery boundaries. Treat verified decisions, proofs, migration milestones and other non-file conditions as logical artifacts; no separate milestone subsystem. Ordinary files and local intermediate results need no record. A task may produce several independently accepted artifacts while remaining RUNNING.

Use the existing three dependency fields with typed targets:

```
hard deps: T03, artifact:db.schema
soft deps: artifact:auth.contract (assume v2 response fields)
integration deps: artifact:db.runtime, T09
produces: db.schema, db.runtime
consumed: db.schema@1
```

A bare task ID (or `task:T03`) targets that task's DONE condition; `artifact:<id>` targets an accepted version of a declared artifact. An explicit `artifact:<id>@<version>` requires that exact version. Declare a producer or an already verified external source for each target, even if its output is not yet available. For a logical target without an exact version requirement, resolve a usable accepted version on consumption and record the exact version; never silently switch an existing consumer to a newer version. Each hard gate must be satisfied before starting/resuming affected work; soft gates permit provisional work only with recorded assumptions and an explicit reconciliation check before acceptance; integration gates must be satisfied before DONE, along with actual integration evidence. Soft does not mean already satisfied. A hard artifact gate does not depend on the producer reaching DONE.

### Artifact record and acceptance

```
artifact: db.schema@1 | producer: T01/attempt-1 | owner: luna-1
state: EXPECTED/PROVISIONAL/ACCEPTED/SUPERSEDED/INVALIDATED
acceptance/use: schema parses, required tables/constraints, agreed API contract
requires: ... (only prerequisites to publishing this output)
location: immutable revision/path or accessible verified logical record
evidence: command/result or evidence pointer; verifier/approval if required
```

- EXPECTED = declared output, not available; PROVISIONAL = draft or available but not yet verified for declared use; ACCEPTED = evidence, required authorization/verification, and consumer-accessible version meet the artifact's scoped criteria. Partial task acceptance is not full task acceptance. Do not infer CRUD, persistence, or concurrency correctness from an accepted schema.
- The producing Luna may validate and publish a routine artifact within assigned authority without waiting for Terra's review. For consequential shared contracts or high-risk outputs, obtain the existing applicable independent verification and/or Terra approval before marking ACCEPTED; apply `verification.md` risk rules, and Terra's authority over shared contracts and breaking changes. Do not substitute a supervisor's opinion for required independent/runtime evidence. If permission, evidence or access is missing, keep PROVISIONAL. Terra owns the central record; workers publish evidence/deltas through native messaging or return and Terra reconciles them. Do not require Terra to re-execute routine validation.
- Before publication, verify required prerequisites, versioned content, scoped acceptance evidence, and accessibility to authorized consumers (including across worktrees). Preserve the accepted revision/snapshot or an immutable reference; never overwrite accepted content under the same version. Report `artifact.accepted db.schema@1 | T01/attempt-1 | location | evidence | intended use` at a useful boundary; notify only affected consumers. When native messaging cannot deliver mid-turn, yield a compact checkpoint/result and resume the same task/session when possible; do not mark DONE or invent an event bus. Avoid extra turns if unlocking work has no material benefit.
- Record each material consumption/derived output against the exact input versions, including verification evidence and unresolved assumptions; omit this bookkeeping for untracked local files. Treat old/stale attempts' messages as untrusted until reconciled against current scope, ownership, evidence and version. Include relevant consumed/published versions in result and checkpoint records.

### Version changes and targeted invalidation

Publish changed content as a new version with its own acceptance evidence. SUPERSEDED denotes a replaced version, not necessarily an erroneous one. Existing pinned consumers may continue on a superseded immutable version only if the owner confirms it remains accessible, valid and compatible with the required contract and eventual integration target; otherwise revalidate or migrate. New consumers resolve an accepted current version unless explicitly authorized to use a still-valid older version. Never interpret supersession as automatic compatibility or automatic failure. INVALIDATED means the version's acceptance no longer holds; it satisfies no gate. Revalidation after invalidation requires new evidence and an explicitly accepted new version; keep the old history. No silent retargeting or use of invalidated results.

On producer failure, preserve unaffected accepted outputs. Trace invalidation through actual consumed versions and derived artifacts/acceptance evidence, not the entire producer task's descendants. For each affected consumer, determine whether the changed property was required; notify owners, block/checkpoint unsafe affected work, reopen affected DONE acceptance and invalidate affected derived outputs/evidence. A compatible update may require only targeted revalidation, not rerunning an entire task. Rebind a consumer only after recording compatibility or migration and required checks. Unaffected work continues. Terra resolves shared changes under the ordinary ownership/escalation rules. Use the same native plan/ledger and event boundaries; no additional daemon or mandatory database.

## Assignment to Luna

```
ID / objective / mode (implement, test design, independent verify, integrate, research)
Inputs and relevant contract/artifact versions; dependencies/assumptions
Declared tracked outputs, publication gate/authority and evidence (if any)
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
Tracked artifact publications and consumed versions (if any; deltas only)
Next action / new task proposal (if needed)
```

If failure, include exact failure signature, independent attempts and why they failed, minimal reproduction, and the remaining question. Avoid pasting full logs; preserve originals in permitted artifacts. Scouts return findings with paths/symbols/sources and proposed tasks, not speculative conclusions. Independent reviewers report actual findings, severity and evidence, not style-only critique.

## Shared records and messages

- Terra owns the project goal, cross-task contract index, decision index, and task ledger. Each worker owns its assigned evidence/checkpoint files and local decisions; Sol owns its consultation conclusions. Avoid concurrent editing of one central file. Report proposed central-record changes to its owner. Do not assume automatic file-based events or schema validation.
- Use decision IDs with owner, version, status (ASSUMED/PROPOSED/ACCEPTED/SUPERSEDED), evidence, rationale, affected tasks. Verified facts require an artifact or observed source. Keep original evidence instead of repeatedly summarizing summaries.
- Notify only dependents of accepted/changed/invalidated artifacts, changed contracts, invalidated assumptions, blockers, and resolutions. Example: `contract.updated auth:v2->v3 BREAKING | affected T07,T09 | path | required recheck`. Preserve existing accepted contracts when practical; Terra must approve necessary breaking changes, notify dependents, and reopen affected acceptance. No user requirement changes without approval.
- Read the authoritative record before asking another model. Direct message a known owner if supported. Otherwise route through Terra. For a question with unknown owner, use task/contract ownership to identify relevant workers; do not wake the whole pool. Process routine deltas at natural boundaries; urgent invalidation merits immediate supported notification. Owner decides; contradictory evidence triggers escalation, not a multi-agent debate.

## Checkpoint

```
Task/attempt, active session/worktree, artifact/diff location
Completed and remaining steps; exact tests/results; open errors
Contract and consumed/published artifact versions, assumptions; safe resume command/next action
Write ownership; any active side effects/processes
```

Before resuming, verify hard gates and pinned artifact/contract versions still hold; reconcile changes under the targeted invalidation policy. Ignore stale completion from superseded attempts until reconciled. Do not transfer write ownership until the previous writer is confirmed stopped or safely isolated.

## Native capability and role defaults (only if needed)

Root uses the active model as logical Terra; launch with the appropriate supervisor model when available. The skill cannot switch models or register agents. Defaults are provisional, not measured optima. Codex: Luna Light `gpt-6-luna` none; Luna medium; scout high; Terra `gpt-6.1-terra` medium; Sol `gpt-6.2-sol` high; Astra `gpt-6.2-astra` high. Claude Code: Luna Light `haiku` low; Luna `haiku` medium; scout `haiku` high; Terra `sonnet` medium; Sol `opus` high; Astra `fable` high (only if available and authorized; otherwise an independent `opus` high/max consult if useful). Claude Code uses hyphens in `luna-light` and `luna-scout`; other names match. See the host setup reference for actual model/effort/permission limits. Do not infer that equal effort names or these role mappings mean equivalent capability or cost. Use installed roles or supported explicit overrides. Inspect actual tools for spawn, follow-up, wait, status, interrupt and close; never invent arguments. On rejection, choose cheapest adequate supported model/effort (Light low if none unsupported), report substitutions, avoid repeated probes or silent premium upgrades. Without native follow-up/compaction/interruption, use safe serial execution or a fresh handoff. Path-level read/write scopes are behavioral, not sandbox ACLs; Claude Code read-only roles also restrict available tools, subject to native enforcement. Do not launch nested writers without nonoverlapping scopes and accounted capacity; relay via Terra when coordination is uncertain. No cross-provider execution, automatic account switching, or subscription-to-dollar conversion. No uncontrolled nested delegation; Sol's evidence/advice requests are bounded. Do not impose delegation percentage targets.

Use precise evidence instead of redoing routine Luna work at Terra or requesting premium review of ordinary changes. Routine accepted artifact evidence may unblock dependents before an asynchronous supervisor review; unverified outputs stay provisional, and consequential/high-risk publication requires its applicable approval/verification. Record measured usage/time only when exposed; do not invent prices, quota conversions or telemetry. No global/per-model budget, reserve or exhaustion machinery. User constraints and actual approvals still apply.
