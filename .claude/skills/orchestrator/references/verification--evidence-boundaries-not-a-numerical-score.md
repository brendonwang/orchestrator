## 3. Evidence boundaries (not a numerical score)

| Tier | Evidence | Limitation |
|---|---|---|
| E0 | Syntax, lint, structural/source checks | Does not establish behavior or reachability. |
| E1 | Unit tests with meaningful assertions | Proves only tested component contract. |
| E2 | Simulated integration with mocks/spies | Validates application requests/logic, not external runtime. |
| E3 | Real component integration with controlled fixtures | Validates actual runtime under representative controlled conditions. |
| E4 | End-to-end acceptance in relevant environment | Establishes observed user behavior for tested conditions, not universal correctness. |

Select evidence per requirement, not a fixed tier for every test. More E0/E1 assertions cannot replace E3/E4 when the claim depends on platform, actual networking, browser rendering, persistent profiles, database transaction semantics or device behavior. Prefer real components with local fixtures, temporary files/databases, and isolated test profiles over an entirely mocked environment or flaky production services. Keep production credentials, data, and destructive actions out of tests. Never bypass authorization to run a test. If the relevant runtime is unavailable, run what is possible and mark the missing requirement NOT_RUN/PARTIAL, not PASS.

