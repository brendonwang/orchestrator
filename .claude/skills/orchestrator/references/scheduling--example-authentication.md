### Example: authentication

- Under-decomposed: one task, "implement authentication". Large context, limited independent work and expensive failure recovery for a substantial full-stack change.
- Well-decomposed: shared contract; backend; frontend; independent acceptance tests; integration. Set the contract first (Terra may do this directly if cheap). Backend, frontend and test work can overlap using the contract, disjoint writes and explicit assumptions; actual integration must pass before acceptance. Each task has an independently checkable output.
- Over-decomposed: separate tasks for login, logout, password hashing, token creation, token parsing, form inputs, submit button, error message and cookie configuration. For a typical small feature, these share context and contracts; bundle cohesive backend/frontend work rather than paying nine handoffs. Split one of them only if its complexity, risk, independent acceptance or reduced recovery cost materially justifies it.

These are illustrative alternatives, not prescribed task counts: a one-file login fix may be a single routine Luna task; a large authentication migration may need additional independently verifiable tasks.

