# Scheduling and context policy

Terra applies these heuristics with native tools in Codex or Claude Code. There is no automatic queue runner. Use only as much bookkeeping as materially improves execution.

## Prioritization

1. Reconcile real completion/blocker events; update affected task statuses, dependency/contract versions and evidence.
2. Identify useful ready work with valid scope, dependencies, and safe write ownership. Soft dependencies permit declared assumptions or mocks; integration dependencies require actual artifacts at acceptance.
3. Estimate effort relative to comparable tasks (XS=1,S=2,M=4,L=8,XL=16). These are ordinal planning weights, not minutes or token forecasts. For a meaningful DAG, estimate longest remaining dependency path, `L(v)=w(v)+max L(successors)` (zero max for a leaf). Ready-task slack is approximately maximum ready path minus its path length; resource contention and soft edges make this heuristic, not an optimal schedule.
4. Prefer P0 critical-path work and actionable blockers; P1 near-critical work and work that unlocks other required tasks; P2 other required tasks; P3 admitted optional work under the objective policy below; P4 deferred. Within classes prefer low slack, number of tasks actually unlocked, long remaining path, lower context transfer cost, and then older tasks. Priorities may change on new evidence. Verification and escalation inherit affected work's urgency.
5. Select the cheapest adequate available execution route and dispatch useful work continuously. Wait for a relevant native event only when nothing useful can proceed. Avoid periodic status calls, fixed batch barriers and duplicate surveys. Review material events, not token-level activity.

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
2. Consider combining versus splitting at stable interfaces, distinct outputs, independent investigations/tests or costly failure boundaries. Bundle tightly coupled operations, sequential edits, tiny changes and work needing substantially identical context.
3. Apply the marginal rule. A separate task needs a distinct deliverable and acceptance criterion, clear inputs/outputs and safe write scope. Do not split merely because a file, function or implementation step exists. Use a bounded scout only if resolving an unknown boundary is likely worth its cost.
4. Stop subdividing when no further feasible split has a material expected benefit. Preserve required independent verification and real integration regardless of granularity; these may require separate owners/tasks even when splitting adds cost. No fixed task count, size or logical depth; native nesting/concurrency limits still apply.
5. Validate the DAG for cycles, duplicated goals, hard versus soft dependencies and shared-write conflicts; retain integration gates. When new evidence justifies changing boundaries, update affected scopes/contracts and preserve completed work and attempt history. Do not churn active assignments for speculative gains.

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
