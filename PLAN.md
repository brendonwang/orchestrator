Orchestrator — Comprehensive implementation roadmap
Based on the supplied v1.1.0-pi.0 implementation and live benchmarks, I would organize development into the following phases. This covers the ledger, scheduling, worker execution, verification, context management, model routing, economics, reliability, and benchmarking.

The overarching objective remains:
\[
\min_{\pi}\mathbb E[C_\pi+\lambda T_\pi]
\]

subject to correctness, acceptance, and user constraints.

Do not optimize for the number of agents used. Optimize for the quality, cost, and latency of the completed task.
Release roadmap
Phase 1
P0
Correctness and runtime invariants
Make the existing architecture trustworthy.


Phase 2
P0
Control-plane automation
Eliminate administrative inference turns.


Phase 3
P1
Asynchronous scheduler
Enable genuine dynamic parallelism.


Phase 4
P1
Economical routing
Delegate only when it is beneficial.


Phase 5
P1
Context and worker optimization
Reduce token consumption and duplicated work.


Phase 6
P1
Advanced verification and recovery
Improve reliability on substantial tasks.


Phase 7
P0–P2
Observability and benchmarking
Establish defensible evidence of improvements.


Phase 8
P2
Production infrastructure
Improve usability, extensibility and deployment.



P0 indicates an immediate correctness or architectural blocker. P1 indicates a major capability or efficiency improvement. P2 indicates production hardening. Later phases are not necessarily required for the next release.
Phase 1 — Ledger correctness
1.1. Task lifecycle
Primary file: extensions/orchestrator/ledger.ts
- [ ] Introduce first-class execution attempts rather than storing only an attempt counter.
- [ ] Separate logical task status from worker execution status.
- [ ] Implement an explicit candidate submission operation.
- [ ] Implement root-authored candidate resubmission.
- [ ] Automatically register Terra as an implementor when it modifies a candidate.
- [ ] Reject submissions from workers that do not own the corresponding attempt.
- [ ] Reject submissions from expired, cancelled, or superseded attempts.
- [ ] Prevent generic state transitions from bypassing required lifecycle operations.
- [ ] Derive READY from dependency satisfaction and execution availability.
- [ ] Distinguish queued execution from actual RUNNING execution.
- [ ] Clear stale ownership whenever an attempt terminates.
- [ ] Preserve all completed and failed attempt records.
- [ ] Support explicit task reopening with an explanation.
- [ ] Support atomic cancellation of a task and its active attempts.
- [ ] Prevent cancellation of required tasks from silently satisfying project completion.
- [ ] Distinguish task failure from project failure.
- [ ] Define legal project-level terminal states.
- [ ] Prevent successful project termination while required tasks remain unresolved.
1.2. Immutable revisions
Replace the mutable candidate field with explicit revision records.
interface Revision {
    id: string;
    taskId: string;
    attemptId: string;
    authors: string[];

    artifactVersions: string[];
    dependencyVersions: Record<string, string>;

    contractVersion: string;
    verificationSpecVersion: string;

    createdAt: string;
}


- [ ] Store immutable candidate revisions.
- [ ] Preserve historical revisions after resubmission.
- [ ] Associate each revision with its producing attempt.
- [ ] Record all contributing authors.
- [ ] Bind verification evidence to revision IDs.
- [ ] Bind revisions to the acceptance specification version.
- [ ] Bind revisions to dependency versions.
- [ ] Distinguish submitted, accepted, rejected, and superseded revisions.
- [ ] Support rollback to a previous revision after validating its current applicability.
- [ ] Prevent acceptance of superseded revisions.
- [ ] Automatically create a revision when the runtime detects authorized candidate changes.
- [ ] Provide revision comparison and provenance inspection.
1.3. Scoped snapshots and artifact tracking
Primary file: worker.ts, currently snapshot().
- [ ] Replace repository-wide snapshots as the default task-level identity.
- [ ] Define task-specific output manifests.
- [ ] Record relevant input files and their digests.
- [ ] Track declared read and write scopes separately.
- [ ] Track shared contracts, schemas, and configuration files.
- [ ] Include dependency revisions in task identity.
- [ ] Use full content hashes internally; truncate only for display.
- [ ] Detect deleted and renamed files.
- [ ] Handle symlinks and file-type changes correctly.
- [ ] Explicitly handle relevant ignored files.
- [ ] Implement deterministic, unambiguous manifest serialization.
- [ ] Support non-Git projects.
- [ ] Remove the "nogit" acceptance bypass.
- [ ] Distinguish snapshot failure from a valid snapshot.
- [ ] Detect unreadable files rather than silently treating them as verified.
- [ ] Prevent concurrent modifications between snapshot capture and acceptance.
- [ ] Preserve repository-wide snapshots for final integration verification.
- [ ] Use conservative invalidation when the relevant input scope cannot be determined reliably.
The desired revision identity is approximately
\[
R_i=H(W_i,I_i,D_i,C_i,V_i),
\]

