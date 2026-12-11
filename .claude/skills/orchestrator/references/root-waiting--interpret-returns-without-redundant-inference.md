## Interpret returns without redundant inference

| Event | Required action |
|---|---|
| Material receipt or publication | Reconcile exact attempt, ownership, version, evidence and dependencies under Protocol. Unlock only eligible work. Batch already-available receipts and useful ready dispatch; do not delay an unlock to gather more. |
| Worker final status only | Reconcile receipt and actual state when required; never count status alone as PASS/DONE. Request missing material evidence once if needed. |
| Nonmaterial message/duplicate | Ignore unchanged duplicate content after checking identity/binding and changed native liveness; preserve conflicting or new evidence; no ACK, global scan, repeated reference load, or status request. Re-enter event wait if blocked. |
| Steered user input | Apply changed requirements/objective/permissions under existing policy; stop or adjust affected work safely. |
| Timeout, no updates | Not failure, not completion. Evaluate actual deadline or liveness/ownership ambiguity. If none, directly re-enter long event wait (no status sweep). Otherwise reconcile only the affected handle/state once, decide recovery or continue with a justified new checkpoint. |
| Rejected/unsupported wait | Inspect actual schema once and correct a materially different call; if still unsupported choose bounded fallback or disclose blocker. No repeated identical retries. |
| Cancellation or stopped status | Check actual writer/process isolation before transfer, preserve attempt history and applicable evidence. |

Use actual native event content rather than fabricating it. If a wait reports a pending update without its content, consume the actual delivered message or use the supported retrieval mechanism once if needed. Never treat an empty mailbox as proof that no worker is running. If evidence changes after a test, invalidate only affected uses as before. No new acceptance authority, automatic deadline enforcement, runtime hook or guaranteed maximum number of model turns is introduced.

