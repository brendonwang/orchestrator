## 1. Risk and ownership

Distinguish three responsibilities. The **test designer** derives the expected behavior and meaningful checks from the specification. The **verifier** actually runs the required checks (or performs the required analysis), interprets observed evidence, and reports gaps/results. The **acceptor** adjudicates whether that evidence satisfies the acceptance contract; only root Terra marks a task DONE or reopens it. Tool execution is not a separate agent role.

| Risk | Default test designer | Default execution/verification | Task acceptance | Method |
|---|---|---|---|---|
| Trivial | Implementor | Implementor | Root Terra | Cheap syntax/static/sanity checks appropriate to the change. |
| Routine | Implementor | Implementor | Root Terra | Derive tests first, meaningful red when practical, implement, rerun/refactor. |
| Substantial | Independent Luna | Integrator or designated Luna | Root Terra | Specification-derived acceptance tests in parallel, disjoint writes; actual integration as required. |
| High-risk / critical | Independent Luna | Independent designated Luna | Root Terra | Independently run and evaluate required checks; relevant adversarial, invariant, real-runtime and targeted mutation/differential/stress/recovery checks where justified. |

Assign risk and applicable roles before implementation. Increase depth for shared interfaces, persistence, concurrency, security/permissions, destructive or irreversible behavior, hard correctness/complexity, past regressions, and large downstream impact. If risk rises, revise the affected role/verification gates before continuing or accepting; do not silently downgrade risk to reuse cheap evidence. Apply the stricter requirement wherever criteria differ in risk. Record any justified stricter role requirement or user constraint; missing required independence is a gap, not PASS.