where \(W_i\) represents outputs, \(I_i\) relevant inputs, \(D_i\) dependencies, \(C_i\) contracts, and \(V_i\) the verification specification.

Do not attempt perfect automatic dependency inference initially. Explicit manifests and conservative fallbacks are sufficient.
1.4. Dependency management
- [ ] Introduce reverse dependency indexes.
- [ ] Support artifact-level dependencies in addition to task-level dependencies.
- [ ] Bind consumers to specific producer revisions.
- [ ] Automatically unlock consumers when their dependencies become available.
- [ ] Implement transitive invalidation.
- [ ] Invalidate affected accepted consumers when a producer changes.
- [ ] Mark affected running consumers as stale.
- [ ] Cancel or restart stale consumers when their inputs materially change.
- [ ] Reuse unaffected work where dependency compatibility can be established.
- [ ] Distinguish hard dependencies from advisory soft dependencies.
- [ ] Implement the actual scheduling semantics of soft dependencies.
- [ ] Support dynamic task insertion.
- [ ] Support controlled dependency changes.
- [ ] Validate graph modifications transactionally.
- [ ] Detect dependency cycles after graph modifications.
- [ ] Remove redundant full-graph cycle checks from append-only task insertion.
- [ ] Explain why a blocked task cannot proceed.
- [ ] Detect permanently unsatisfiable dependency chains.
- [ ] Propagate required-task failure to project completion status.
1.5. Resource ownership
- [ ] Check write conflicts at execution time, not merely task creation.
- [ ] Normalize paths before comparing scopes.
- [ ] Resolve relative paths against the appropriate workspace.
- [ ] Handle symlink aliases and case-insensitive filesystems.
- [ ] Introduce atomic resource acquisition and release.
- [ ] Prevent simultaneous writers to overlapping resources.
- [ ] Associate resource ownership with attempts rather than logical tasks.
- [ ] Support read/write conflict policies.
- [ ] Release ownership on cancellation, failure, timeout, or completion.
- [ ] Prevent stale workers from releasing another attempt's ownership.
- [ ] Detect changes outside a worker's declared scope.
- [ ] Treat Terra as subject to the same resource rules.
- [ ] Distinguish declared ownership from actually enforced filesystem permissions.
- [ ] Provide isolated worktrees or sandboxes where real isolation is required.
- [ ] Validate the merge of independently produced changes.
1.6. Evidence correctness
- [ ] Require evidence producers to have valid execution provenance.
- [ ] Reject fabricated worker identities.
- [ ] Bind verifier evidence to a registered verification dispatch.
- [ ] Bind deterministic evidence to a recorded command execution.
- [ ] Bind each result to its actual tested revision.
- [ ] Prevent defaulting evidence to the current candidate without establishing applicability.
- [ ] Use stable criterion IDs instead of array indexes.
- [ ] Track criterion specification versions.
- [ ] Reject missing required evidence.
- [ ] Reject stale evidence.
- [ ] Reject evidence from unauthorized verification environments.
- [ ] Prevent applicable failing evidence from being hidden by independence filtering.
- [ ] Separate evidence eligibility from evidence contradiction.
- [ ] Support explicit evidence supersession and resolution.
- [ ] Enforce independent verification for high-risk tasks.
- [ ] Require appropriate independence for test design where specified.
- [ ] Prevent verification claims from being inferred solely from a worker's successful exit code.
- [ ] Preserve full verification history.
- [ ] Distinguish machine-observed facts from model assessments.
A particularly important invariant:
\[
\operatorname{Accept}(t,r)
\implies
\left(
\bigwedge_{c\in C_t}
\operatorname{ValidPass}(c,r)
\right)
\land
\neg\operatorname{UnresolvedFailure}(r).
\]

