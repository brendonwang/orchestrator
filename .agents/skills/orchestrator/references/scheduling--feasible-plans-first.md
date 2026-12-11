### Feasible plans first

Minimize `J(pi) = E[C_pi + lambda*T_pi]` over execution policies `pi` that satisfy required acceptance criteria, user constraints, permissions and native limits. Compare only plans delivering the agreed required outcome; a cheaper incomplete, unverified or unauthorized result is not a better solution. Include expected failure recovery and rework in estimates; disclose infeasibility or residual uncertainty instead of silently relaxing requirements. Required verification, safety, correctness and other acceptance obligations are not optional improvements. Do not invent guarantees of success.

