/** Trial export is an allowlist. Ledger briefs, tool arguments, transcripts and errors stay local. */
import { renameSync, writeFileSync } from "node:fs";
import type { LedgerData, Usage } from "./ledger.ts";
import { equivalent, type ConsultationDecision, type solEstimates } from "./economics.ts";

function counts(u?: Usage) {
	return {
		input: u?.input ?? 0, output: u?.output ?? 0, cacheRead: u?.cacheRead ?? 0, cacheWrite: u?.cacheWrite ?? 0,
		reasoning: u?.reasoning, turns: u?.turns ?? 0, toolErrors: u?.toolErrors ?? 0,
		cash: u?.cost ?? 0, apiEquivalent: u ? equivalent(u) : 0,
		unpriced: !!u?.unpriced, missing: !u || !!u.missingUsage || !u.turns,
	};
}

export class TrialUsage {
	private start = Date.now();
	private roots: (ReturnType<typeof counts> & {
		id: string; role: string; model: string; effort: string; start: number; end: number; status: string;
	})[] = [];
	routes: ConsultationDecision[] = [];
	checkedConsults: {
		attempts: string[]; elapsedMs: number; apiEquivalent: number; incomplete: boolean;
		result: "pass" | "fail" | "interrupted"; estimates?: ReturnType<typeof solEstimates>;
	}[] = [];
	private waits: [number, number][] = [];
	private file?: string;

	constructor(file?: string) {
		this.file = file;
	}

	root(model: string, effort: string, u: Usage, ms: number, status: string) {
		const end = Date.now();
		this.roots.push({ id: "root-" + (this.roots.length + 1), role: "root", model, effort, status,
			start: Math.max(this.start, end - ms), end, ...counts(u) });
	}

	toolError() {
		const turn = this.roots.at(-1);
		if (turn) turn.toolErrors++;
	}

	waited(start: number) {
		this.waits.push([Math.max(this.start, start), Date.now()]);
	}

	summary(d: LedgerData, finalized = false) {
		const end = Date.now();
		const workers = Object.values(d.attempts).map((a) => ({
			id: a.id, worker: a.worker, role: a.role, purpose: a.purpose, status: a.status,
			model: a.model, effort: a.thinking, queued: Date.parse(a.queuedAt), start: a.startedAt ? Date.parse(a.startedAt) : null,
			end: a.endedAt ? Date.parse(a.endedAt) : null, ...counts(a.usage),
		}));
		const started = workers.filter((a) => a.start !== null);
		const billed = [...this.roots, ...started];
		let waitingMs = 0, until = 0;
		for (const [from, to] of [...this.waits].sort((a, b) => a[0] - b[0])) {
			waitingMs += Math.max(0, to - Math.max(from, until));
			until = Math.max(until, to);
		}
		return {
			version: 1, finalized, start: this.start, end, elapsedMs: end - this.start, waitingMs,
			root: this.roots, workers,
			expectedWorkerIds: Array.from({ length: d.counters.d }, (_, i) => "d" + (i + 1)),
			routes: this.routes, checkedConsults: this.checkedConsults,
			workerMs: started.reduce((sum, a) => sum + ((a.end ?? end) - a.start!), 0),
			apiEquivalent: billed.reduce((sum, a) => sum + a.apiEquivalent, 0),
			complete: finalized && workers.length === d.counters.d && this.roots.length > 0 && workers.every((a) => a.end !== null) &&
				billed.every((a) => !a.missing && !a.unpriced && !!a.model && !!a.effort),
		};
	}

	save(d: LedgerData, finalized = false) {
		if (!this.file) return;
		const temp = this.file + "." + process.pid + ".tmp";
		writeFileSync(temp, JSON.stringify(this.summary(d, finalized)), { mode: 0o600 });
		renameSync(temp, this.file);
	}
}
