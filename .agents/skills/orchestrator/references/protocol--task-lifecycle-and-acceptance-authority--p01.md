## Task lifecycle and acceptance authority

Execution, verification and acceptance are distinct. Terra owns the authoritative task ledger; worker returns are proposed evidence/status deltas, not task acceptance. Use these states for tracked tasks (not every local operation):

| State | Meaning |
|---|---|
| WAITING | Not yet eligible for implementation: a prerequisite is missing. |
| READY | Hard gates and safe scope permit implementation; no active assignment yet. |
| RUNNING | Assigned implementation or necessary rework in progress. |
| SUBMITTED | Implementation deliverable and current completion evidence submitted for Terra adjudication; independent/integration checks or approvals may still be pending. No implementation is presumed active. |
| VERIFYING | Additional acceptance evidence is actively being collected for the submitted revision by a designated verifier/integrator. |
| BLOCKED | A specific prerequisite, access, or unresolved decision prevents useful progress; record blocker and next action. |
| FAILED | Failed attempt/task outcome requiring a recovery or terminal-failure decision; preserve evidence and attempt history. |
| DONE | Root Terra accepted the current deliverable and all required evidence. |
| CANCELLED | Authorized termination without claiming acceptance. |

Normal path: `WAITING -> READY -> RUNNING -> SUBMITTED -> DONE`. If additional checks are needed, `SUBMITTED -> VERIFYING -> SUBMITTED -> DONE` (Terra may accept in the same event that receives the verification evidence). When verification is not active and the submission is usable but awaiting a dependency, reviewer, approval or more evidence, retain SUBMITTED and record the pending gate. The implementor's local test-first verification happens within RUNNING; independent test design may occur in parallel before submission. Do not force a separate acceptance turn or verification task when the existing evidence suffices. A partial implementation checkpoint, interrupted turn, or worker failure is not a completion submission. A complete implementation with explicitly missing checks may be SUBMITTED but cannot be accepted on that basis alone.

| Action | Authority |
|---|---|
| Execute assigned work; submit completion evidence; routine self-verification | Assigned Luna or eligible Ops (root Terra may do cheap direct work under the same acceptance rules) |
| Substantial/high-risk test design | Independent Luna; reuse adequate independent suite with established provenance |
| Substantial execution/verification | Assigned integrator or designated Luna; independent if required |
| High-risk/required independent verification | Designated Luna fresh relative to implementation authors; may be the eligible independent designer; see verification risk and ownership |
| Publish routine scoped artifact | Authorized producing Luna or eligible Ops, with scoped evidence |
| Accept consequential shared contract | Root Terra, with all applicable evidence and required independent verification/approvals |
| Mark task DONE or reopen accepted task | Root Terra only |

