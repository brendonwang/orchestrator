## Operational assignments and events

Use the ordinary task record and lifecycle; use `operations.md` for scope, authority, change classes, recovery and monitoring, and `ops-profiles.md` for the selected profile sections. These are logical message types in existing native messages/records, not new task states, mandatory serialization, event bus, ACKs or a second ledger. Give short assignments inline; omit inapplicable fields, never omit material authority or identity. Use the one-authoritative-receipt rule above for Ops as well; do not send duplicate SUBMIT and final content.

```text
O14 / attempt 1 / owner ops-1 | goal: verified notebook execution
pins: source@abc123; exact authorized notebook/session/runtime; active effects: none
profiles: GENERAL, EXPERIMENT, QA; modes: OBSERVE, OPERATE, RECOVER
classes: none unless explicitly granted; read/write scope: assigned runtime/output only
allow: inspect, connect assigned runtime, execute pinned cells, safely reattach, monitor
protect: notebook source, verifier, permissions/billing, other sessions; no reset
accept: exact source check + required cells + accessible expected artifact; risk/roles per task
monitor: completion/failure; native wait or economical status; stop on protected boundary
policy: operations.md; assigned ops-profiles.md sections; relevant verification/protocol sections; evidence: scoped pointer
```

For support scripting/maintenance include explicit class A/B allowance, permitted read/write paths or exact external resource, specified mechanical transform (B), protected files/logic and required checks; an omitted class is not permission. Example: `O21/a1 RELEASE+AUTOMATION+MAINTENANCE | OPERATE+RECOVER+OBSERVE | A: scratch/dist; B: only VERSION and identical templates, sync from pinned canonical source | protect product and acceptance; no publish | accept: exact archive members + actual install/integrity tests`. Profiles may be combined; select only relevant sections. For warm reassignment send fresh task/attempt, pins, modes/classes/scopes, acceptance, and resource disposition; old authority expires, no extra ACK requirement.

Worker emits only material deltas, normally 60-150 tokens (expand for safety/uncertainty). Include task/attempt and actual worker/target identity, event type, observed state, exact checks/results and evidence pointer; include changed files/digests or script/transform pointer for A/B when applicable; for unresolved action give smallest blocker, distinct recovery approaches, current active effects, safe checkpoint/next action and resume trigger. For changed evidence include affected binding. No secrets or raw screenshots by default. Distinguish observed fact from hypothesis. Use available native message/result/return; if no mid-turn delivery, checkpoint at the next safe return. Do not assume persistent messaging or a running agent after return.

| Event | Meaning and Terra reconciliation |
|---|---|
| CHECKPOINT | Material progress/safe continuation, not completion. Reconcile actual worker/process liveness and ownership. If still executing, retain RUNNING; if stopped with no blocker, READY only when safe/eligible; BLOCKED only for an actual prerequisite. |
| SUBMIT | Operational deliverable complete, current bound checks and pending gates disclosed. Reconcile SUBMITTED/VERIFYING; only Terra accepts DONE. |
| BLOCKED | A specific missing prerequisite prevents useful continuation; record prerequisite and resume trigger. Distinguish unavailable capability from engineering difficulty. |
| HELP_REQUEST | Ops needs substantive engineering, protected-source or cross-task decision; route to Luna or appropriate owner, not default Terra implementation. Keep unresolved task BLOCKED if no other useful work; preserve session/process and remaining scope. |
| AUTH_REQUEST | Required user/owner authority missing; hold affected action. No inferred approval or premium escalation. |
| INVALIDATION | Evidence/input/condition no longer applies or unexpected consequential state; immediately notify when supported, stop affected unsafe actions, reconcile targeted invalidation. |
| FAILED | Failed attempt with no credible local recovery; record evidence/history and classify recovery or terminal failure. Never erase prior attempts. |

