# Test design and verification

Sections: [Risk and ownership](#1-risk-and-ownership) | [Specification-first method](#2-specification-first-method) | [Evidence boundaries](#3-evidence-boundaries-not-a-numerical-score) | [Techniques](#4-test-technique-selection) | [Anti-patterns](#5-anti-patterns-and-stronger-alternatives) | [Acceptance](#6-protect-acceptance-and-report) | [Evidence binding](#7-evidence-binding-and-freshness).

Optimize confidence in required behavior per unit of cost, not number of assertions or percentage coverage. Never replace an actual acceptance requirement with a weak proxy just because it is cheaper.

## 1. Risk and ownership

Distinguish three responsibilities. The **test designer** derives the expected behavior and meaningful checks from the specification. The **verifier** actually runs the required checks (or performs the required analysis), interprets observed evidence, and reports gaps/results. The **acceptor** adjudicates whether that evidence satisfies the acceptance contract; only root Terra marks a task DONE or reopens it. Tool execution is not a separate agent role.

| Risk | Default test designer | Default execution/verification | Task acceptance | Method |
|---|---|---|---|---|
| Trivial | Implementor | Implementor | Root Terra | Cheap syntax/static/sanity checks appropriate to the change. |
| Routine | Implementor | Implementor | Root Terra | Derive tests first, meaningful red when practical, implement, rerun/refactor. |
| Substantial | Independent Luna | Integrator or designated Luna | Root Terra | Specification-derived acceptance tests in parallel, disjoint writes; actual integration as required. |
| High-risk / critical | Independent Luna | Independent designated Luna | Root Terra | Independently run and evaluate required checks; relevant adversarial, invariant, real-runtime and targeted mutation/differential/stress/recovery checks where justified. |

Assign risk and applicable roles before implementation. Increase depth for shared interfaces, persistence, concurrency, security/permissions, destructive or irreversible behavior, hard correctness/complexity, past regressions, and large downstream impact. If risk rises, revise the affected role/verification gates before continuing or accepting; do not silently downgrade risk to reuse cheap evidence. Apply the stricter requirement wherever criteria differ in risk. Record any justified stricter role requirement or user constraint; missing required independence is a gap, not PASS.

### Independence and role reuse

- Design independence: use a Luna fresh relative to implementation reasoning, derive expected behavior from requirements/interfaces before exposure to the implementation author's rationale where feasible, and protect acceptance tests from unilateral implementor edits. Inspect code afterward when needed to exercise real behavior. Reuse adequate existing independently derived tests when their provenance and current applicability are established; no compulsory duplicate test authorship.
- Verification independence: the designated Luna must be separate from all implementation authors for the subject under review, with context independent of their solution reasoning. It must actually execute/observe the required check and evaluate the evidence for the bound candidate, rather than accept an implementor's PASS, merely read a report, or rely on independent test authorship. Local self-checks remain useful but do not satisfy this obligation. Where a check is analytical rather than executable, independently carry out the required analysis and record its basis.
- The designer and verifier are responsibilities, not necessarily distinct sessions. At substantial risk, prefer the existing integrator or independent test designer as designated verifier when appropriate; an integrator who implemented part of the subject may verify only where independent execution is not required and must label the result non-independent. At high risk, the independently spawned designer may continue as verifier if still independent of implementation, capable of judging the evidence, and no requirement demands a distinct fresh perspective from the test author. Use a fresh separate Luna when the test/oracle itself needs independent challenge, design context is contaminated, or another verification requirement demands it. Record independence limitations and arrange a qualifying check; do not silently substitute self-verification.
- Do not spawn one worker per responsibility by default. A single Luna suffices for trivial/routine work, and root Terra may directly handle bounded low-overhead work under the same rules. Luna Ops may implement and self-verify routine scoped operations and authorized class A/B work; observed external state is required for external actions. QA may run approved checks and collect evidence, but does not replace designated Luna for substantial verification or required independent test design/verification. Treat Ops contributors (including mechanical edits affecting the candidate) as implementation contributors for independence. Risk, acceptance and evidence applicability are unchanged; raise risk on material changes. A substantial task usually needs the implementor and one independent design session, using an eligible existing integrator/designer for execution; high-risk work needs an independent verifier, not necessarily a third session. Reuse adequate snapshot-bound evidence if it meets the current role and risk requirements. Terra reviews compact evidence without routinely rerunning tests. Bug fixes should reproduce the reported failure before fixing it; document if reproduction is impossible.

Record the design owner (or established suite provenance), assigned verifier, actual verifier, applicable independent-design/verification requirements and acceptor by task or criterion group (see protocol). No additional record for every routine local test. Evaluate independence against assignment/contribution history, not role labels or self-assertions; an agent's logical name or a new task ID alone cannot establish independence. Distinguish required checks that remain pending from work that passed.

## 2. Specification-first method

1. Extract observable requirements, invariants, error semantics, scope, input partitions, constraints, and actual runtime boundary. List acceptance criteria before implementation; do not silently add user requirements.
2. Think of plausible defects (off-by-one, wrong domain, dropped field, stale state, partial failure, race, ignored authorization, bypassed real component). Choose cases that distinguish these from correct behavior.
3. Build an independent oracle: expected exact outputs from the specification, a simpler reference, exhaustive enumeration for small inputs, invariants/metamorphic properties, or known-good fixtures. Avoid copying the target algorithm into the oracle. If outputs are nondeterministic, define measurable tolerances and seeded or controlled conditions.
4. Select the cheapest sufficient evidence boundary. Cover relevant normal/boundary/invalid inputs, complete output contract, exceptional states and state transitions. Verify negative outcomes and forbidden side effects explicitly, not just a success return code.
5. Run tests against missing/incorrect behavior before implementation if feasible; ensure failure is for the intended reason rather than a syntax/setup error. For already correct existing behavior, use a known defect or targeted mutation if needed. Implement, rerun, and keep regression checks green. Independent test designer may finish concurrently; the designated verifier runs the accepted suite against actual code, independently of implementation authors when required by section 1.
6. Challenge weak tests. For high-risk logic, run representative known-wrong variants or safe targeted mutations in a disposable copy; verify tests fail for the expected assertion and restore the original. Do not mutate user work in place, run destructive tests against real accounts/data, or imply mutation tests were run when only contemplated.
7. Preserve reproduction commands, seeds, failing inputs, actual output and relevant artifact paths. Add a regression for discovered defects. Report remaining gaps.

## 3. Evidence boundaries (not a numerical score)

| Tier | Evidence | Limitation |
|---|---|---|
| E0 | Syntax, lint, structural/source checks | Does not establish behavior or reachability. |
| E1 | Unit tests with meaningful assertions | Proves only tested component contract. |
| E2 | Simulated integration with mocks/spies | Validates application requests/logic, not external runtime. |
| E3 | Real component integration with controlled fixtures | Validates actual runtime under representative controlled conditions. |
| E4 | End-to-end acceptance in relevant environment | Establishes observed user behavior for tested conditions, not universal correctness. |

Select evidence per requirement, not a fixed tier for every test. More E0/E1 assertions cannot replace E3/E4 when the claim depends on platform, actual networking, browser rendering, persistent profiles, database transaction semantics or device behavior. Prefer real components with local fixtures, temporary files/databases, and isolated test profiles over an entirely mocked environment or flaky production services. Keep production credentials, data, and destructive actions out of tests. Never bypass authorization to run a test. If the relevant runtime is unavailable, run what is possible and mark the missing requirement NOT_RUN/PARTIAL, not PASS.

## 4. Test technique selection

- Pure functions and parsers: exact expected outputs, invalid and boundary partitions, Unicode/empty/null/extreme cases where valid, deterministic combinatorial loops and property-based generation.
- Algorithms: independently written brute-force oracle, small exhaustive cases, seeded differential tests, minimized counterexamples, and max-size adversarial cases with justified complexity checks. A passing finite test is not a proof of asymptotic or universal correctness.
- Interfaces: full schemas, fields and semantics, invalid/missing/duplicate values, authorization and forbidden side effects, version compatibility and cross-component integration.
- Persistence and recovery: real isolated filesystem/database; roundtrip full relevant fields; corrupted input, interrupted operations/failed dependencies, restart, concurrency when relevant. A successful backup read is not proof of all crash safety.
- UI/runtime: real representative rendering and user interactions; verify observable state and layout invariants across meaningful dimensions, not just source strings. Use stable local fixtures, assert actual outputs. For unsupported target platform, disclose what is unverified.
- Distributed/concurrent systems: interleavings, duplicate/stale events, timeouts, disconnects, retry/idempotency, cleanup and failure recovery. Prefer bounded condition waits, injected clocks/events where practical, over arbitrary sleeps. Include teardown in finally/fixture cleanup.
- Research/ML: explicit hypotheses, train/validation/test separation, leakage checks, deterministic splits/seeds/configs, baseline and comparable metrics, error bars/repeats when warranted. Verify claimed conclusions against evidence, not a single cherry-picked run.

## 5. Anti-patterns and stronger alternatives

- Mock has no forbidden method -> spy records calls; assert zero calls. A mock accepting everything cannot prove actual API acceptance.
- Source regex for feature flag or security setting -> enforce structural rule separately; exercise runtime behavior and negative paths before claiming protection.
- Proxy mock returns fixed expected route -> assert configuration at E2, then observe real routing using controlled fixture if authorized and required; label boundaries accurately.
- Check one field of transferred/persisted synthetic record -> assert all contract-relevant fields and exclusions, handling of failures, no unrelated data changes, no secrets in output.
- PNG header-only fixture -> fine for framing only; use valid image and actual decoder/render path for rendering claims.
- Many layout combinations but weak assertions -> verify nonnegative dimensions, bounds, non-overlap and actual interaction/rendering as needed. Test invalid and extreme dimensions.
- Two profiles sequentially set same fixture -> use distinct values, simultaneous access and cross-profile negative checks when proving isolation.
- Fixed sleeps -> wait on observable completion with bounded timeout; verify failed assertions fail the test runner and cleanup occurs on failure.

## 6. Protect acceptance and report

Report compact bound evidence, not a full implementation or raw transcript. Terra checks criteria/provenance/current bindings and requests a targeted excerpt or minimal reproduction only for unresolved consequential evidence; broaden as needed for mandatory coverage. No blanket root source review or extra tests after sufficient current evidence; a material change or newly identified risk still requires affected revalidation. Use the one-authoritative-receipt delivery policy in core.

Apply the same risk/independence and evidence-boundary rules to early tracked artifact acceptance, scoped to its declared use. An accepted interface/schema is not proof of working integration or producer-task completion. Record exact consumed versions and revalidate affected evidence after invalidation or incompatible updates (see the artifact section of `protocol.md`).

Implementor may change its own local tests if correcting a demonstrable error; never weaken assertions or delete failures to obtain green. Shared acceptance criteria and independently authored tests have a designated owner. Implementor proposes correction with specification evidence; independent owner or Terra validates and authorizes before modification, record rationale/version. The user alone authorizes reduced requirements. Prevent racing writes and preserve baseline evidence. Verification is complete only when required criteria have actual evidence at the right boundary. An integration task rechecks all affected contracts and cross-component behavior; task-local success is insufficient. Submit bound evidence against the actual tested implementation snapshot, criterion and relevant conditions (section 7); Terra adjudicates acceptance without routinely rerunning tests. An implementation submission enters SUBMITTED, with VERIFYING used during additional active acceptance checks. Only root Terra marks DONE or reopens it, after considering required independent verification, valid dependencies and approvals (see task lifecycle in `protocol.md`). Missing or failed required evidence never becomes PASS by supervisor opinion. Before publication, task acceptance and final integration/delivery, confirm evidence still applies to the intended candidate, including changes outside tracked interfaces. A material subsequent change requires affected evidence to be revalidated; preserve sufficient unaffected evidence.

```
Criterion/revision | required boundary | bound evidence ID or inline binding | PASS/FAIL/NOT_RUN/PARTIAL | evidence path
...
Plausible defects checked (actual tests or clearly labeled analysis)
Test designer/suite provenance; actual verifier; required independence and limitations (if applicable)
Unverified requirements / reason / next check
```

Report passing tests only if actually executed. Distinguish static review, predicted detection and executed mutation testing. Do not fabricate coverage, costs, or runtime observations. Stop redundant verification once evidence is adequate; increase depth when defects would be expensive or consequential. Route unresolved failures through the escalation pipeline.

## 7. Evidence binding and freshness

Invariant: evidence establishes acceptance only for the implementation and relevant conditions actually observed. A test result and its applicability to a target are separate. Every required acceptance claim (including early artifact publication, proofs, analyses and final integration) must identify its criterion/version, actual tested subject, relevant inputs/conditions, method, observed result and verifier. Use one record per independently reusable observation/criterion; share snapshot/log references across checks. Do not force a separate model turn or permanent record for every local test. If several criteria share a run, cite the common log and subject from each criterion. The observation must actually support each one.

### Capture proportionate to risk

- Routine isolated work: use a known local task/attempt + candidate revision or controlled scope generation, relevant input/condition identities, actual command/observation and result. Use this lightweight identity only when the tested contents and intervening changes are known; a task ID or timestamp alone is not a snapshot. Record explicit absence of relevant inputs/environment factors rather than inventing them. No forced commit/hash for every check.
- Substantial, shared, independently verified, or likely-to-change work: use stable revision(s), immutable snapshot or scoped content manifest/digest where practical. Include relevant implementation helpers, transitive dependencies, build outputs actually exercised, tests/oracles, lockfiles, configuration, fixtures, runtime/platform, flags, seeds or external state as required. A Git HEAD alone omits dirty/untracked/generated content; use the actual tested worktree state or a confirmed isolated clean revision. Do not assume compiled artifacts match source without checking their provenance.
- High-risk or concurrent integration: isolate/pin the tested candidate and relevant environment, or coordinate safe write exclusion for the relevant test interval. Capture identity before execution and confirm stability through completion; a pre/post matching hash alone cannot rule out concurrent change-and-revert. If stability, scope or runtime cannot be established, preserve the observed result but label applicability UNKNOWN and block the affected gate pending sufficient evidence. Never store credentials or raw sensitive configuration; use non-secret identifiers or authorized sanitized fingerprints. Do not hash secrets as a shortcut.

Compact example (illustrative only; identifiers are not real results):

```yaml
schema_version: 1
id: E017
task: T03
attempt: a1
criterion: {id: T03/authenticated-requests, version: '1'}
subject: {'repo:backend': 'rev:S17', 'repo:frontend': 'rev:F4'}
inputs: {auth.contract: '2'}
environment: {'env:node': '22.14.0', 'env:fixture': 'fixture-3'}
method: {'test:integration': 'digest:suite-8', 'config:runner': 'rev:R2'}
command: npm run test:integration
result: PASS
verifier: luna-3
observation: logs/integration-a1.txt#auth
stability: confirmed
coverage: conservative
```

The optional `../assets/evidence.schema.json` defines normalized records for eventual machine ingestion; compact prose/inline equivalent suffices in V1.0.6. Subject/method/environment keys identify stable resource scopes, values identify actual observed snapshots/conditions (e.g. revisions, digests, controlled monotonic generations). Use `unknown` explicitly when identity is missing; never match unknown to unknown for acceptance. Inputs bind logical artifact IDs to exact versions. Empty maps mean no relevant bindings in that category, not unchecked data. `scoped` coverage requires a defensible dependency scope, `conservative` widens uncertain dependency scope (e.g. whole relevant worktree); if coverage cannot be made sufficient, mark `unknown`. Use optional `valid_until` for a justified time-dependent validity limit; otherwise track relevant external state and recheck when necessary. Verify actor identity, test/oracle design provenance and independence from assignment/contribution history, not self-asserted flags. `verifier` identifies the actual observer/evaluator, not a proposed reviewer or test author merely by virtue of authorship. Schema validity alone is not evidence quality, identity or approval.

### Applicability and economical reuse

At each relevant change and before publication/DONE/final acceptance, compare criterion revision, subject scope snapshots, exact inputs, relevant environment/method and required evidence boundary/independence to the intended candidate. VALID means the original sufficient observation applies, STALE means a relevant binding or validity condition has changed, UNKNOWN means applicability is unresolved; these labels are per target. A historical PASS is unchanged even when its applicability is STALE. Never silently overwrite its subject or promote an unrun check. Invalidated artifacts, outdated tests, changed or weakened criteria, missing independence and uncertain freshness cannot satisfy required gates.

If identities match and no relevant uncontrolled mutation/expiry occurred, reuse sufficient evidence without rerunning. If some identity differs, use a narrowly scoped impact check only when it can establish irrelevance or compatibility for the actual criterion and risk; record evidence ID, target bindings, rationale, supporting evidence and authorized adjudicator. This does not create a new executed test or override a required fresh independent/runtime check. Re-run only affected checks if applicability is lost or uncertain; broaden to the relevant integration suite when scope/impact is unclear or high-risk correctness depends on it. Use current real integration inputs; stale/mocked results cannot prove final behavior. Prefer one shared sufficient rerun for multiple affected gates on the same candidate, not repeated supervisor tests. Retain historical evidence for diagnosis; preserve valid evidence for independent unchanged scopes. Terra adjudicates and owns task acceptance/reopening, while authorized Luna may publish routine scoped artifacts under the same binding rules.

Example: T03 integration passed on backend S17/frontend F4 with auth.contract@2. A helper changes backend to S18 without changing the contract. E017 remains a PASS for S17 but is stale/unknown for S18 until impact is established or relevant integration tests rerun. If tests only cover a different demonstrably disjoint component, those results remain applicable. After new evidence, reconcile impacted T03/T01 acceptance, derived artifacts and final integrated delivery; do not rerun all unrelated tests. An accepted immutable schema can still be valid even when database runtime evidence becomes stale.