Independent passing evidence should not make contradictory evidence disappear.
1.7. Ledger persistence
- [ ] Preserve the existing lightweight TypeScript and JSON foundation.
- [ ] Introduce an explicit ledger schema version.
- [ ] Implement migrations from the current version-1 schema.
- [ ] Validate persisted data on load.
- [ ] Reject or quarantine corrupted ledgers.
- [ ] Make journal events structured and replayable.
- [ ] Assign unique event IDs.
- [ ] Make repeated completion events idempotent.
- [ ] Repair the crash-consistency gap between state replacement and journal append.
- [ ] Implement checkpointing and recovery.
- [ ] Detect incompatible concurrent ledger writers.
- [ ] Add an interprocess lock if multiple processes may modify the same state.
- [ ] Recover orphaned worker and task records after restart.
- [ ] Add explicit recovery tests.
- [ ] Keep historical transcripts outside the main ledger.
- [ ] Bound or archive accumulated historical records.
Do not migrate to PostgreSQL or introduce a distributed event system for this phase. The current workload does not justify that infrastructure. SQLite is an optional later improvement if transactional persistence becomes difficult to maintain with JSON.
Phase 2 — Control-plane automation
This is likely the phase with the largest immediate efficiency improvement.

The live parallel-features benchmark spent most of its time on root-level planning, coordination, inspection, and acceptance. The objective is to eliminate inference turns that perform administrative work.
2.1. Redesign the model-facing API
Currently, Terra interacts with low-level ledger operations:
ledger(add)
ledger(set)
ledger(evidence)
ledger(accept)
delegate(...)


Replace the primary workflow with higher-level operations.
Operation	Responsibility
plan	Submit or revise a structured execution plan
execute	Start automatic execution
status	Return compact project state
inspect	Retrieve specific tasks, revisions or evidence
resolve	Resolve a consequential decision or exception
finalize	Adjudicate completed work
cancel	Stop selected tasks or the project

Implementation checklist:
- [ ] Introduce a versioned structured plan schema.
- [ ] Register tasks, dependencies, scopes and criteria in one transaction.
- [ ] Generate execution assignments directly from task records.
- [ ] Avoid asking Terra to restate task information during dispatch.
- [ ] Support atomic plan amendments.
- [ ] Validate an entire plan before execution.
- [ ] Return all plan validation errors together.
- [ ] Provide compact machine-readable operation results.
- [ ] Keep low-level ledger operations available for debugging, not routine execution.
- [ ] Remove unrestricted manual state manipulation from the normal workflow.
- [ ] Expose actionable recovery operations instead of generic errors.
- [ ] Support a preview of the execution plan when necessary.
- [ ] Allow users to explicitly request particular roles or execution strategies.
2.2. Automatic execution bookkeeping
- [ ] Automatically register dispatches.
- [ ] Automatically acquire execution resources.
- [ ] Automatically start eligible attempts.
- [ ] Automatically record worker completion.
- [ ] Automatically capture candidate revisions.
- [ ] Automatically release resources.
- [ ] Automatically update task readiness.
- [ ] Automatically collect usage metrics.
- [ ] Automatically initiate configured verification.
- [ ] Automatically ingest verifier results.
- [ ] Automatically identify acceptance gaps.
- [ ] Automatically flag contradictory evidence.
- [ ] Automatically invalidate stale candidates.
- [ ] Automatically determine whether the execution plan is complete.
- [ ] Combine logically related state changes into atomic transactions.
- [ ] Prevent bookkeeping operations from unnecessarily waking Terra.
2.3. Structured worker results
Workers currently return a compact free-text answer alongside a transcript pointer. Introduce a structured completion protocol:
interface WorkerCompletion {
    dispatchId: string;

    status: "success" | "partial" | "blocked" | "failed";

    summary: string;
    artifacts: ArtifactReference[];
    checks: CheckReference[];

    unresolved: Issue[];
    escalation?: EscalationRequest;
}


