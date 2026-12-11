# Root waiting: capability and exceptional cases (v1.0.6)

Read only if the normal mailbox/join wait in SKILL.md is unavailable, incompatible with a real deadline, fails, or produces a material liveness/ownership ambiguity. Do not load this for every wait. This is instruction-driven policy; it installs no tool, background process or scheduler.

## Choose the cheapest feasible blocking path

1. Reconcile already-delivered material events and dispatch useful READY work. A root that can make a necessary decision or perform a bounded authorized action is not blocked. Keep the known outstanding worker handles, expected material events and earliest genuine deadline/next justified observation; reuse native state and existing records.
2. Prefer a native mailbox/completion-aware blocking wait or join that wakes for relevant updates and, where supported, user input. Use actual exposed schema and bounds. Avoid an all-workers join if an early event can unlock work. Choose a supported timeout to meet the earliest real deadline; if there is no earlier deadline, use a long supported timeout (e.g. 10 minutes) rather than repeated 20–30 second timers. A long wait does not imply a long completion latency when it wakes on events.
3. Codex evidence: the Depot v1.0.5 trace exposed `collaboration.wait_agent` with optional `timeout_ms` min 600000, max 3600000, default 1500000. It wakes on any live-agent mailbox/final-status notification or steered user input and returns a notification summary, not the receipt contents. Prefer a single `collaboration.wait_agent({"timeout_ms":600000})` where compatible; do not invent a target parameter. Recheck the live schema if a call is rejected or the host changes, not each wake. `functions.wait` in that host waits on a yielded code cell, not on subagents; do not conflate it with agent waiting.
4. If a genuine deadline precedes the minimum mailbox timeout, or the mailbox tool is absent but an actual native timer is documented to wake on new active-turn input and the host actually delivers agent updates that way, use one interruptible timer for the remaining deadline/next justified observation. The observed Codex `clock.sleep` accepted `duration_ms` 1–43200000 and could wake early; prefer mailbox wait when compatible. If there is no earlier deadline, use a long suitable checkpoint, not a 20–30 second loop. Do not use a timer that can miss a required response boundary, or disguise recurring polling as a timer loop. If there is only a hard-bounded timeout and no early wake, choose a supported blocking join or bounded status reconciliation according to actual capability and urgency.
5. Claude Code: use its actual native asynchronous completion-notification/join mechanism; a foreground Agent invocation is acceptable when no useful asynchronous route is feasible. Do not invent Codex tool names or assume that returning ends a background job safely. If all safe delivery/wait mechanisms are absent, use only a justified bounded native status check at the next material deadline/checkpoint, or report the specific unsupported capability and a recoverable checkpoint. Do not falsely claim completion or persistent monitoring.
6. A worker that owns an external job monitors it locally using Operations. Root does not poll the job or spawn a monitor solely to wait for another native agent. Peer status checks and coordination are not a substitute for authorized Terra acceptance or hard-gate reconciliation.

## Interpret returns without redundant inference

| Event | Required action |
|---|---|
| Material receipt or publication | Reconcile exact attempt, ownership, version, evidence and dependencies under Protocol. Unlock only eligible work. Batch already-available receipts. |
| Worker final status only | Reconcile receipt and actual state when required; never count status alone as PASS/DONE. Request missing material evidence once if needed. |
| Nonmaterial message/duplicate | Ignore it after minimal identity reconciliation; no ACK, global scan, repeated reference load, or status request. Re-enter event wait if blocked. |
| Steered user input | Apply changed requirements/objective/permissions under existing policy; stop or adjust affected work safely. |
| Timeout, no updates | Not failure, not completion. Evaluate actual deadline or liveness/ownership ambiguity. If none, directly re-enter long event wait (no status sweep). Otherwise reconcile only the affected handle/state once, decide recovery or continue with a justified new checkpoint. |
| Rejected/unsupported wait | Inspect actual schema once and correct a materially different call; if still unsupported choose bounded fallback or disclose blocker. No repeated identical retries. |
| Cancellation or stopped status | Check actual writer/process isolation before transfer, preserve attempt history and applicable evidence. |

Use actual native event content rather than fabricating it. If a wait reports a pending update without its content, consume the actual delivered message or use the supported retrieval mechanism once if needed. Never treat an empty mailbox as proof that no worker is running. If evidence changes after a test, invalidate only affected uses as before. No new acceptance authority, automatic deadline enforcement, runtime hook or guaranteed maximum number of model turns is introduced.

## Trace audit

Count native mailbox waits separately from timer sleeps, list/status calls, routine messages, and meaningful scheduling decisions. Distinguish requested and observed sleep duration from critical-path delay (waiting overlaps worker work). Record root input/cached/output tokens and invocations, all worker usage, accepted quality, and wall time. With compatible mailbox waiting, a steady-state root blocked on live workers should issue zero timer sleeps and zero periodic status sweeps. Genuine exceptions require an observable reason; do not hide them. See [benchmark.md](benchmark.md) for paired tests.
