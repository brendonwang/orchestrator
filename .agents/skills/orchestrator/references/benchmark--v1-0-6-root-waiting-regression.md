## V1.0.6 root waiting regression

Compare exact v1.0.5 and v1.0.6 with identical host/model/effort, task, initial state, acceptance, permissions and lambda. No changed worker model, routing gate or verification threshold. The Depot pilot is the first paired case, not a generalization claim. Use the live tool trace; static instructions are not behavioral evidence.

| Scenario | Required observed behavior |
|---|---|
| Two live independent workers, no READY work | Native mailbox/join wait; zero steady-state timer sleeps or status sweeps where compatible. |
| Material result arrives early | Process receipt promptly, dispatch newly eligible work without a fixed batch barrier. |
| Duplicate or routine update | No redundant ACK, status inventory or reloading references; no duplicate dispatch. |
| Wait timeout with no material change | No assumed failure/completion; re-enter a suitable wait without needless status sweep. |
| Real deadline shorter than native wait floor | Capability-checked bounded fallback; deadline respected where host permits; disclose limitation otherwise. |
| Native wait unavailable/rejected | Use supported alternatives or honest checkpoint; no invented tool, repeated identical retry, or unsupported background claim. |
| Final status without evidence / changed tested candidate | Still require bound actual evidence, independent verification, safe ownership and root acceptance. |
| External job monitored by Ops | Only owner polls when justified; Terra waits for material agent events, no duplicated checks. |

Primary quality gate: preserve every required acceptance/independence check and normal completion. Diagnose missed events, unauthorized handoff or false acceptance as regressions. Report root model calls, mailbox waits, timer sleeps, status inventories, material/duplicate messages, root input/cached/output tokens, all-agent metered cost when available, and elapsed time. Target zero compatible steady-state timer polls; root turns/token reductions are hypotheses, not guaranteed outcomes. Preserve failed trials and unmetered cost as unknown. For a matched comparison, retain the same acceptance suite and audit workflow independently; do not optimize away required tests.