- [ ] Define and validate structured completion records.
- [ ] Separate implementation results from conversational explanations.
- [ ] Capture changed-file manifests mechanically.
- [ ] Capture actual executed checks mechanically.
- [ ] Treat worker-reported checks as claims until execution provenance is established.
- [ ] Reject malformed completion records.
- [ ] Allow bounded structured-output repair.
- [ ] Preserve the original worker response in L3.
- [ ] Deliver structured summaries rather than entire responses to Terra.
- [ ] Distinguish infrastructure failure from implementation failure.
- [ ] Distinguish successful subprocess execution from successful task execution.
- [ ] Associate every completion with a unique dispatch ID.
2.4. Policy compilation
The current skills contain extensive instructions that Terra must interpret. Move deterministic rules into TypeScript.
- [ ] Implement the state-transition policy programmatically.
- [ ] Implement verification requirements programmatically.
- [ ] Implement role capability restrictions programmatically.
- [ ] Implement dependency semantics programmatically.
- [ ] Implement retry limits programmatically.
- [ ] Implement escalation eligibility programmatically.
- [ ] Implement worker reuse eligibility programmatically.
- [ ] Implement concurrency restrictions programmatically.
- [ ] Implement budget enforcement programmatically.
- [ ] Implement termination conditions programmatically.
- [ ] Replace lengthy scheduling instructions with compact configuration.
- [ ] Remove duplicated rules between prompts and runtime.
- [ ] Keep qualitative reasoning guidance in prompts.
- [ ] Ensure policy documentation accurately describes runtime behavior.
The runtime should enforce hard rules. The model should reason about exceptions and decisions that cannot be reduced to deterministic rules.
Phase 3 — Asynchronous scheduler
3.1. Event-driven execution
Currently, delegate() uses Promise.all(), which blocks the calling Terra session until an entire batch finishes.

Replace this with asynchronous dispatch and an event-driven execution loop.
Task C begins immediately after Task A completes, without waiting for Task B or requiring another Terra decision.
- [ ] Separate worker submission from worker waiting.
- [ ] Return dispatch handles immediately.
- [ ] Introduce a persistent execution queue.
- [ ] Introduce worker-completion events.
- [ ] Implement waitAny semantics.
- [ ] Implement waitAll semantics.
- [ ] Implement event polling without additional inference.
- [ ] Wake the scheduler on relevant state changes.
- [ ] Automatically refill vacant execution slots.
- [ ] Schedule newly unlocked tasks immediately.
- [ ] Allow Terra to continue independent work during delegation where Pi integration permits.
- [ ] Batch notifications rather than waking Terra for every event.
- [ ] Support long-running execution sessions.
- [ ] Ensure correct behavior when multiple workers complete simultaneously.
- [ ] Persist enough state to recover the execution queue.
3.2. Dependency-aware scheduling
- [ ] Construct a dependency DAG from the execution plan.
- [ ] Maintain a ready-task priority queue.
- [ ] Calculate estimated critical-path lengths.
- [ ] Estimate task durations by role and task class.
- [ ] Prioritize tasks that unlock downstream work.
- [ ] Prioritize required work over optional work.
- [ ] Incorporate user-specified task priorities.
- [ ] Consider verification dependencies in scheduling.
- [ ] Incorporate artifact publication into readiness checks.
- [ ] Avoid scheduling work against invalidated inputs.
- [ ] Detect resource-constrained deadlocks.
- [ ] Detect scheduler starvation.
- [ ] Dynamically reprioritize after failures and replanning.
- [ ] Avoid parallel execution when coordination costs outweigh the benefit.
- [ ] Support controlled speculative execution as a later extension.
3.3. Resource management
- [ ] Replace the current basic semaphore with a proper cancellable execution queue.
- [ ] Reserve concurrency slots only when execution can actually begin.
- [ ] Distinguish queued workers from active workers.
- [ ] Correctly handle changes to concurrency limits.
- [ ] Support per-provider concurrency limits.
- [ ] Support per-model concurrency limits.
- [ ] Support per-resource concurrency limits.
- [ ] Support rate-limit-aware dispatch.
- [ ] Implement backpressure.
- [ ] Support execution priorities.
- [ ] Bound queued work.
- [ ] Cancel queued work without launching a subprocess.
- [ ] Record queue wait time separately from execution time.

Phase 4 — Economic routing and optimization
This is the part that could make Orchestrator significantly more interesting than a conventional multi-agent framework.

Most systems focus on assigning agents. Orchestrator should focus on whether assigning an agent is economically justified.
4.1. Routing gate
Before constructing a substantial task ledger, select among execution strategies.
User request

Routing gate
Complexity, uncertainty, independence, risk, economics
Direct Terra
Small or tightly coupled tasks

Single Luna
Routine bounded execution

Sol consultation
High-value difficult reasoning

Full orchestration
Substantial separable workflows



