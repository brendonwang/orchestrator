# Control-plane efficiency (v1.0.7)

Read only the matching section when a receipt conflict, batching exception, targeted review or context recovery requires a decision. Core already defines ordinary operation; this file is not routine preload. All previous risk, evidence, scope and acceptance obligations still apply.

## Receipt identity and delivery

Use one logical receipt keyed by current task, attempt, assignment/phase, revision, and event kind, with sender/owner and actual evidence identity. Use native final delivery as authoritative if it carries the receipt at the required time. If a host only delivers a notification, retrieve the actual result once when required. If a native final cannot carry evidence or a consumer needs a still-running producer's artifact, send a material message promptly; reference it in final (same receipt identity and pointer, no repeated narrative). A new result or correction needs a distinct revision or explicit supersession with evidence. Do not rely on filenames, prose similarity or final status as proof of sameness. A later native stopped/finished status may still matter for resource transfer even when its content is duplicate.

- Identical content and binding from the same authorized assignment: no repeated acceptance, dispatch or acknowledgment; reconcile any changed native state independently.
- Stale attempt/revision: preserve historical observation, never use it to unlock a current gate.
- Same identity, different evidence/result/authority: keep both, suspend affected gates, reconcile actual evidence and ownership; do not silently choose one or discard the new information.
- Early artifact, material blocker, invalidation, checkpoint that changes safe continuation, user input or changed authorization: notify immediately as supported; do not delay to optimize calls.
- Missing terminal receipt: request/retrieve only missing evidence once as needed. No completion or acceptance inference from a stopped thread. No mid-turn messaging required on hosts without it; checkpoint safely at the next supported return.

## Decision batches and ownership

At a material event, read only affected L2 records; reconcile all already visible changes; identify new hard gates, accept eligible candidates, choose scope changes and release useful ready work in the same pass. Batch native dispatch if exposed; otherwise consecutive calls with no intermediate planning messages where possible. Don't hold a ready task while waiting for unrelated receipts. If the host serializes tool calls/model turns, count actual calls rather than claiming atomic batching. Don't merge conflicting write scopes or break independent design/verification just to batch. Native cancellation/timeout is not safe transfer. A material change during acceptance invalidates affected uses under Protocol.

Use a compact assignment with task/attempt/phase, goal, pins and dependency gate, write scope/authority, criteria/roles, relevant heading paths and stop condition. Existing records can supply unchanged facts when accessible. Specify exact owner and scope of A/B operational changes; never infer permissions from an omitted field. For ordinary local fixes, worker handles implementation/debugging/checks and reports only the resulting bound evidence. Avoid separate root acknowledgments, status inventories and follow-up microtasks.

## Targeted evidence and context

Start from the bound acceptance result and explicit remaining risks. If there is a consequential uncertainty (e.g. integer overflow), ask the designated verifier or owner for a minimal reproducer and relevant candidate path/symbol/line plus the exact result. Use a bounded file read/diff when root inspection is warranted. Broaden only if the evidence cannot establish required coverage or applicability. A large code review, raw log or entire file is not a default acceptance step. For high-risk or uncertain changed candidates require fresh affected independent checks as in Verification. Do not outsource root authority or create extra agents solely to avoid a short necessary inspection.

Keep original observations at accessible pointers; retain criterion/subject/input/method/conditions/result/provenance and applicable risks in L2. Keep L1 actionable and reconcile once per event batch. A compact receipt is not itself proof of a missing binding; read the referenced observation selectively. Do not repeatedly summarize summaries. Host-injected prompt, tool definitions and previous context may dominate tokens; no guaranteed token cap or physical truncation. See Protocol context/compaction for restoration and required retention.

## Example

Implementation I/a1/implement/r1 finishes; native final contains `I/a1/implement/r1 SUBMIT | candidate C1 | E1..E4 PASS self-checks | independent gate V pending`. Terra reconciles once. Independent V/a1/verify/r1 runs the preassigned tests after the relevant accepted artifact gate; final contains the bound independent results. If I must publish C1 before finishing, send one ARTIFACT event with its publication evidence and later a distinct completion receipt only for the final phase/changed state. Duplicate status text does not cause duplicate task dispatch. If V finds a new defect, report exact failing criterion and candidate promptly; I resolves within scope; V rechecks affected bindings. Root alone accepts when all current required criteria are satisfied. This example does not prescribe a fixed number of agents or bypass hard gates.
