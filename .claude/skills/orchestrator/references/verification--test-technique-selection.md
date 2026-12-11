## 4. Test technique selection

- Pure functions and parsers: exact expected outputs, invalid and boundary partitions, Unicode/empty/null/extreme cases where valid, deterministic combinatorial loops and property-based generation.
- Algorithms: independently written brute-force oracle, small exhaustive cases, seeded differential tests, minimized counterexamples, and max-size adversarial cases with justified complexity checks. A passing finite test is not a proof of asymptotic or universal correctness.
- Interfaces: full schemas, fields and semantics, invalid/missing/duplicate values, authorization and forbidden side effects, version compatibility and cross-component integration.
- Persistence and recovery: real isolated filesystem/database; roundtrip full relevant fields; corrupted input, interrupted operations/failed dependencies, restart, concurrency when relevant. A successful backup read is not proof of all crash safety.
- UI/runtime: real representative rendering and user interactions; verify observable state and layout invariants across meaningful dimensions, not just source strings. Use stable local fixtures, assert actual outputs. For unsupported target platform, disclose what is unverified.
- Distributed/concurrent systems: interleavings, duplicate/stale events, timeouts, disconnects, retry/idempotency, cleanup and failure recovery. Prefer bounded condition waits, injected clocks/events where practical, over arbitrary sleeps. Include teardown in finally/fixture cleanup.
- Research/ML: explicit hypotheses, train/validation/test separation, leakage checks, deterministic splits/seeds/configs, baseline and comparable metrics, error bars/repeats when warranted. Verify claimed conclusions against evidence, not a single cherry-picked run.

