/**
 * Pure ledger operations (no I/O): plan insertion at scale (independent, chain,
 * fan-out), the attempt -> revision -> evidence -> accept lifecycle, invalidation
 * and formatting.
 */
import { acceptanceGaps, emptyLedger, formatTask, type LedgerData, ops, type PlanTask, summary } from "../extensions/orchestrator/ledger.ts";
import type { Case, Suite } from "./lib.ts";

const ctx = { normalize: (p: string) => p };
const RT = "bench";

function build(tasks: PlanTask[]): LedgerData {
	const d = emptyLedger();
	ops.plan(d, { tasks }, ctx);
	return d;
}

/** N independent tasks with disjoint write scopes. */
export function independent(n: number): LedgerData {
	return build(Array.from({ length: n }, (_, i) => ({ id: `T${i}`, goal: `task ${i}`, criteria: ["builds", "tests pass", "docs"], write: [`src/m${i}`] })));
}

/** Linear chain T0 <- T1 <- ... (each hard-depends on the previous). */
export function chain(n: number): LedgerData {
	return build(Array.from({ length: n }, (_, i) => ({ id: `T${i}`, goal: `step ${i}`, criteria: ["ok"], hard: i ? [`T${i - 1}`] : [], write: [`src/s${i}`] })));
}

/** One producer fanning out to N consumers. */
export function fanOut(n: number): LedgerData {
	return build([{ id: "P", goal: "producer", criteria: ["schema"], write: ["schema"] }, ...Array.from({ length: n }, (_, i) => ({ id: `C${i}`, goal: `consumer ${i}`, criteria: ["ok"], hard: ["P"], write: [`src/c${i}`] }))]);
}

function submit(d: LedgerData, id: string): string {
	const a = ops.enqueue(d, { task: id, purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	ops.start(d, a.id, RT);
	ops.complete(d, a.id, RT, { ok: true });
	ops.submit(d, { task: id, attempt: a.id, outputs: "o", outputCount: 1, inputs: "", changed: [], cwd: "" });
	return a.id;
}

function lifecycle(d: LedgerData, id: string): void {
	const a = submit(d, id);
	for (const c of d.tasks[id].criteria) ops.evidence(d, { task: id, criterion: c.id, result: "PASS", method: "m", by: d.attempts[a].worker, kind: "assessment", source: { attempt: a } });
	ops.accept(d, id);
}

export const suite: Suite = {
	group: "ledger (pure)",
	cases(quick) {
		const addSizes = quick ? [100, 500] : [100, 500, 2000];
		const chainSizes = quick ? [50, 200] : [50, 200, 400];
		const cases: Case<any>[] = [];
		for (const n of addSizes) cases.push({ name: `plan ${n} independent tasks`, fn: () => independent(n), maxSamples: 30 });
		for (const n of chainSizes) cases.push({ name: `plan chain of ${n}`, fn: () => chain(n), maxSamples: 20 });
		cases.push({ name: `plan fan-out of ${quick ? 200 : 1000}`, fn: () => fanOut(quick ? 200 : 1000), maxSamples: 30 });
		for (const n of addSizes) {
			const base = independent(n);
			cases.push({ name: `amend: add 1 task to ledger of ${n}`, before: () => structuredClone(base), fn: (d: LedgerData) => ops.plan(d, { tasks: [{ id: "X", goal: "x", criteria: ["ok"], write: ["src/x"] }] }, ctx) });
		}
		for (const n of [10, quick ? 500 : 2000]) {
			const base = independent(n);
			cases.push({ name: `lifecycle 1 task (ledger of ${n})`, before: () => structuredClone(base), fn: (d: LedgerData) => lifecycle(d, "T0") });
		}
		const fan = fanOut(quick ? 200 : 1000);
		cases.push({ name: `accept producer, unlock ${quick ? 200 : 1000} consumers`, before: () => structuredClone(fan), fn: (d: LedgerData) => lifecycle(d, "P") });
		const accepted = structuredClone(fan);
		lifecycle(accepted, "P");
		cases.push({ name: `reopen producer, invalidate ${quick ? 200 : 1000} consumers`, before: () => structuredClone(accepted), fn: (d: LedgerData) => ops.reopen(d, "P", "bench") });
		const big = independent(1000);
		for (const t of Object.values(big.tasks).slice(0, 500)) submit(big, t.id);
		const tasks = Object.values(big.tasks);
		cases.push({ name: "acceptanceGaps x1000", fn: () => tasks.forEach((t) => acceptanceGaps(big, t)) });
		cases.push({ name: "formatTask x1000 (list)", fn: () => tasks.map((t) => formatTask(big, t)).join("\n") });
		cases.push({ name: "formatTask x1000 (verbose)", fn: () => tasks.map((t) => formatTask(big, t, true)).join("\n") });
		cases.push({ name: "summary (1000 tasks)", fn: () => summary(big) });
		return cases;
	},
};