- [ ] Implement a direct-execution fast path.
- [ ] Skip full ledger initialization for trivial tasks.
- [ ] Implement a lightweight single-worker execution path.
- [ ] Implement a consultation-only path.
- [ ] Implement a full orchestration path.
- [ ] Define task complexity features.
- [ ] Define task decomposability features.
- [ ] Estimate coordination overhead.
- [ ] Estimate verification overhead.
- [ ] Estimate expected worker success probability.
- [ ] Estimate expected root success probability.
- [ ] Account for task risk.
- [ ] Account for available parallelism.
- [ ] Use deterministic heuristics for obvious routes.
- [ ] Invoke Luna Light only when routing uncertainty justifies another model call.
- [ ] Allow Terra to override the route with a recorded rationale.
- [ ] Allow users to explicitly force direct execution or orchestration.
- [ ] Record routing decisions for later evaluation.
- [ ] Detect unnecessarily elaborate execution plans.
- [ ] Avoid decomposing tasks merely because they contain multiple components.
4.2. Cost model
Define the expected cost of an execution strategy:
\[
\widehat J(\pi)=
\widehat C_{\mathrm{planning}}
+\widehat C_{\mathrm{execution}}
+\widehat C_{\mathrm{verification}}
+\widehat C_{\mathrm{recovery}}
+\lambda\widehat T_\pi.
\]

The estimates should include uncertainty and probability of failure.
- [ ] Implement configurable \(\lambda\), preserving the existing default.
- [ ] Normalize time and monetary units consistently.
- [ ] Record input, output, cache-read and cache-write tokens separately.
- [ ] Support model-specific pricing.
- [ ] Represent unknown monetary cost as unknown, not zero.
- [ ] Support subscription-based usage accounting separately from API pricing.
- [ ] Record reasoning-token usage where available.
- [ ] Estimate context-dependent inference costs.
- [ ] Estimate expected model latency.
- [ ] Estimate process startup costs.
- [ ] Estimate coordination costs.
- [ ] Estimate expected retry and escalation costs.
- [ ] Estimate critical-path execution time.
- [ ] Support alternative model configurations.
- [ ] Maintain empirical cost and latency profiles.
- [ ] Record estimated versus actual costs.
- [ ] Calibrate estimates using historical runs.
- [ ] Incorporate uncertainty into route selection.
4.3. Delegation profitability
Before delegating, estimate
\[
\Delta J=
\widehat J_{\mathrm{delegate}}
-\widehat J_{\mathrm{direct}}.
\]

Delegation is economically attractive when \(\Delta J<0\), subject to correctness and risk constraints.
Delegation profitability simulator
Illustrative estimates, not live benchmark measurements.Direct execution time
30s



Parallel worker critical path
18s



Orchestration overhead
12s



Direct inference cost ($)

Delegated inference cost ($)


Time valuation (λ per minute)
$0.05




Direct J$0.0450

Delegated J$0.0400


Delegate
Maximum economically justified overhead: 18.0 seconds.
- [ ] Compare direct and delegated execution estimates.
- [ ] Include expected verification costs in the comparison.
- [ ] Include expected quality differences.
- [ ] Reject delegation with negligible expected benefit unless reliability improves.
- [ ] Select task granularity according to expected coordination costs.
- [ ] Combine excessively small tasks into larger assignments.
- [ ] Split tasks when the predicted parallelism benefit is substantial.
- [ ] Choose the cheapest adequate worker model.
- [ ] Choose thinking effort separately from model identity.
- [ ] Escalate only when expected improvement justifies additional expenditure.
- [ ] Recalculate economics after failed attempts.
- [ ] Prevent sunk costs from influencing forward-looking routing decisions.
4.4. Constraints and termination economics
- [ ] Support optional user-defined monetary budgets.
- [ ] Support optional time budgets.
- [ ] Support optional token budgets.
- [ ] Maintain an estimate of remaining required work.
- [ ] Reserve sufficient budget for final verification.
- [ ] Prevent optional tasks from exhausting required-task budgets.
- [ ] Define behavior when a budget is exhausted.
- [ ] Allow users to configure quality-first or cost-first modes.
- [ ] Respect explicit model and permission restrictions.
- [ ] Stop retries with negative expected value.
- [ ] Report incomplete work transparently when further execution is not justified.
Budget constraints should remain optional. They should not replace Orchestrator's original objective function.
