/**
 * Benchmark runner.
 *
 *   npm run bench                      # all suites
 *   npm run bench -- --quick           # smaller sizes, shorter time per case
 *   npm run bench -- ledger snapshot   # only suites whose group matches
 *   npm run bench -- --grep "chain"    # only cases whose name matches
 *   npm run bench -- --json out.json   # also write raw results
 *   npm run bench -- --time 2000       # target ms per case (default 1000, quick 300)
 */
import { writeFile } from "node:fs/promises";
import { arch, cpus, platform } from "node:os";
import { fmtMs, fmtOps, measure, type Stats, type Suite } from "./lib.ts";
import { suite as ledger } from "./ledger.bench.ts";
import { suite as ledgerFile } from "./ledger-file.bench.ts";
import { suite as snapshot } from "./snapshot.bench.ts";
import { suite as worker } from "./worker.bench.ts";
import { suite as e2e } from "./e2e.bench.ts";

const SUITES: Suite[] = [ledger, ledgerFile, snapshot, worker, e2e];

const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const value = (f: string) => {
	const i = argv.indexOf(f);
	return i >= 0 ? argv[i + 1] : undefined;
};
const quick = flag("--quick");
const json = value("--json");
const grep = value("--grep");
const timeMs = Number(value("--time") ?? (quick ? 300 : 1000));
const consumed = new Set([json, grep, value("--time")].filter(Boolean));
const groups = argv.filter((a) => !a.startsWith("--") && !consumed.has(a));

const selected = SUITES.filter((s) => !groups.length || groups.some((g) => s.group.toLowerCase().includes(g.toLowerCase())));
const caseFilter = grep ? new RegExp(grep, "i") : undefined;

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const lpad = (s: string, n: number) => (s.length >= n ? s : " ".repeat(n - s.length) + s);

console.log(`node ${process.version} · ${platform()}/${arch()} · ${cpus()[0]?.model ?? "?"} · ${quick ? "quick" : "full"} · ${timeMs}ms/case\n`);

const all: Stats[] = [];
let failed = 0;
for (const s of selected) {
	const reason = s.skip?.();
	if (reason) {
		console.log(`## ${s.group} — skipped: ${reason}\n`);
		continue;
	}
	console.log(`## ${s.group}`);
	console.log(`${pad("case", 52)} ${lpad("median", 10)} ${lpad("p95", 10)} ${lpad("ops", 10)} ${lpad("n", 5)}`);
	try {
		const cases = (await s.cases(quick)).filter((c) => !caseFilter || caseFilter.test(c.name));
		for (const c of cases) {
			try {
				const r = await measure(s.group, c, { timeMs });
				all.push(r);
				console.log(`${pad(c.name, 52)} ${lpad(fmtMs(r.medianMs), 10)} ${lpad(fmtMs(r.p95Ms), 10)} ${lpad(fmtOps(r.opsPerSec), 10)} ${lpad(String(r.samples), 5)}`);
			} catch (err) {
				failed++;
				console.log(`${pad(c.name, 52)} FAILED: ${(err as Error).message}`);
			}
		}
	} finally {
		await s.teardown?.();
	}
	console.log("");
}

if (json) {
	await writeFile(
		json,
		JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, quick, timeMs, results: all }, null, 2),
	);
	console.log(`wrote ${json}`);
}
if (failed) {
	console.error(`${failed} case(s) failed`);
	process.exitCode = 1;
}
