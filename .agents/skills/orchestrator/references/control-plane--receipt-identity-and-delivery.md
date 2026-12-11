## Receipt identity and delivery

Use one logical receipt keyed by current task, attempt, assignment/phase, revision, and event kind, with sender/owner and actual evidence identity. Use native final delivery as authoritative if it carries the receipt at the required time. If a host only delivers a notification, retrieve the actual result once when required. If a native final cannot carry evidence or a consumer needs a still-running producer's artifact, send a material message promptly; reference it in final (same receipt identity and pointer, no repeated narrative). A new result or correction needs a distinct revision or explicit supersession with evidence. Do not rely on filenames, prose similarity or final status as proof of sameness. A later native stopped/finished status may still matter for resource transfer even when its content is duplicate.

- Identical content and binding from the same authorized assignment: no repeated acceptance, dispatch or acknowledgment; reconcile any changed native state independently.
- Stale attempt/revision: preserve historical observation, never use it to unlock a current gate.
- Same identity, different evidence/result/authority: keep both, suspend affected gates, reconcile actual evidence and ownership; do not silently choose one or discard the new information.
- Early artifact, material blocker, invalidation, checkpoint that changes safe continuation, user input or changed authorization: notify immediately as supported; do not delay to optimize calls.
- Missing terminal receipt: request/retrieve only missing evidence once as needed. No completion or acceptance inference from a stopped thread. No mid-turn messaging required on hosts without it; checkpoint safely at the next supported return.

