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
Specific escalation triggers; reference path if relevant
```

Do not give workers unrestricted access to unrelated files by instruction. In V1.0 this is a behavioral boundary, not OS-level isolation. For independent test design, provide requirements and public interface first, not the implementor's design, test conclusions, or hidden reasoning. Confirm no inherited full history if tools expose that control; if unavailable disclose independence limits.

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
