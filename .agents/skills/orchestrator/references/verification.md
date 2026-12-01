# Test design and verification

Optimize confidence in required behavior per unit of cost, not number of assertions or percentage coverage. Never replace an actual acceptance requirement with a weak proxy just because it is cheaper.

## 1. Risk and ownership

| Risk | Default workflow |
|---|---|
| Trivial | Cheap syntax/static/sanity check appropriate to the change. |
| Routine | Assigned Luna derives tests before implementation; confirm meaningful failure where practical, implement, rerun, refactor. |
| Substantial | Fresh Luna independently designs specification-derived acceptance tests concurrently with implementation; use disjoint test paths. Integrate real components as required. |
| High/critical | Independent test design and verification, relevant adversarial cases, invariants, real-runtime checks, targeted mutation/differential/stress/failure-recovery checks where justified. |

Increase depth for shared interfaces, persistence, concurrency, security/permissions, destructive or irreversible behavior, hard correctness/complexity, past regressions, and large downstream impact. Test design independence means separate context and no implementor's reasoning before deriving expected behavior where feasible. For required independent verification use a fresh designated Luna separate from the implementation author; an author reviewing its own work is self-verification. Independent test design and actual independent verification are distinct obligations; preserve the assigned risk requirements. Reuse existing adequate independent tests. Bug fixes should reproduce the reported failure before fixing it; document if reproduction is impossible. Do not require a second model for every routine task.

## 2. Specification-first method

1. Extract observable requirements, invariants, error semantics, scope, input partitions, constraints, and actual runtime boundary. List acceptance criteria before implementation; do not silently add user requirements.
2. Think of plausible defects (off-by-one, wrong domain, dropped field, stale state, partial failure, race, ignored authorization, bypassed real component). Choose cases that distinguish these from correct behavior.
3. Build an independent oracle: expected exact outputs from the specification, a simpler reference, exhaustive enumeration for small inputs, invariants/metamorphic properties, or known-good fixtures. Avoid copying the target algorithm into the oracle. If outputs are nondeterministic, define measurable tolerances and seeded or controlled conditions.
4. Select the cheapest sufficient evidence boundary. Cover relevant normal/boundary/invalid inputs, complete output contract, exceptional states and state transitions. Verify negative outcomes and forbidden side effects explicitly, not just a success return code.
5. Run tests against missing/incorrect behavior before implementation if feasible; ensure failure is for the intended reason rather than a syntax/setup error. For already correct existing behavior, use a known defect or targeted mutation if needed. Implement, rerun, and keep regression checks green. Independent test designer may finish concurrently; integrator then runs the accepted suite against actual code.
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

Apply the same risk/independence and evidence-boundary rules to early tracked artifact acceptance, scoped to its declared use. An accepted interface/schema is not proof of working integration or producer-task completion. Record exact consumed versions and revalidate affected evidence after invalidation or incompatible updates (see the artifact section of `protocol.md`).

Implementor may change its own local tests if correcting a demonstrable error; never weaken assertions or delete failures to obtain green. Shared acceptance criteria and independently authored tests have a designated owner. Implementor proposes correction with specification evidence; independent owner or Terra validates and authorizes before modification, record rationale/version. The user alone authorizes reduced requirements. Prevent racing writes and preserve baseline evidence. Verification is complete only when required criteria have actual evidence at the right boundary. An integration task rechecks all affected contracts and cross-component behavior; task-local success is insufficient. Submit evidence against the exact implementation revision and criterion; Terra adjudicates acceptance without routinely rerunning tests. An implementation submission enters SUBMITTED, with VERIFYING used during additional active acceptance checks. Only root Terra marks DONE or reopens it, after considering required independent verification, valid dependencies and approvals (see task lifecycle in `protocol.md`). Missing or failed required evidence never becomes PASS by supervisor opinion. A subsequent change to the submitted revision requires affected evidence to be revalidated.

```
Criterion | required boundary | command/observation | PASS/FAIL/NOT_RUN/PARTIAL | evidence path
...
Plausible defects checked (actual tests or clearly labeled analysis)
Independent reviewer/test owner (if actually used)
Unverified requirements / reason / next check
```

Report passing tests only if actually executed. Distinguish static review, predicted detection and executed mutation testing. Do not fabricate coverage, costs, or runtime observations. Stop redundant verification once evidence is adequate; increase depth when defects would be expensive or consequential. Route unresolved failures through the escalation pipeline.
