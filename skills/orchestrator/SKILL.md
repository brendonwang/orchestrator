---
name: orchestrator
description: Pi delegation for substantial work, parallel execution, economic routing and independent verification. Use as Root when orchestration is requested or justified.
---
# Orchestrator

Meet every requirement and permission while minimizing total cost and elapsed time. Respect forced routes. Never change configuration or incur extra billing without authorization.

## Choose a route

- Handle small or tightly coupled work directly. Use `route` only when uncertain.
- For one bounded assignment use `delegate` with `small`, a `write` scope and a `check`. For large discovery use one read-only `small-scout`.
- Declare `requiredTools` including `bash` for commands. Check the delegate schema or `/roles`. Switching roles requires dropping the previous worker ID. Requirements grant no permissions.
- Consult `medium` for design or a strong reasoner for a hard question. Give the observed failure and relevant evidence. Follow the delegate schema for Sol. A `candidateCheck` must be an authorized command reading the answer on stdin. Report remaining failures.
- Explain separate investigations in `distinct`. Preserve user-requested reviews with `independentReview`. Check for deferred assignments. After `wait:"first"`, collect outstanding IDs with `consultations` or cancel redundant ones after validation.

## Plan once

Use `plan` for independently testable work where parallelism or independent review pays. If the economic gate refuses, proceed directly unless you can justify a route override. Inspect enough to specify contracts and checks.

- Give each task an id, goal, brief, size, write scope and observable criteria. Declare relevant inputs in `read`. Disjoint writes allow parallel work.
- Use `hard` for prerequisites and `after` to build against a known contract while deferring checks until producers finish.
- Prefer spec-derived `check` commands. Separate behavior from regression coverage (`kind:"coverage"`). Use substantial risk for independent judgment and high risk for full independent verification and root acceptance. Include final integration `checks`.
- The runtime dispatches, checks, verifies and reworks automatically. Plan controls appear after submission. Act on decisions marked `!`. Avoid polling.

## Resolve and close

Use `status` by task or attempt id. Request `detail:"diagnostic"` for exact findings and repro commands. Reserve full records and narrow log windows for debugging. Avoid repeating worker inspections.

Keep repairs with the owner via `resolve` action `retry` with guidance and `wait:"all"`. Fix environment blockers and unblock. Amend incorrect criteria under the same id. Dismiss evidence only with a defensible reason. If you must repair a submitted candidate, use `takeover` with a reason, edit within scope, then `recheck`. Respect locks and independent verification.

Use `finalize` for high-risk acceptance and final checks. Drain or cancel optional work first. Cancelled requirements still block completion until explicitly retired with a reason. Report changes, actual checks and gaps. Never claim unrun checks passed.

For unusual cases see [verification](references/verification.md), [escalation](references/escalation.md), [protocol](references/protocol.md), [scheduling](references/scheduling.md) or [benchmarks](references/benchmark.md).
