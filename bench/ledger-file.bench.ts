/**
 * File-backed ledger: every mutation clones, re-serializes and atomically
 * rewrites the whole ledger, then appends to the journal.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, type LedgerData, ops } from "../extensions/orchestrator/ledger.ts";
import { independent } from "./ledger.bench.ts";
import type { Case, Suite } from "./lib.ts";

const dirs: string[] = [];

async function seeded(n: number): Promise<Ledger> {
	const dir = await mkdtemp(join(tmpdir(), "orch-bench-ledger-"));
	dirs.push(dir);
	const L = new Ledger(dir, "bench");
	const data = independent(n);
	await L.mutate((d: LedgerData) => {
		Object.assign(d.tasks, data.tasks);
		return `seed ${n}`;
	});
	return L;
}

/** Toggle T0 between open and blocked so the mutation is always valid. */
const toggle = (d: LedgerData) => (d.tasks.T0.phase === "open" ? ops.block(d, "T0", "bench") : ops.resume(d, "T0"));

export const suite: Suite = {
	group: "ledger (file)",
	async cases(quick) {
		const sizes = quick ? [10, 1000] : [10, 1000, 5000];
		const cases: Case<any>[] = [];
		for (const n of sizes) {
			const L = await seeded(n);
			cases.push({ name: `mutate 1 (ledger of ${n})`, fn: () => L.mutate(toggle), maxSamples: 100 });
		}
		for (const n of sizes) {
			const L = await seeded(n);
			cases.push({ name: `mutate 20 concurrent (ledger of ${n})`, fn: () => Promise.all(Array.from({ length: 20 }, () => L.mutate(toggle))), maxSamples: 40 });
		}
		for (const n of sizes) {
			const L = await seeded(n);
			cases.push({ name: `read (warm, ledger of ${n})`, fn: () => L.read((d) => Object.keys(d.tasks).length) });
			cases.push({
				name: `load (cold, ledger of ${n})`,
				fn: async () => {
					L.reset();
					await L.load();
				},
			});
		}
		// The in-memory part of mutate, isolated from disk.
		for (const n of sizes) {
			const d = independent(n);
			cases.push({ name: `structuredClone + stringify (${n})`, fn: () => JSON.stringify(structuredClone(d)) });
		}
		return cases;
	},
	async teardown() {
		await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
	},
};
