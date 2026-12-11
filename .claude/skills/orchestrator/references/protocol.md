# Compact task, decision and evidence protocol

Sections: [Task record](#task-record) | [Task lifecycle and acceptance authority](#task-lifecycle-and-acceptance-authority) | [Tracked artifacts and dependency targets](#tracked-artifacts-and-dependency-targets) | [Publication event reconciliation](#publication-event-reconciliation) | [Evidence binding and change events](#evidence-binding-and-change-events) | [Assignment to Luna](#assignment-to-luna) | [Worker result (usually 60-150 tokens, expand for material risk)](#worker-result-usually-60-150-tokens-expand-for-material-risk) | [Operational assignments and events](#operational-assignments-and-events) | [Shared records and messages](#shared-records-and-messages) | [Context layers and compaction](#context-layers-and-compaction) | [Checkpoint](#checkpoint) | [Native capability and role defaults (only if needed)](#native-capability-and-role-defaults-only-if-needed).

Use concise text and native plans; do not force serialization, a dashboard, or a database. Give each agent only relevant context. Store verbose output in accessible artifacts; return exact pointers. If an agent cannot access a file, pass only the required excerpt. No credentials or real sensitive data in handoffs or logs.

## Task record

```
T07 | goal/deliverable | required/optional | XS/S/M/L/XL | owner/session
hard deps: ...; soft deps: ...; integration deps: ...
produces: ...; consumed: ... (tracked artifact IDs/versions, omit if none)
read: ...; write: ...; contract/version: ...
acceptance: observable checks; verification risk/mode: ...
test roles: designer/suite provenance, assigned verifier, independence requirements; acceptor: root Terra (implicit defaults for routine)
state: WAITING/READY/RUNNING/SUBMITTED/VERIFYING/BLOCKED/FAILED/DONE/CANCELLED
attempt: ...; candidate snapshot/epoch: ...; evidence IDs/artifacts: ...; next: ...
acceptance review: pending criteria/checks/approvals, actual verifier(s), accepted candidate/evidence IDs
```

Use CHECKPOINTING/SUSPENDED only when a real safe stop/resume is supported. An independent or integration test can be a separate required task. Permit downstream provisional work using a declared assumption; require revalidation at integration. Parent closes only when mandatory children and its own acceptance pass. Keep only material status updates, not every shell command.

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

Before marking DONE, confirm required test design provenance and actual verifier eligibility separately (see verification risk and ownership). Adjudicate each required criterion against actual evidence for the submitted revision, required independent checks, reconciled soft assumptions, valid pinned inputs, hard and integration gates, required approvals, and mandatory children. Check evidence applicability to the current candidate, including implementation-only changes, method and environment; see Evidence binding below. PASS must mean sufficient current evidence at the required boundary, not a worker assertion; FAIL, NOT_RUN or PARTIAL on a required criterion blocks acceptance. Review compact evidence and inspect supporting artifacts only as needed. Terra does not routinely repeat Luna's tests. A bounded Terra consultant or verifier may recommend acceptance/reopening but cannot change authoritative state. Review asynchronously without blocking unrelated work, and release/reassign an implementor when actually idle and safe; keep the submitted revision/evidence accessible and protect relevant write ownership while checks run. Only accepted accessible artifact gates can unblock a hard dependency before the producer's DONE; SUBMITTED and VERIFYING do not satisfy hard task gates.

If a check fails, preserve the submitted evidence and choose READY (actionable implementation rework), BLOCKED (specific missing prerequisite), or FAILED (failed outcome awaiting recovery/terminal decision); resume RUNNING only when rework is actually assigned. If only more evidence is needed, retain SUBMITTED or VERIFYING as appropriate. Do not erase attempts or weaken acceptance. Root Terra alone reopens DONE on material new evidence or invalidated required input: record reason, affected criteria and versions; withdraw affected acceptance and transition to SUBMITTED/VERIFYING for revalidation, READY for necessary rework, or BLOCKED if no useful progress is possible. Workers immediately report discovered invalidation and avoid unsafe use pending Terra reconciliation; do not continue treating known-invalid acceptance as valid. Preserve unrelated accepted artifacts/tasks. Stale submissions from superseded attempts or revisions cannot authorize DONE. An immutable historical PASS may be reused only with demonstrated applicability to the current candidate and valid authority; never transfer a stale submission or edit its original evidence. See tracked artifacts below for targeted invalidation. No extra scheduler, queue or mandatory database.

### Verification role record (only non-default assignments or material risk)

Use the risk matrix in `verification.md`. Routine roles are implicit from the implementor and root Terra; no mandatory extra worker or record. For substantial/high-risk criteria, assign roles and record provenance once per task or criterion group, with criterion-specific overrides as needed. Example (illustrative):

```
T07 / auth checks | risk: high
implementors: luna-1, luna-2
required: independent_design, independent_verify
designer: luna-3 | suite: auth.acceptance@2 | design provenance: independent spec-derived
verifier: luna-3 | assignment: independent verify | actual evidence: E017
acceptor: root Terra | decision: pending
```

The designer may be the verifier if eligible; an implementation author is not an independent verifier of that implementation even if renamed, reassigned or moved to a new task. Track actual actor/session and contribution history; a new independent context may be required, not just a different task ID. On role/risk/candidate changes, recheck design provenance and verifier eligibility, preserve unaffected sufficient observations, and obtain missing required checks. Record criterion groups and assignments separately from immutable evidence observations; the evidence record's `verifier` identifies the actual actor. A test author's identity is not a verification result. A pending or failed verification does not grant acceptance. For the future scheduler, keep role constraints versioned with acceptance gates; normalize only when automation needs it, using the existing assignment history/evidence references rather than duplicating provenance or inventing a new worker class.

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

A bare task ID (or `task:T03`) targets that task's DONE condition; `artifact:<id>` targets a canonically reconciled, accepted version of a declared artifact. An explicit `artifact:<id>@<version>` requires that exact version. Declare a producer or an already verified external source for each target, even if its output is not yet available. For a logical target without an exact version requirement, resolve a usable accepted version on consumption and record the exact version; never silently switch an existing consumer to a newer version. Each hard gate must be satisfied before starting/resuming affected work; soft gates permit provisional work only with recorded assumptions and an explicit reconciliation check before acceptance; integration gates must be satisfied before DONE, along with actual integration evidence. Soft does not mean already satisfied. A hard artifact gate does not depend on the producer reaching DONE.

### Artifact record and acceptance

```
artifact: db.schema@1 | producer: T01/attempt-1 | owner: luna-1
state: EXPECTED/PROVISIONAL/ACCEPTED/SUPERSEDED/INVALIDATED
acceptance/use: schema parses, required tables/constraints, agreed API contract
requires: ... (only prerequisites to publishing this output)
location: immutable revision/path or accessible verified logical record
evidence: bound evidence IDs or inline equivalent; verifier/approval if required
```

- EXPECTED = declared output, not available; PROVISIONAL = draft or available but not yet verified for declared use; ACCEPTED = evidence, required authorization/verification, and consumer-accessible version meet the artifact's scoped criteria. Partial task acceptance is not full task acceptance. Do not infer CRUD, persistence, or concurrency correctness from an accepted schema.
- The authorized producing Luna or eligible Ops may validate and publish a routine artifact within assigned authority without waiting for Terra's review. Root Terra must accept consequential shared contracts (including breaking changes) with the applicable evidence/approvals. High-risk outputs require the independent verification specified by `verification.md` and Terra approval where its authority is required; obtain these before marking ACCEPTED. Do not substitute a supervisor's opinion for required independent/runtime evidence. If permission, evidence or access is missing, keep PROVISIONAL. Terra owns the central record; workers publish evidence/deltas through native messaging or return. Local acceptance by an authorized producer is a scoped decision, not yet a canonical readiness event. Terra reconciles the event before dispatching dependent work; see Publication event reconciliation. Do not require Terra to re-execute routine validation.
- Before publication, verify required prerequisites, versioned content, scoped acceptance evidence, and accessibility to authorized consumers (including across worktrees). Preserve the accepted revision/snapshot or an immutable reference; never overwrite accepted content under the same version. Report a compact `artifact.accepted` event (below) at a useful boundary; Terra notifies only affected consumers after reconciliation. When native messaging cannot deliver mid-turn, yield a compact checkpoint/result and resume the same task/session when possible; do not mark DONE or invent an event bus. Avoid extra turns if unlocking work has no material benefit.
- Record each material consumption/derived output against the exact input versions, including verification evidence and unresolved assumptions; omit this bookkeeping for untracked local files. Treat old/stale attempts' messages as untrusted until reconciled against current scope, ownership, evidence and version. Include relevant consumed/published versions in result and checkpoint records.

### Publication event reconciliation

Separate **local publication authority**, **canonical event reconciliation**, and **substantive evidence review**. A valid routine publication needs no new Terra approval; the root must nevertheless reconcile its event into L2 before a dependent hard gate is satisfied. A worker receiving a direct message may prepare authorized independent/soft work, not treat an unreconciled publication as a hard-gate release. Do not mark the producer DONE or turn reconciliation into a second verification job.

Use a compact delta (event identity may be implicit in the native message plus artifact/version and attempt):

```
artifact.accepted P017 | db.schema@1 | T01/a1 | luna-1
location: immutable revision/path or logical record
use: schema contract | evidence: E015 | approvals: as required
```

At the next supported native event, before releasing consumers, Terra checks for exact replay first (no new effect), then:

1. Identify the event and actual sender/assignment. Compare task and attempt to the current ledger, including authorization at publication and any superseding assignment. Require a declared output, matching owner or explicitly authorized publisher, valid scope, and required publication authority/approvals. A stale attempt cannot release a gate on its own; if useful, adopt its independently valid immutable output explicitly under current authority after reconciliation and record the basis.
2. Match the exact artifact/version, immutable content/location, scoped use, prerequisites and referenced evidence/approval identities to current records. Check for supersession, invalidation, relevant binding changes, version conflicts, and access by intended authorized consumers. An accepted historical version is not necessarily the currently required version. Check only facts needed for the gate; reuse known access and identities where valid. Missing or uncertain facts hold only the affected gate; obtain a compact correction or evidence, not a duplicate review by default.
3. Reconcile an authorized, consistent publication into the canonical artifact index and readiness view. Deduplicate exact replay using event identity or the equivalent immutable publication record; it has no further state effect, even after invalidation. A conflicting duplicate, version collision, missing predecessor or out-of-order delta cannot overwrite a newer record or resurrect invalidated acceptance. Hold affected readiness where applicability is uncertain and resolve against authoritative records; do not roll back known-good unrelated outputs. Never equate arrival order with version/authority order.
4. Release only consumers whose exact hard gates, access and safe write/resource conditions now hold. Pin their consumed versions. Notify affected dependents once; preserve integration gates. Batch nonurgent events and reuse the same native processing turn when possible. A producer can continue independently; if delivery is unavailable mid-turn, use a useful checkpoint/resume rather than polling.

This is metadata/authority reconciliation of an already authorized decision, including basic evidence presence, provenance and current binding checks, not judging every routine test again. Obtain missing substantive review or independent verification from the appropriate authorized actor when required, or when evidence is missing, contradictory, stale or insufficient, or material risk demands it; reuse sufficient existing checks. Consequential shared contracts still need root Terra's substantive acceptance and all required evidence; no publication event can bypass that authority. At dispatch/resume and final acceptance, recheck the actual relevant state; absence of change notifications is not proof of validity. Use existing ledger/message identities in V1.0.5, not a mandatory event store, schema, ACK round trip or separate inference turn.

### Version changes and targeted invalidation

Publish changed content as a new version with its own acceptance evidence. SUPERSEDED denotes a replaced version, not necessarily an erroneous one. Existing pinned consumers may continue on a superseded immutable version only if the owner confirms it remains accessible, valid and compatible with the required contract and eventual integration target; otherwise revalidate or migrate. New consumers resolve an accepted current version unless explicitly authorized to use a still-valid older version. Never interpret supersession as automatic compatibility or automatic failure. INVALIDATED means the version's acceptance no longer holds; it satisfies no gate. Revalidation after invalidation requires new evidence and an explicitly accepted new version; keep the old history. No silent retargeting or use of invalidated results.

On producer failure, preserve unaffected accepted outputs. Trace invalidation through actual consumed versions and derived artifacts/acceptance evidence, not the entire producer task's descendants. For each affected consumer, determine whether the changed property was required; notify owners, block/checkpoint unsafe affected work, have root Terra reopen affected DONE acceptance and invalidate affected derived outputs/evidence. A compatible update may require only targeted revalidation, not rerunning an entire task. Rebind a consumer only after recording compatibility or migration and required checks. Unaffected work continues. Terra resolves shared changes under the ordinary ownership/escalation rules. Use the same native plan/ledger and event boundaries; no additional daemon or mandatory database.

## Evidence binding and change events

Evidence is a historical observation; applicability is a relation to a particular candidate and criterion, not a permanent PASS flag. Assign stable criterion IDs/revisions and compact evidence IDs for tracked acceptance. For routine work an inline record is enough; reuse the ledger and log pointers. The binding and risk-proportional capture procedure is in `verification.md`, section 7. No mandatory Git commits, hashes, serialization or per-file records.

- Record the actual tested subject snapshot(s), criterion revision, pinned inputs, test/oracle/command identity, relevant runtime/configuration/fixture conditions, result, verifier/attempt and observation or log pointer. Record stability of the tested conditions. Never treat a mutable path, unchecked HEAD, task state or interface version alone as proof of the tested implementation. Record missing/unknown bindings explicitly.
- Keep observations immutable. On a relevant change (implementation, consumed artifact, criteria, tests/oracle, build/dependencies, configuration, environment, fixture or external state), report affected scope, old/new identities if known, and candidate/evidence IDs. Check impact even if interfaces and task states did not change. Use coarse conservative scope if transitive dependencies or changes are uncertain; do not infer freshness from absent notifications. On discovered change or invalidity, suspend affected gate use immediately, notify Terra, preserve historical results and unrelated work. Terra adjudicates applicability and reopens affected DONE criteria/tasks or invalidates derived artifacts as appropriate. Distinguish an artifact's historical version from its suitability for the current integration target.
- Before accepting, compare the relevant bindings to the intended candidate and current conditions, confirm sufficient coverage/independence and no unresolved material change. An unchanged or demonstrably irrelevant difference can preserve applicability; document a concise compatibility assessment and its supporting evidence for the exact target, not an edited historical PASS. Otherwise mark that use STALE/UNKNOWN and schedule the cheapest sufficient revalidation. High-risk/uncertain material changes require fresh affected checks. See verification section 7. Required gates cannot use STALE/UNKNOWN evidence. If no credible current evidence exists, keep SUBMITTED/BLOCKED or reopen as appropriate.
- At native task boundaries, reconcile actual scoped changes (including user edits or other agents), not just declared artifact events. Use native diffs/status and known isolated revisions when available. Protect the relevant candidate from writes while checking/accepting it, or use an immutable candidate with a separate current-target check. Reconcile any change during acceptance before recording DONE. This is a policy, not a transactional lock in V1.0.7.

Compact deltas (only when useful): `evidence.observed E017 | T03/a1 | candidate S17 | PASS | pointer`; `scope.changed repo:backend | S17->S18 | helper.ts | affected E017`; `evidence.applicability E017 | candidate S18 | STALE | reason`. Keep a single owner for central state; workers report, Terra adjudicates. No per-command broadcast or duplicate log ingestion. For eventual automation, use the optional normalized schema at `../assets/evidence.schema.json` and the scheduler migration rules in `scheduling.md`; neither is a required runtime dependency.

## Assignment to Luna

```
ID / attempt / phase / objective / mode (implement, test design, independent verify, integrate, research)
Inputs and relevant contract/artifact versions; dependencies/assumptions
Declared tracked outputs, publication gate/authority and evidence (if any)
Owned write paths; other paths read-only; permission boundaries
Acceptance criteria IDs/revisions, candidate/input scope and binding requirements; risk, test-first, designer/verifier assignment and independent-design/verification requirements
Specific escalation triggers; mandatory policy section paths/excerpts, including anticipated triggers
```

Recheck triggers when scope, evidence, dependencies or risk changes; supply newly required sections before the affected action. A worker unable to access a required section requests an exact excerpt or blocks that action. Do not give workers unrestricted access to unrelated files by instruction. In this release this is a behavioral boundary, not OS-level isolation. For independent test design, provide requirements and public interface first, not the implementor's design, test conclusions, or hidden reasoning. Confirm no inherited full history if tools expose that control; if unavailable disclose independence limits.

## Worker result (usually 60-150 tokens, expand for material risk)

```
T07 / attempt / phase / revision / event | PASS / FAIL / PARTIAL / BLOCKED / NOT_RUN
Completion submission or checkpoint/blocker; deliverable / exact artifact location
Acceptance: criterion/revision -> bound evidence ID or inline binding -> result/pointer; pending checks; design provenance/actual verifier when required
Contract/decision changes, unverified behavior or blocker (if any)
Tracked artifact publications and consumed versions (if any; deltas only)
Next action / new task proposal (if needed)
```

A completion submission requests SUBMITTED; PASS describes evidence, not authority to mark DONE. Distinguish remaining implementation from pending acceptance checks; record required independent verifier/approvals and unresolved checks. Verification results identify the actual tested implementation/conditions and criteria checked; report any material changes since the run, including internal implementation changes; never claim task acceptance on Terra's behalf. If failure, include exact failure signature, independent attempts and why they failed, minimal reproduction, and the remaining question. Avoid pasting full logs; preserve originals in permitted artifacts. Scouts return findings with paths/symbols/sources and proposed tasks, not speculative conclusions. Independent reviewers report actual findings, severity and evidence, not style-only critique.

In v1.0.7 use one authoritative receipt per phase. Prefer native final delivery when timely and evidence-bearing; do not send an equivalent explicit completion message. If early publication, blocker, invalidation, checkpoint, decision or unavailable final delivery requires a message, send it promptly; final references the same receipt identity/pointer and includes only changed state or new required evidence. Identify task/attempt/assignment phase/revision/event and sender; identical substantive payload is duplicate, conflicting or changed evidence is not. Keep actual terminal/liveness status separate from content deduplication; preserve conflicting evidence and stale history, block affected gates until reconciled. Batch already-visible deltas and useful ready dispatch without delaying a critical unlock. No ACK, routine progress, duplicate status request, or broad re-review. See `control-plane.md` only for exceptional cases. Native completion notification is not an acceptance receipt.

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

At native event boundaries Terra reconciles current task/attempt/assignment and actual worker identity, authorized scope, target/version/ownership, current process state and evidence. Ignore duplicate unchanged deltas; hold affected work and reconcile stale/conflicting identity, uncertain side effects, or invalidated evidence before further mutation or dispatch. Do not let stale checkpoint/submission authorize completion or transfer. Historical observations remain available under existing evidence rules. Reconcile liveness independently of returned text; a stopped agent can leave a live job. No transfer until old writer is stopped or safely isolated; reattach/check active jobs and effects without replaying completed actions. Existing artifact reconciliation applies to any published output. For a resolved prerequisite, recheck pins, authorization, required checks, resource access, and recovery history, move BLOCKED -> READY -> RUNNING on actual dispatch/resume, prefer warm owner when useful. For a new related outcome reassign under a fresh contract/identity, not a reused attempt or inherited scope; reconcile previous effects and retained ownership first. New worker receives compact checkpoint and only relevant policy. No extra ACK or inference turn for routine events.

Example: `O14/a1 HELP_REQUEST | pinned notebook/source verified as target, source check FAIL: metadata.colab.name absent | schema correction + safe reattachment succeeded; verifier still rejects | stage pending, cells NOT_RUN, session S04 retained, no duplicate job | evidence: exact log pointer | Luna investigate verifier without weakening source identity; resume after accepted fix and source recheck.` Terra delegates the engineering fix, records the blocker, and routes remaining execution back to Ops after prerequisites hold.

## Shared records and messages

- Terra owns the project goal, cross-task contract index, decision index, and task ledger. Each worker owns its assigned evidence/checkpoint files and local decisions; Sol owns its consultation conclusions. Avoid concurrent editing of one central file. Report proposed central-record changes to its owner. Do not assume automatic file-based events or schema validation.
- Use decision IDs with owner, version, status (ASSUMED/PROPOSED/ACCEPTED/SUPERSEDED), evidence, rationale, affected tasks. Verified facts require an artifact or observed source. Keep original evidence instead of repeatedly summarizing summaries.
- Notify only dependents of accepted/changed/invalidated artifacts, changed contracts, relevant implementation/method/environment changes, invalidated evidence/assumptions, blockers, and resolutions. Example: `contract.updated auth:v2->v3 BREAKING | affected T07,T09 | path | required recheck`. Preserve existing accepted contracts when practical; Terra must approve necessary breaking changes, notify dependents, and reopen affected acceptance. No user requirement changes without approval.
- Read the authoritative record before asking another model. Direct message a known owner if supported. Otherwise route through Terra. For a question with unknown owner, use task/contract ownership to identify relevant workers; do not wake the whole pool. Process routine deltas at natural boundaries; urgent invalidation merits immediate supported notification. Owner decides; contradictory evidence triggers escalation, not a multi-agent debate.

## Context layers and compaction

Use three logical layers in root Terra. They are views/storage roles, not three mandatory files or new databases.

| Layer | Contents | Access policy |
|---|---|---|
| L1 - Active working context | Current objective/constraints, active decisions, ready/active work, worker handles and ownership, pending acceptance/publication gates, critical blockers, relevant versions and next action | Reason over this compact derived view by default; keep only actionable material and pointers. |
| L2 - Project state | Authoritative requirements/criteria, task/attempt and assignment records, contracts, artifact index, accepted decisions, evidence bindings/applicability, pending approvals, event reconciliation status and history pointers | Retrieve only relevant records for planning, dispatch, reconciliation, acceptance and recovery. Root Terra owns canonical shared records. |
| L3 - Evidence archive | Original logs, test/experiment results, failed hypotheses/attempt details, superseded artifacts/decisions, completed worker reports and checkpoints | Retrieve exact relevant excerpts only for verification, recovery, dispute resolution or audit. Preserve useful evidence and provenance under applicable permissions/retention. |

- Maintain L2 using existing native plans and accessible files/records; use the simplest sufficient representation. L1 is a cache, never a competing authority. L3 stores source observations by pointer; L2 retains their IDs, bindings, outcomes and necessary provenance, including failed-attempt counts and conclusions needed to avoid duplicate recovery. A compact summary does not replace original acceptance evidence. Do not store credentials or sensitive data unnecessarily.
- On material native events, first reconcile changed L2 records (including publication/acceptance), then update only affected L1 entries. Collapse completed work to outcome, still-relevant constraints and pointers; drop superseded hypotheses, irrelevant messages and resolved blockers from active reasoning after preserving their useful history. Keep open gates, unresolved risks, required policy obligations and user constraints active. Batch routine deltas; do not reload the full ledger/history or regenerate summaries at every turn.
- When active context becomes noisy or before native compaction/session handoff, ensure material canonical records, active handles/ownership, unresolved gates, current versions and evidence pointers are recoverable; write a small L1 checkpoint if needed. Prefer native compaction where supported. After context loss/resume, reconstruct L1 from L2 and actual native worker/status/changes, reconcile pending events/attempts and reload only applicable policy sections before acting. Never infer a task completed, a worker stopped, or a gate valid from an old summary. Resolve disagreement in favor of reconciled canonical records and actual state; if inaccessible, request missing material or block only affected action.
- Give each worker a scoped L1 assignment plus relevant L2 records and L3 excerpts on demand; keep implementation reasoning out of independent test-design/verification context. Reuse warm sessions where economically useful, not at the expense of independence or freshness. No forced context reset, per-task file layout, periodic inference compaction, automatic deletion of logs, or claim that a model can erase already injected history. For small tasks the native plan plus evidence pointers can serve all layers.

## Checkpoint

```
Task/attempt, active session/worktree, artifact/diff location
Completed and remaining steps; bound evidence IDs/results, tested snapshot, candidate changes; open errors
Contract and consumed/published artifact versions, assumptions; safe resume command/next action
Write ownership; any active side effects/processes
```

For Ops include the actual target/account/session/runtime/process identities, profiles/modes/classes/protected scope, confirmed or uncertain side effects, monitoring/next-check condition and recovery history; see Operational assignments and events.

Before resuming, verify hard gates, pinned artifact/contract versions and applicable evidence still hold; reconcile changes under the targeted invalidation policy. Ignore stale completion from superseded attempts until reconciled. Do not transfer write ownership until the previous writer is confirmed stopped or safely isolated.

## Native capability and role defaults (only if needed)

Root uses the active model as logical Terra; launch with the appropriate supervisor model when available. The skill cannot switch models or register agents. Defaults are provisional, not measured optima. Codex: Luna Light `gpt-6-luna` none; Luna Ops low; Luna medium; scout high; Terra `gpt-6.1-terra` medium; Sol `gpt-6.2-sol` high; Astra `gpt-6.2-astra` high. Claude Code: Luna Light `haiku` low; Luna Ops `haiku` low; Luna `haiku` medium; scout `haiku` high; Terra `sonnet` medium; Sol `opus` high; Astra `fable` high (only if available and authorized; otherwise an independent `opus` high/max consult if useful). Claude Code uses hyphens in `luna-light`, `luna-ops` and `luna-scout`; other names match. See the host setup reference for actual model/effort/permission limits. Do not infer that equal effort names or these role mappings mean equivalent capability or cost. Use installed roles or supported explicit overrides. Inspect actual tools for spawn, follow-up, wait, status, interrupt and close; never invent arguments. On rejection, choose cheapest adequate supported model/effort (Light low if none unsupported), report substitutions, avoid repeated probes or silent premium upgrades. Without native follow-up/compaction/interruption, use safe serial execution or a fresh handoff. Path-level read/write scopes are behavioral, not sandbox ACLs; Claude Code read-only roles also restrict available tools, subject to native enforcement. Do not launch nested writers without nonoverlapping scopes and accounted capacity; relay via Terra when coordination is uncertain. No cross-provider execution, automatic account switching, or subscription-to-dollar conversion. No uncontrolled nested delegation; Sol's evidence/advice requests are bounded. Do not impose delegation percentage targets.

Use precise evidence instead of redoing routine Luna work at Terra or requesting premium review of ordinary changes. Reconciled routine accepted artifacts may unblock dependents before an asynchronous substantive supervisor review; unverified outputs stay provisional, and consequential/high-risk publication requires its applicable approval/verification. Record measured usage/time only when exposed; do not invent prices, quota conversions or telemetry. No global/per-model budget, reserve or exhaustion machinery. User constraints and actual approvals still apply.
