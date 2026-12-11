## V1.0.7 control-plane regression

Use identical v1.0.6 and v1.0.7 task/initial state, host/model/effort, permissions, lambda and evaluator. Compare actual root and worker input (cached/uncached), output, calls, wall time and acceptance; separately record policy text size and actual host-injected context. 5–8 root calls is an aspirational diagnostic for a simple two-worker task, not a quality cap or live claim.

| Case | Required behavior |
|---|---|
| Terminal worker result contains complete evidence | One authoritative receipt, no equivalent explicit message or ACK; native stop reconciled independently. |
| Early usable artifact while producer runs | Prompt material publication with scoped evidence; root reconciles before hard unlock; later final references prior receipt or records new phase/state. |
| Duplicate receipt/status | No repeated acceptance/dispatch/review; terminal ownership changes still reconciled. |
| Same receipt identity, different result/binding | Preserve conflict, suspend affected gates, reconcile; no silent last-writer-wins. |
| Stale attempt or changed candidate | No current unlock; preserve history, revalidate affected evidence. |
| Independent ready tasks and multiple delivered receipts | One decision pass, supported batch dispatch; no delay for unrelated receipt. |
| Host serializes calls or cannot deliver evidence on final | Minimal supported calls, one explicit evidence message if necessary; report limitations. |
| Local recovery vs shared decision | Worker handles authorized routine steps; Terra intervenes for material conflict, risk, approval or acceptance. |
| Passing independent evidence with no open risk | Root verifies binding/criteria, no broad source read or gratuitous checks. |
| New concrete defect after passing tests | Targeted evidence/reproducer and affected independent revalidation; broaden if necessary. |
| Missing policy, fresh risk or context loss | Retrieve exact required sections and restore obligations; never waive mandatory checks to reduce tokens. |
| Native mailbox wait compatible | Zero root timer sleeps and routine status sweeps; preserve exceptional deadline/liveness fallback. |

Audit phase receipt IDs and semantic duplicates separately from native transport/status notifications. Count all actual model invocations (including wait calls), assignment/receipt sizes, repeated reference reads and root source inspection. Do not count deliberate early publications or materially changed evidence as duplicates. Worker prompts and root skill change together in this release; attribute measured effect to the combined intervention, not one component. Keep all attempts and actual metering; use unknown for incomplete usage. Do not infer savings from static validation.
