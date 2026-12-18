# Evidence-driven escalation

> Background policy. The runtime now enforces task lifecycle, attempts, revisions, evidence provenance, locks, dependency gates, invalidation, retries and automatic acceptance (see the README's *Task ledger* section). Where this document mentions manual `ledger`/`delegate` bookkeeping, use `plan`, `resolve` and `finalize` instead; apply only the judgment it describes.

Escalate the smallest unresolved decision, not the whole task. Continue unaffected work. Applies to all coding, research, experimental, planning and integration problems.

## Routing

- Small Ops: low-reasoning operational execution with actual authorized tools; return compact outcome/evidence, not raw observations. If workflow requires substantive implementation or diagnosis, checkpoint and hand back to Root for Small reassignment. Missing tools, session or permissions are capability blockers, not premium reasoning questions.
- Small: routine execution, known algorithms, local debugging, conventional engineering and evidence collection. Root: ordinary architecture, shared decisions, conflict resolution, sequencing and acceptance. Do not require Large for every systemic bug or contract decision.
- Light: optional cheap classification only when genuinely ambiguous and expected avoided wasted work exceeds classification overhead. Supply objective, constraints and difficulty indicators, not full repository. Output `route: small|small-scout|root|large`, `reason`, `uncertainty`, `missing_evidence` (short). No solving, tools, or recursive delegation. Root accepts/overrides based on evidence. Clear tasks skip triage. If uncertainty is factual, collect evidence; if genuinely hard reasoning controls a costly path, go directly to Large. Contest difficulty labels or task length alone are not adequate triggers.
- Large: novel proof/algorithm, hard tradeoff, conflicting decisive evidence, difficult causal/methodological question, or failed cheaper reasoning. XLarge: only exceptional unresolved/high-impact reasoning after Large's assessment, not routine edits or review. Prefer one precise consultation; repeat only with materially new evidence or important unresolved challenge.

## Default recovery pipeline

1. Original Small diagnoses and tries up to two materially different recovery approaches (default, not mandatory). Capture exact errors, counterexamples, actual commands, and what changed. Repeating the same attempt without new evidence is not recovery.
2. Fresh independent Small investigates once when an alternate perspective could help. Give constraints and verified facts first; avoid anchoring with earlier speculative theories. It may inspect prior attempts afterward to avoid repetition. Do not duplicate an exhaustive investigation without a reason.
3. Root assesses and resolves conventional cross-task or technical decisions. If information is missing, request one scoped `small-scout` check. Escalate genuinely difficult reasoning to Large.
4. Large solves or proposes the smallest discriminating experiment. If native tools allow, Large may submit bounded Small evidence/testing requests directly within assigned scope and shared capacity; otherwise return an actionable request to Root. Root owns task ledger and integration, not every evidence request. Large may request XLarge for the precise hard question; if nested spawning is unavailable, Root relays the same packet and returns XLarge findings to Large for synthesis. No recursive full orchestrators or uncontrolled spawning.
5. Return decision/rationale/guardrails and validation to the assigned Small. Verify the resolution; submit evidence for Root acceptance. If it fails, reopen the escalation case with new evidence or mark exhausted and disclose the actual blocker. Only Root reopens a DONE task; a consultation or recovery result is not task acceptance. Do not reset attempt history on escalation, task split or handoff.

## Skip conditions and stop rules

Skip futile stages when an independent reference/counterexample proves a conceptual issue, critical-path dependency makes delay expensive, or a problem is clearly beyond routine reasoning. Escalate after repeated failure signatures, no material progress, conflicting evidence that matters, invalidated downstream work, uncertain shared contracts, or a correctness issue exceeding the owner's authority. Severity alone is not a reason to use a premium model. Missing access/approval, hardware, credentials, data or runtime requires the proper permission/resource/user path, not model escalation. Do not silently reduce acceptance to escape failure. Stop when required evidence passes or no credible authorized recovery remains.

Track one case per unresolved root issue (`OPEN/INVESTIGATING/ESCALATING/PROPOSED/VERIFYING/RESOLVED/EXHAUSTED`) with affected tasks, owner and attempt count. Deduplicate similar blockers. Block only affected dependent work; preserve independently accepted outputs of failed producers and trace invalidation by consumed artifact versions and actual evidence subject/condition bindings (including unchanged interfaces; see protocol and verification). Checkpoint/release resources safely. Inherit the highest relevant task priority. When a decision is accepted, notify affected owners and validate under current contracts before closing.

## Cumulative evidence packet

```
case ID / owner / affected tasks / priority
original objective, exact constraints, acceptance and contract version
verified facts + bound evidence IDs/snapshots/conditions + artifact paths/commands/counterexamples
unverified assumptions, competing hypotheses and missing information
attempts (tier, distinct approach, decisive result/failure)
remaining precise question + decision authority
```

Keep durable evidence references, not just a summary of a summary. Include only relevant excerpts. For independent review, initially separate verified facts from prior proposed solutions. Large returns normally 150-350 tokens: recommendation, key rationale, rejected alternatives if decisive, constraints, uncertainty and concrete test. XLarge receives the exact difficult subproblem, not full history. Large synthesizes XLarge input and dissent. Report what was actually consulted and verified.
