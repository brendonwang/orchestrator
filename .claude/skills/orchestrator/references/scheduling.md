# Scheduling and context policy

Sections: [Prioritization](#prioritization) | [Dependency targets and readiness gates](#dependency-targets-and-readiness-gates) | [Evidence freshness and future scheduler](#evidence-freshness-and-future-scheduler) | [Adaptive decomposition](#adaptive-decomposition) | [Worker affinity and lifecycle](#worker-affinity-and-lifecycle) | [Wait, spawn or interrupt](#wait-spawn-or-interrupt) | [Examples](#examples) | [Integration ownership and objective details](#integration-ownership-and-objective-details).

Terra applies these heuristics with native tools in Codex or Claude Code. There is no automatic queue runner. Use only as much bookkeeping as materially improves execution.

## Prioritization

1. Reconcile submissions, verification results, Terra acceptance, artifact publication, relevant scope/condition changes, evidence applicability, invalidation and blocker events. Update affected task states, versions and evidence; a worker return frees usable capacity only when actually idle/safe, not by marking DONE.
2. Identify useful ready work with valid scope, satisfied hard task/artifact gates, and safe write ownership. Soft dependencies permit declared assumptions or mocks; integration gates require accepted targets and actual checks at acceptance. See Dependency targets and readiness gates.
3. Estimate effort relative to comparable tasks (XS=1,S=2,M=4,L=8,XL=16). These are ordinal planning weights, not minutes or token forecasts. For a meaningful DAG, estimate longest remaining dependency path, `L(v)=w(v)+max L(successors)` (zero max for a leaf). Ready-task slack is approximately maximum ready path minus its path length; resource contention and soft edges make this heuristic, not an optimal schedule.
4. Prefer P0 critical-path work and actionable blockers; P1 near-critical work and work that unlocks other required tasks; P2 other required tasks; P3 admitted optional work under the objective policy below; P4 deferred. Within classes prefer low slack, number of tasks actually unlocked, long remaining path, lower context transfer cost, and then older tasks. Priorities may change on new evidence. Verification and escalation inherit affected work's urgency.
5. Select the cheapest adequate available execution route and dispatch useful work continuously. Wait for a relevant native event only when nothing useful can proceed. Avoid periodic status calls, fixed batch barriers and duplicate surveys. Review material events, not token-level activity.

## Dependency targets and readiness gates

Separate task granularity from dependency granularity. Prefer the coarsest economically efficient execution tasks and the finest economically justified prerequisite boundaries. If a cohesive task can produce a useful, independently acceptable intermediate output, register the artifact instead of splitting solely to expose readiness. See `protocol.md` for record syntax, scoped acceptance, publication authority and version invalidation. A logical milestone is an artifact, not another task type.

| Dependency type | Task target | Artifact target |
|---|---|---|
| Hard (start/resume gate) | Required task DONE with valid acceptance | Required accepted, accessible artifact version, irrespective of producer task state |
| Soft (provisional) | Proceed with an explicit assumption about unfinished work | Proceed with a declared assumption/mock; reconcile before acceptance |
| Integration (acceptance gate) | Required task DONE and actual integration evidence | Required accepted artifact version and actual integration evidence at the intended boundary |

On dispatch/resume, resolve and pin required versions. READY means all hard gates and actual resources/write scopes permit useful work; soft dependencies do not block if provisional work is meaningful and authorized. Integration dependencies do not prevent independent implementation, but block DONE until satisfied and the required real integration checks pass. When implementation is complete, submit the deliverable/evidence and retain SUBMITTED while waiting for acceptance prerequisites; use VERIFYING only while additional checks are active. If implementation is incomplete, checkpoint/yield instead. Release capacity when actually idle and safe, retaining submitted revisions, pending gates and ownership. Terra processes acceptance promptly/asynchronously; a hard task gate waits for DONE, not SUBMITTED or VERIFYING. Keep other useful work running. Required verification inherits affected task priority; do not create separate verification jobs for routine adequate evidence. See the lifecycle/authority section of `protocol.md` for transitions. If a soft assumption is contradicted, reconcile it before continuing affected work or accepting the output. Publication of an accepted artifact is a readiness event: release eligible consumers at the next supported native event without waiting for the producer's entire turn/task if possible. Recheck affected gates on version or relevant snapshot/method/environment changes, failures, resume and before acceptance; preserve unaffected accepted outputs. Do not treat a draft, mutable path, or unavailable artifact as a satisfied hard dependency.

### Validate the blocking graph

For simple plans retain ordinary task dependencies. Where intermediate publication or acceptance dependencies matter, reason over conditions rather than a projection onto task IDs: `start(T)`, `publish(A@v)` and `accept(T)`; include real intermediate phases only when needed. Add edges prerequisite -> dependent:

- `start(T) -> publish(A@v)` for a task-produced artifact; add the actual prerequisites of that publication (including dependencies needed specifically to produce it). Add `publish(A@v) -> accept(T)` only for outputs required by T's acceptance.
- `start(T) -> accept(T)`; hard task dependencies give `accept(producer) -> start(consumer)`, hard artifact dependencies give `publish(A@v) -> start(consumer)`. For integration, use the target's corresponding accept/publish condition -> `accept(consumer)`; include real integration check prerequisites, not just artifact existence.
- Soft assumptions do not add start-blocking edges; include their actual reconciliation requirements at acceptance. Pre-existing valid artifacts are satisfied roots. Declare actual conditions needed to perform checks and publish intermediate artifacts; do not make an output depend on its producer's own final acceptance unless that is truly required.

Check for cycles and missing/unreachable prerequisites among actual unsatisfied blocking conditions. A task-ID cycle can be feasible when a producer's early artifact unlocks the consumer and consumer evidence is required only for producer acceptance. Conversely, reject a real circular start/publication/acceptance gate; correct the plan or explicitly authorized assumptions, never downgrade a genuine hard gate merely to make a graph acyclic. Include scoped acceptance/approval and evidence prerequisites when reasoning about cycles. For critical-path estimates with intermediate gates, estimate remaining work per sequential phase once (avoid charging the full task weight to both publication and acceptance). Use the nearest material unlock and remaining slack; keep this qualitative if fine estimates would cost more than they save. Treat submission and verification as phases of acceptance only when they materially affect scheduling: model actual dependencies of additional checks and Terra acceptance, not artificial new execution tasks or duplicate effort. Do not build a second runtime or pretend the host automatically schedules artifact events.

### Example: database layer and API

```
T01 | Implement database layer | required | L | luna-1
produces: db.schema, db.runtime
acceptance: schema defined; CRUD works; persistence tests pass; transactions safe
state: RUNNING

T02 | Implement API | required | M | luna-2
hard deps: artifact:db.schema
integration deps: artifact:db.runtime
consumed: db.schema@1 (after dispatch)
acceptance: API contract and real database integration tests pass
```

Declare `db.schema` with independent schema/contract checks and `db.runtime` with working database criteria. When `db.schema@1` is ACCEPTED and accessible, T02 may start while T01 implements CRUD and verifies persistence/concurrency. If the schema is only assumed, T02 can start only under an explicit soft dependency and must reconcile; it cannot claim accepted-schema evidence. T02 cannot be DONE until `db.runtime` is accepted and real integration passes. If T01's transaction test fails but does not affect schema validity, T02's schema-dependent implementation may continue; acceptance still waits for runtime. A faulty schema invalidates only affected uses and derived outputs, requiring targeted revalidation. If T01 instead requires T02's independent API evidence before its own final acceptance, check the actual gate graph: `start(T01) -> publish(schema) -> start(T02) -> publish(api.evidence) -> accept(T01)` is feasible when API evidence itself does not require T01 acceptance; if it does, the real cycle must be resolved. This is one producer task, not artificial separate schema/CRUD worker assignments.

## Evidence freshness and future scheduler

In V1.0.2, Terra uses the evidence binding and change-event rules in `protocol.md` and `verification.md`, section 7. Reconcile affected evidence at native event boundaries and before accepting the integrated candidate; avoid global retesting or polling. Dispatch only needed rechecks, sharing sufficient checks across affected gates. Prioritize revalidation by the affected critical path. Root Terra retains DONE/reopening authority; a record or test exit code alone cannot grant acceptance.

Migration contract for the eventual scheduler (design only; do not implement a runtime in this release):

1. Normalize records using `../assets/evidence.schema.json` (version 1). Store immutable observations, candidate manifests and acceptance references separately. Each scope key maps to a resource selector and current identity; track relevant files including untracked/generated/build inputs, artifact versions, test/oracle revisions, criteria and environment/fixture identities. Use overlap/ancestor mapping for paths and conservative broad keys for unknown dependencies; no exhaustive per-file artifact registry. A missing/unknown identity or uncovered change is not a match.
2. Index evidence uses by criterion, subject scope, input version, method scope and environment key; also index evidence -> acceptance gates/derived outputs and actual consumers. On `scope.changed`, artifact invalidation, criterion/test/condition change or a new candidate, update relevant scope identities, bump affected gate generations and mark only affected uses dirty. Preserve original observations and unrelated accepted immutable outputs. Use a scheduler-owned event envelope (event ID, scope, prior/current monotonic generation, old/new identity and source); deduplicate IDs, ignore stale deltas, reconcile gaps or conflicting identities rather than applying out-of-order updates. Coalesce affected rechecks; reconcile unknown/unobserved edits via actual candidate manifests at acceptance, not assumed perfect event delivery. A wide-scope binding may conservatively invalidate more uses. Treat external/nondeterministic conditions with explicit validity window/state identity where required; expiry is a change event or acceptance-time check, not periodic inference polling.
3. At dispatch, bind verification to candidate and gate generations, attempt/lease and relevant snapshot/condition identities. Keep lease/generation fencing in the scheduler-owned dispatch/result envelope, separate from the immutable evidence record. Prefer immutable test snapshots or verified write exclusion; capture actual identities and stability at completion. Keep late results for history but do not let a stale lease/generation authorize a transition. Reuse only by checking the actual bound candidate, required criterion, method, inputs, environment, stability, coverage, independence and applicable policy; a different generation alone is not proof of incorrectness, nor is a matching generation sufficient to establish semantic quality. An authorized, recorded compatibility judgment may discharge a dirty gate for a specific target when allowed by verification policy. Never auto-promote UNKNOWN.
4. Recompute readiness/acceptance only for indexed dirty gates and affected dependents; use the existing gate graph (`start`, `publish`, `accept`) plus verification prerequisites when material. Deduplicate equivalent revalidation requests by criterion revision, candidate binding, method, condition identities and required independence; reuse a common sufficient run for several gates without treating different criteria as interchangeable. Do not schedule repeated checks just because a producer is RUNNING. Cancel/supersede obsolete verification attempts safely; preserve required fresh verification for the new candidate. Reopen only affected acceptance and notify affected owners.
5. Before any ACCEPTED artifact or DONE transition, obtain current gate identities and applicable evidence; validate required evidence/approvals, pinned inputs, coverage, stability and independence, then commit only if relevant candidate/gate generations and authority still match (transactional compare-and-set or equivalent fenced commit). Otherwise retry the decision with current state, not automatically all tests. A ledger transaction cannot fence unobserved filesystem/environment changes: pin the candidate or use verified mutation exclusion and reconcile actual state at the commit boundary. Root Terra authorizes acceptance/reopening and consequential contracts in the current policy; a future scheduler may mechanically check recorded predicates and apply authorized transitions, never decide semantic sufficiency or expand authority by itself. Withdraw affected gate availability on material invalidation before further dispatch, even if Terra's substantive adjudication is pending. Final delivery uses a reconciled integrated candidate, not an aggregate of unrelated PASS flags.

Cost: incremental invalidation visits affected index entries and their actual consumers, rather than scanning every task/check per edit. Full scope reconciliation is required when identity/event coverage is incomplete. Compute/cache digests or manifests once per verified stable scope snapshot where safe; never reuse cached identity after unobserved mutation. Use native logs and pointers; do not replicate full test output in the ledger. This is an optimization target, not a measured complexity guarantee for arbitrary selector matching or propagation. No scheduler, database, mandatory hashing service, or live event infrastructure is added in V1.0.2.

## Adaptive decomposition

Task granularity is Terra's responsibility, even when dispatch is automated. Choose it before assignment and revisit affected boundaries on material new evidence, not at every event. Optimize successful completion, not task count, utilization, or local worker speed.

### Marginal decomposition rule

Compare feasible combined and split plans satisfying identical required acceptance, verification, user constraints, permissions and native limits. Use `J = E[C + lambda*T]`, where `C` is total resource cost and `T` is project elapsed time. Split only when `Delta J = J_split - J_combined` is materially negative. Qualitative comparisons suffice; do not invent prices, probabilities or time estimates. If the advantage is marginal or unclear, prefer the simpler combined plan unless independence is required for correctness or verification.

| Benefit of splitting | Cost of splitting |
|---|---|
| Smaller relevant context, less exploration and easier acceptance | Repeated context loading and lost implicit knowledge |
| Independent outputs and distinct writes | Handoffs, contract definition, coordination and conflicts |
| Real concurrency on the critical path, including independent research/tests | Queueing, contention, synchronization and integration |
| Localized failures, retries and recovery | Cross-boundary defects and rework |

Evaluate project-level effects with actual available capacity, dependency slack and worker affinity. Parallelism that does not shorten completion or reduce expected cost is not itself a benefit. With `lambda=0`, do not pay a premium solely for speed. Compare the smallest useful split with the combined alternative; do not enumerate every possible partition.

### Planning procedure

1. Identify observable deliverables, required independence, dependencies, shared state and write scopes. Prefer cohesive units that an owner can understand, implement and verify end to end.
2. Consider combining versus splitting at stable interfaces, distinct outputs, independent investigations/tests or costly failure boundaries. Expose material intermediate outputs as artifact gates without splitting cohesive tasks merely to unlock consumers. Bundle tightly coupled operations, sequential edits, tiny changes and work needing substantially identical context.
3. Apply the marginal rule. A separate task needs a distinct deliverable and acceptance criterion, clear inputs/outputs and safe write scope. Do not split merely because a file, function or implementation step exists. Use a bounded scout only if resolving an unknown boundary is likely worth its cost.
4. Stop subdividing when no further feasible split has a material expected benefit. Preserve required independent verification and real integration regardless of granularity; these may require separate owners/tasks even when splitting adds cost. No fixed task count, size or logical depth; native nesting/concurrency limits still apply.
5. Validate the blocking-condition graph for real cycles, missing producers, duplicated goals, hard versus soft dependencies and shared-write conflicts; retain integration gates. When new evidence justifies changing boundaries, update affected scopes/contracts and preserve completed work and attempt history. Do not churn active assignments for speculative gains.

Luna handles necessary local work within scope; propose separately schedulable children to Terra with dependencies, acceptance and a short marginal justification. Terra owns task admission, approves shared writes/contract changes, checks duplication and updates the ledger. Never delegate recursively to escape an attempt limit.

### Example: authentication

- Under-decomposed: one task, "implement authentication". Large context, limited independent work and expensive failure recovery for a substantial full-stack change.
- Well-decomposed: shared contract; backend; frontend; independent acceptance tests; integration. Set the contract first (Terra may do this directly if cheap). Backend, frontend and test work can overlap using the contract, disjoint writes and explicit assumptions; actual integration must pass before acceptance. Each task has an independently checkable output.
- Over-decomposed: separate tasks for login, logout, password hashing, token creation, token parsing, form inputs, submit button, error message and cookie configuration. For a typical small feature, these share context and contracts; bundle cohesive backend/frontend work rather than paying nine handoffs. Split one of them only if its complexity, risk, independent acceptance or reduced recovery cost materially justifies it.

These are illustrative alternatives, not prescribed task counts: a one-file login fix may be a single routine Luna task; a large authentication migration may need additional independently verifiable tasks.

## Worker affinity and lifecycle

Track native thread handles, last subsystem, relevant artifacts/contracts, current assignment and readiness. Favor warm relevant contexts over new sessions when they save exploration. Do not tie workers permanently to subsystems or reuse implementation reasoning for an independent check. Prefer fresh narrowly scoped context over bloated or invalid context. Use native compaction if available; otherwise create a compact checkpoint and start a fresh worker only if useful. Keep canonical requirements, decisions, source pointers and failed attempts outside lossy summaries. For truly independent verification use a fresh task prompt, omit prior reasoning and avoid forked full history when supported.

Use logical pool workers for implementation/test/integration; use separate short-lived scouts for discovery. Both consume native capacity. Native caps may count open rather than active threads; close completed threads when keeping them would obstruct useful work. Do not reserve idle model slots solely for possible escalation. Do not start agents that have no clear task.

## Wait, spawn or interrupt

Compare marginal expected project completion cost/time and rework. If monetary estimates are available, an additional cost dC is justified by saved wall-clock dT if `dC < lambda*dT` (including uncertainty and displaced work). Otherwise reason qualitatively; never invent exact prices, elapsed time or savings. Wait/reuse if a suitable worker will finish soon, spawn if a useful independent job and capacity justify it, preempt only when more urgent critical-path work cannot otherwise proceed and gains outweigh lost context, restart, and displaced progress. Protect atomic operations, migrations and nearly complete work. Ask for a cooperative checkpoint; confirm halt/ownership before reassignment. If interruption cannot be safely achieved, wait. Do not equate a message with a stopped process. Avoid repeatedly preempting the same task without decisive new evidence. Live objective changes take effect at the next scheduling event, not via automatic rescoring loops.

## Examples

- UI and API: Terra fixes a small interface contract; independent workers implement UI and API and a fresh Luna designs acceptance checks in disjoint test paths. Mock the interface only for provisional work. Integrator runs actual interface checks after both are ready; if v2 changes, revalidate affected work without stopping unrelated tasks.
- Difficult algorithm: Luna scout locates constraints/baseline; if a novel algorithm is clearly required, ask Sol immediately rather than waste multiple implementation attempts. Sol can ask Luna for small counterexamples or brute-force oracle. Implementation and verification return to Luna.
- ML: delegate data audits, bounded reproducible experiments, metrics and reporting; use Sol for leakage/split design or disputed inference. Compare total compute plus inference cost, not just model tokens. Use representative experiments before costly runs, with agreed stopping criteria. Respect authorization for external compute.

## Integration ownership and objective details

Use a single writer per shared file/resource including tests, manifests and migrations. Inspect existing changes; never revert others' work. Use explicitly authorized separate worktrees or disjoint paths and one Luna integration owner for conflicting patches. No uncoordinated branch operations, commits, pushes or permission changes. Close obsolete sessions to free shared capacity for scouts and escalation; no hard idle reserve. Keep independent work running during escalation.

Total cost includes billed input/output/cached/reasoning usage (without double counting), compute, storage and external services. Handoffs, context duplication and rework contribute to cost and latency. The time term is project elapsed time, not summed worker minutes. Default lambda is provisional $0.05/min when dollars are meaningful; use zero for strict cost minimization. Honor live user preferences at the next scheduling decision. Use qualitative comparisons if reliable prices are unavailable; do not invent monetary equivalents for subscription quotas. No internal budget limits in this release.

### Feasible plans first

Minimize `J(pi) = E[C_pi + lambda*T_pi]` over execution policies `pi` that satisfy required acceptance criteria, user constraints, permissions and native limits. Compare only plans delivering the agreed required outcome; a cheaper incomplete, unverified or unauthorized result is not a better solution. Include expected failure recovery and rework in estimates; disclose infeasibility or residual uncertainty instead of silently relaxing requirements. Required verification, safety, correctness and other acceptance obligations are not optional improvements. Do not invent guarantees of success.

### Optional work admission

Terra owns admission of discretionary work. Keep optional improvements separate from required deliverables; include work necessary for acceptance in the required plan. Admit optional work only within existing scope/authority when it materially advances an authorized user objective or offers a concrete user benefit sufficient to justify incremental cost, delay, risk, and integration/verification overhead. Compare with doing nothing (including the opportunity cost of displacing required work). Future maintenance savings may count if credible and relevant to the user's objectives and horizon; avoid speculative savings and double counting. A worthwhile authorized improvement need not reduce immediate J; it is a separate benefit-versus-incremental-J decision, not a reason to change the cost objective for equivalent deliverables. Qualitative comparisons suffice; do not assign arbitrary monetary values to benefits.

Idle workers, spare slots, high utilization, cosmetic polishing, and interesting ideas alone do not justify work. Prefer required work; defer optional work that threatens delivery or whose benefits are unclear. If the improvement exceeds authorized scope or requires new permissions/spending authorization, obtain approval before execution. Do not treat optional work as an acceptance gate unless the user makes it required. Reevaluate admitted work on material changes; stop or defer it if benefits no longer justify its remaining cost, time and risk. When required work passes and no admitted optional work merits continuing, deliver and close workers rather than seeking more tasks. Record a brief benefit/tradeoff only for material discretionary decisions; no extra estimation ceremony for routine necessary work.
