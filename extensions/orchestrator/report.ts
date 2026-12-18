/** Model-facing views. Full scheduler history and transcript paths stay out of routine responses. */
import { acceptanceGaps, activeAttempts, criterionStatus, explainBlocked, taskState, type Attempt, type LedgerData, type Task } from "./ledger.ts";
import type { RuntimeEvent } from "./runtime.ts";

export type Detail = "minimal" | "diagnostic" | "full";

export function bounded(text: string, limit: number, hint = "inspect by id") {
	return text.length <= limit ? text : text.slice(0, limit) + "… [" + hint + "]";
}

export function attemptReport(a: Attempt, diagnostic = false): string {
	const c = a.completion;
	const verdict = a.purpose !== "verify" ? undefined : a.status !== "SUCCEEDED" ? "unusable"
		: c?.criteria?.some((v) => v.result === "FAIL") ? "FAIL"
		: c?.status === "success" && c.criteria?.length && c.criteria.every((v) => v.result === "PASS") ? "PASS" : "incomplete";
	const lines = [[a.id, a.purpose, a.revision, a.status, verdict && "verdict=" + verdict, a.error, c?.summary].filter(Boolean).join(" ")];
	for (const item of c?.criteria ?? []) {
		if (item.result === "PASS" && (!diagnostic || verdict === "unusable" || c?.status !== "success")) continue;
		lines.push([item.id, item.result, item.location, item.note].filter(Boolean).join(" "));
	}
	lines.push(...(c?.unresolved ?? []));
	if (c?.escalation) lines.push(c.escalation.question);
	if (diagnostic) {
		for (const p of c?.probes ?? []) lines.push(`${p.criterion} repro: ${p.command}`);
		for (const check of c?.checks ?? []) lines.push(`reported ${check.result}: ${check.command}`);
		for (const obs of a.observed ?? []) if (!obs.ok) lines.push(`observed error: ${obs.command}`);
	} else if (c?.probes?.length || a.observed?.some((o) => !o.ok)) {
		lines.push(`repro/checks: status id=${a.id} detail=diagnostic`);
	}
	return bounded(lines.join("\n"), diagnostic ? 6000 : 900, `status id=${a.id} detail=${diagnostic ? "full" : "diagnostic"}`);
}

export function taskReport(d: LedgerData, t: Task, diagnostic = false): string {
	const state = taskState(d, t);
	const rid = t.accepted?.revision ?? t.candidate;
	const r = rid ? d.revisions[rid] : undefined;
	const owner = activeAttempts(d, t)[0];
	const attention = state === "BLOCKED" || state === "FAILED";
	const lines = [[attention ? "!" : "", t.id, state, rid && "@" + rid, owner?.id, !t.required && "optional"].filter(Boolean).join(" ")];
	if (diagnostic) lines.push(t.goal);
	if (attention) lines.push(bounded(t.blocker || t.note || "", 320, t.id));
	if (state === "WAITING") lines.push(explainBlocked(d, t).join(", "));
	if (state === "SUBMITTED") {
		const gaps = acceptanceGaps(d, t);
		lines.push(gaps.length ? gaps.slice(0, 3).join(", ") : "! awaiting root finalize (" + t.risk + " risk)");
	}
	const checks: string[] = [];
	for (const c of t.criteria) {
		const s = criterionStatus(d, t, r, c);
		// A self-assessment may be PASS without satisfying independence.
		const result = s.failures.length ? "FAIL" : s.pass ? "PASS" : s.result === "PASS" ? "unverified" : s.result;
		if (diagnostic) lines.push(`${c.id} v${c.version} ${result} ${s.pass ?? ""} ${c.text}`);
		else if (s.failures.length || (c.check && s.pass)) checks.push(c.id + "=" + result);
		for (const id of s.failures) {
			const e = d.evidence[id];
			const x = e.source.exec ? d.executions[e.source.exec] : undefined;
			lines.push(`${id} ${e.source.attempt ?? e.source.exec ?? e.by} ${bounded(e.method, diagnostic ? 800 : 160, id)}${x?.tail ? " " + x.tail.trim().slice(-240) : ""}`);
		}
	}
	if (checks.length) lines.push(checks.join(" "));
	if (r?.outOfScope.length) lines.push("! outside scope " + bounded(r.outOfScope.join(", "), 200, r.id));
	const review = t.attempts.map((id) => d.attempts[id]).filter((a) => a.purpose === "verify" && a.revision === rid).at(-1);
	if (review && (diagnostic || (attention && review.status === "FAILED") || review.completion?.unresolved?.length)) {
		lines.push(attemptReport(review, diagnostic));
	}
	return bounded(lines.filter(Boolean).join(" | "), diagnostic ? 6500 : 1300, `status id=${t.id} detail=${diagnostic ? "full" : "diagnostic"}`);
}

/** Compare durable state, so silent dependency invalidations and plan changes are included. */
export function projectReport(d: LedgerData, before?: LedgerData, events: RuntimeEvent[] = [], diagnostic = false) {
	const lines: string[] = [];
	if (!before) lines.push(`project ${d.project.state} plan v${d.project.planVersion}`);
	const tasks = Object.values(d.tasks);
	for (const t of tasks) {
		const line = taskReport(d, t, diagnostic);
		const old = before?.tasks[t.id];
		if (before && old && old.specVersion === t.specVersion && taskReport(before, old, diagnostic) === line &&
			!events.some((e) => e.task === t.id && e.attention)) continue;
		lines.push(line);
	}
	for (const e of events) {
		if (!e.attention) continue;
		const t = e.task && d.tasks[e.task];
		if (t && (e.text.startsWith(t.id + " BLOCKED") || e.text.startsWith(t.id + " FAILED") ||
			e.text.includes("awaiting root finalize") || e.text.includes("changed files outside its write scope"))) continue;
		lines.push("! " + bounded(e.text, 500));
	}
	if (tasks.length && d.project.state === "OPEN" && tasks.every((t) => !t.required || t.phase === "done") && lines.length)
		lines.push("Required work done. Call finalize.");
	return [...new Set(lines)].join("\n") || "No state change.";
}
