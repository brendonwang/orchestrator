## Worker result (usually 60-150 tokens, expand for material risk)

```
T07 / attempt / phase / revision / event | PASS / FAIL / PARTIAL / BLOCKED / NOT_RUN
Completion submission or checkpoint/blocker; deliverable / exact artifact location
Acceptance: criterion/revision -> bound evidence ID or inline binding -> result/pointer; pending checks; design provenance/actual verifier when required
Contract/decision changes, unverified behavior or blocker (if any)
Tracked artifact publications and consumed versions (if any; deltas only)
Next action / new task proposal (if needed)
```

A completion submission requests SUBMITTED; PASS describes evidence, not authority to mark DONE. Distinguish remaining implementation from pending acceptance checks; record required independent verifier/approvals and unresolved checks. Verification results identify the actual tested implementation/conditions and criteria checked; report any material changes since the run, including internal implementation changes; never claim task acceptance on Terra's behalf. If failure, include exact failure signature, independent attempts and why they failed, minimal reproduction, and the remaining question. Avoid pasting full logs; preserve originals in permitted artifacts. Scouts return findings with paths/symbols/sources and proposed tasks, not speculative conclusions. Independent reviewers report actual findings, severity and evidence, not style-only critique.

In v1.0.7 use one authoritative receipt per phase. Prefer native final delivery when timely and evidence-bearing; do not send an equivalent explicit completion message. If early publication, blocker, invalidation, checkpoint, decision or unavailable final delivery requires a message, send it promptly; final references the same receipt identity/pointer and includes only changed state or new required evidence. Identify task/attempt/assignment phase/revision/event and sender; identical substantive payload is duplicate, conflicting or changed evidence is not. Keep actual terminal/liveness status separate from content deduplication; preserve conflicting evidence and stale history, block affected gates until reconciled. Batch already-visible deltas and useful ready dispatch without delaying a critical unlock. No ACK, routine progress, duplicate status request, or broad re-review. See `control-plane.md` only for exceptional cases. Native completion notification is not an acceptance receipt.

