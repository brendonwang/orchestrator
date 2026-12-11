### Planning procedure

1. Identify observable deliverables, required independence, dependencies, shared state and write scopes. Prefer cohesive units that an owner can understand, implement and verify end to end.
2. Consider combining versus splitting at stable interfaces, distinct outputs, independent investigations/tests or costly failure boundaries. Expose material intermediate outputs as artifact gates without splitting cohesive tasks merely to unlock consumers. Bundle tightly coupled operations, sequential edits, tiny changes and work needing substantially identical context.
3. Apply the marginal rule. A separate task needs a distinct deliverable and acceptance criterion, clear inputs/outputs and safe write scope. Do not split merely because a file, function or implementation step exists. Use a bounded scout only if resolving an unknown boundary is likely worth its cost.
4. Stop subdividing when no further feasible split has a material expected benefit. Preserve required independent verification and real integration regardless of granularity; these may require separate owners/tasks even when splitting adds cost. No fixed task count, size or logical depth; native nesting/concurrency limits still apply.
5. Validate the blocking-condition graph for real cycles, missing producers, duplicated goals, hard versus soft dependencies and shared-write conflicts; retain integration gates. When new evidence justifies changing boundaries, update affected scopes/contracts and preserve completed work and attempt history. Do not churn active assignments for speculative gains.

Luna handles necessary local work within scope; propose separately schedulable children to Terra with dependencies, acceptance and a short marginal justification. Terra owns task admission, approves shared writes/contract changes, checks duplication and updates the ledger. Never delegate recursively to escape an attempt limit.

