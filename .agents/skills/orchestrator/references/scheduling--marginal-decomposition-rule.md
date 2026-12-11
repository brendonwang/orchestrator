### Marginal decomposition rule

Compare feasible combined and split plans satisfying identical required acceptance, verification, user constraints, permissions and native limits. Use `J = E[C + lambda*T]`, where `C` is total resource cost and `T` is project elapsed time. Split only when `Delta J = J_split - J_combined` is materially negative. Qualitative comparisons suffice; do not invent prices, probabilities or time estimates. If the advantage is marginal or unclear, prefer the simpler combined plan unless independence is required for correctness or verification.

| Benefit of splitting | Cost of splitting |
|---|---|
| Smaller relevant context, less exploration and easier acceptance | Repeated context loading and lost implicit knowledge |
| Independent outputs and distinct writes | Handoffs, contract definition, coordination and conflicts |
| Real concurrency on the critical path, including independent research/tests | Queueing, contention, synchronization and integration |
| Localized failures, retries and recovery | Cross-boundary defects and rework |

Evaluate project-level effects with actual available capacity, dependency slack and worker affinity. Parallelism that does not shorten completion or reduce expected cost is not itself a benefit. With `lambda=0`, do not pay a premium solely for speed. Compare the smallest useful split with the combined alternative; do not enumerate every possible partition.

