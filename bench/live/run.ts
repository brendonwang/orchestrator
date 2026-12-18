/**
 * Live benchmark: single-agent Terra and Sol runs vs the orchestrator, with
 * each tier mapped to a model (default: tiers.codex.json).
 * Pass/fail comes from a hidden check the agent never sees.
 *
 *   npm run bench:live -- --list
 *   npm run bench:live -- --dry-run
 *   npm run bench:live                                 # standard tasks and default variants, 1 trial
 *   npm run bench:live -- --suite delegation            # only tasks that should make the root delegate
 *   npm run bench:live -- --tasks small-fix --variants orchestrated --trials 3
 *   npm run bench:live -- --ablation --trials 3            # baseline, reviewed, unreviewed, orchestrated
 *
 * Ablation variants separate the value of orchestration from the value of review:
 *   reviewed    the baseline root, then one independent reviewer pass, then a root fix pass
 *   unreviewed  the orchestrator with independent model review and probes off (verification: "off")
 *
 * This spends real model quota. Runs are sequential.
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Attempt } from "../../extensions/orchestrator/ledger.ts";
import { emptyUsage, foldEvent, newStream, type Usage } from "../../extensions/orchestrator/worker.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const PI = join(root, "node_modules", ".bin", "pi");
const EXT = join(root, "extensions", "orchestrator", "index.ts");
const SKILL = join(root, "skills", "orchestrator");
const VARIANTS = ["baseline", "sol", "reviewed", "unreviewed", "orchestrated"] as const;
const DEFAULT_VARIANTS = ["baseline", "sol", "orchestrated"] as const;
const ABLATION = ["baseline", "reviewed", "unreviewed", "orchestrated"] as const;
type Variant = (typeof VARIANTS)[number];

interface Tiers {
	root: { model: string; thinking?: string };
	roles: Record<string, { model?: string; thinking?: string; maxChars?: number }>;
}

const pad = (s: string, n: number) => s.padEnd(n);
const argv = process.argv.slice(2);
const opt = (f: string) => {
	const i = argv.indexOf(f);
	return i >= 0 ? argv[i + 1] : undefined;
};
const list = (f: string) => opt(f)?.split(",").map((s) => s.trim()).filter(Boolean);
const allTasks = readdirSync(join(here, "tasks")).filter((t) => existsSync(join(here, "tasks", t, "task.md"))).sort();
interface TaskMeta {
	title?: string;
	category?: string;
	/** smoke = quick sanity set; delegation = tasks big enough that a sensible root should delegate. */
	suites?: string[];
	/** Expected workers in the orchestrated variant. min: a root that never delegates missed the point; max: direct work must not be over-delegated. */
	expect?: { min?: number; max?: number };
	timeoutMin?: number;
}
const metaOf = (t: string): TaskMeta => {
	const f = join(here, "tasks", t, "task.json");
	return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as TaskMeta) : {};
};
const suite = opt("--suite") ?? "standard";
// Keep the explicit Sol workloads out of the usual quota-consuming sweep.
const tasks = list("--tasks") ?? allTasks.filter((t) => {
	const suites = metaOf(t).suites ?? ["smoke"];
	return suite === "standard" ? !suites.includes("consultation") : suite === "all" || suites.includes(suite);
});
const variants = (list("--variants") ?? (argv.includes("--ablation") ? [...ABLATION] : [...DEFAULT_VARIANTS])) as Variant[];
/** $ per minute of wall time, for the objective J = C + lambda*T. */
const lambda = Number(opt("--lambda") ?? 0.05);
const trials = Number(opt("--trials") ?? 1);
const timeoutMin = Number(opt("--timeout") ?? 20); // fallback when a task has no timeoutMin; --timeout overrides every task
const tiersFile = resolve(opt("--tiers") ?? join(here, "tiers.codex.json"));
const dryRun = argv.includes("--dry-run");
const keep = argv.includes("--keep");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const jsonOut = resolve(opt("--json") ?? join(here, "results", `${stamp}.json`));

if (argv.includes("--list")) {
	for (const t of allTasks) {
		const m = metaOf(t);
		const e = m.expect ? `workers ${m.expect.min !== undefined ? `>=${m.expect.min}` : ""}${m.expect.max !== undefined ? `<=${m.expect.max}` : ""}` : "-";
		console.log(`${pad(t, 20)} ${pad(m.category ?? "-", 12)} ${pad((m.suites ?? ["smoke"]).join(","), 18)} ${pad(e, 12)} ${m.title ?? ""}`);
	}
	process.exit(0);
}
for (const t of tasks) if (!allTasks.includes(t)) throw new Error(`unknown task ${t}; have ${allTasks.join(", ")}`);
for (const v of variants) if (!VARIANTS.includes(v)) throw new Error(`unknown variant ${v}; have ${VARIANTS.join(", ")}`);
if (!existsSync(PI)) throw new Error("pi not installed: run npm install");
const tiers = JSON.parse(readFileSync(tiersFile, "utf8")) as Tiers;

// The orchestrator silently ignores overrides for unknown roles: flag drift between tiers and agents/*.md.
const bundled = new Set(
	readdirSync(join(root, "agents"))
		.filter((f) => f.endsWith(".md"))
		.map((f) => /^name:\s*(.+)$/m.exec(readFileSync(join(root, "agents", f), "utf8"))?.[1].trim())
		.filter(Boolean) as string[],
);
for (const r of Object.keys(tiers.roles)) if (!bundled.has(r)) console.warn(`warning: tier "${r}" matches no role in agents/ (ignored by the orchestrator)`);
for (const r of bundled) if (!tiers.roles[r]) console.warn(`warning: role "${r}" has no tier; it will use the root model`);

interface Delegation {
	consultations: { worker: string; origin?: Attempt["origin"]; sessionMode?: Attempt["sessionMode"]; packetBytes?: number; evidenceCount?: number; result?: string }[];
	/** Tasks in the ledger and how many reached DONE. */
	tasks: number;
	done: number;
	/** Dispatches by purpose and role. */
	implement: number;
	verify: number;
	consult: number;
	/** Probe-design dispatches (spec-derived probes). */
	design: number;
	roles: Record<string, number>;
	/** Implement attempts beyond the first per task. */
	rework: number;
	/** Most attempts running at once, from attempt start/end times. */
	maxConcurrent: number;
	/** Revisions that touched files outside the task's write scope. */
	outOfScope: number;
	project?: string;
	/** Verdict against the task's `expect` bounds. */
	expectation?: "met" | "missed" | "over";
}

interface RunResult {
	task: string;
	variant: Variant;
	trial: number;
	pass: boolean;
	checkError?: string;
	/** Hidden-check criteria: passed/total and which failed. */
	criteria?: { passed: number; total: number; failed: string[] };
	delegation?: Delegation;
	exitCode: number | null;
	timedOut: boolean;
	wallMs: number;
	root: Usage & { model?: string };
	workers: { id: string; usage: Usage; model?: string }[];
	total: Usage;
	finalText: string;
	workdir?: string;
}

const COMMON = ["--offline", "--no-extensions", "--no-mcp", "--no-prompt-templates", "--no-context-files", "--mode", "json", "-p", "--no-session"];

const orchestrates = (v: Variant) => v === "orchestrated" || v === "unreviewed";

/** The reviewed variant's independent reviewer: the default verifier tier, read-only tools. */
function reviewerArgs(prompt: string): string[] {
	const r = tiers.roles["small-scout"] ?? tiers.root;
	const model = r.model ?? tiers.root.model;
	return [...COMMON, "--model", model, ...(r.thinking ? ["--thinking", r.thinking] : []), "--tools", "read,bash,grep,find,ls", prompt];
}

function argsFor(variant: Variant, prompt: string): string[] {
	const selected = variant === "sol" ? tiers.roles.large : tiers.root;
	if (!selected?.model) throw new Error(`variant "${variant}" requires a model mapping`);
	const model = ["--model", selected.model, ...(selected.thinking ? ["--thinking", selected.thinking] : [])];
	const orch = orchestrates(variant) ? ["-e", EXT, "--skill", SKILL] : [];
	return [...COMMON, ...model, ...orch, prompt];
}

function prepare(task: string, variant: Variant): string {
	const dir = mkdtempSync(join(tmpdir(), `orch-live-${task}-${variant}-`));
	const repo = join(dir, "repo");
	cpSync(join(here, "tasks", task, "repo"), repo, { recursive: true });
	if (orchestrates(variant)) {
		mkdirSync(join(repo, ".pi"), { recursive: true });
		const cfg = variant === "unreviewed" ? { roles: tiers.roles, verification: "off" } : { roles: tiers.roles };
		writeFileSync(join(repo, ".pi", "orchestrator.json"), JSON.stringify(cfg, null, 2));
	}
	const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
	git("init", "-q");
	git("add", "-A");
	git("-c", "user.email=bench@local", "-c", "user.name=bench", "commit", "-q", "-m", "fixture");
	return repo;
}

function add(a: Usage, b: Usage): Usage {
	return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, cost: a.cost + b.cost, turns: a.turns + b.turns };
}

function foldLines(text: string) {
	const s = newStream();
	for (const l of text.split("\n")) {
		if (!l.trim()) continue;
		try {
			foldEvent(s, JSON.parse(l));
		} catch {
			/* noise */
		}
	}
	return s;
}

/** Worker transcripts: <repo>/.pi/orchestrator/<session>/runs/<worker>-<stamp>.jsonl */
function workerUsage(repo: string): RunResult["workers"] {
	const base = join(repo, ".pi", "orchestrator");
	if (!existsSync(base)) return [];
	const out: RunResult["workers"] = [];
	for (const sess of readdirSync(base)) {
		const runs = join(base, sess, "runs");
		if (!existsSync(runs)) continue;
		for (const f of readdirSync(runs).filter((x) => x.endsWith(".jsonl")).sort()) {
			const s = foldLines(readFileSync(join(runs, f), "utf8"));
			out.push({ id: basename(f, ".jsonl").replace(/-[a-z0-9]+$/, ""), usage: s.usage, model: s.model });
		}
	}
	return out;
}

/** Checks may print one JSON line {criteria:[{name,pass}]} (tasks/_lib/criteria.mjs); older checks only set the exit code. */
function parseCriteria(stdout: string): RunResult["criteria"] {
	for (const line of stdout.split("\n").reverse()) {
		if (!line.startsWith("{")) continue;
		try {
			const c = (JSON.parse(line) as { criteria?: { name: string; pass: boolean }[] }).criteria;
			if (c) return { passed: c.filter((x) => x.pass).length, total: c.length, failed: c.filter((x) => !x.pass).map((x) => x.name) };
		} catch {
			/* not ours */
		}
	}
	return undefined;
}

function check(task: string, repo: string): { pass: boolean; error?: string; criteria?: RunResult["criteria"] } {
	try {
		const out = execFileSync("node", [join(here, "tasks", task, "check", "check.mjs"), repo], { stdio: "pipe", timeout: 120_000 }).toString();
		return { pass: true, criteria: parseCriteria(out) };
	} catch (err) {
		const e = err as { stdout?: Buffer; stderr?: Buffer; message: string };
		const criteria = parseCriteria(e.stdout?.toString() ?? "");
		const error = criteria?.failed.length ? `${criteria.passed}/${criteria.total} criteria; failed: ${criteria.failed.join(", ")}` : (e.stderr?.toString() || e.message).trim().split("\n").slice(0, 6).join("\n");
		return { pass: false, error, criteria };
	}
}

/** Delegation metrics from <repo>/.pi/orchestrator/<session>/ledger.json (the runtime's own record). */
function delegationOf(repo: string, workerCount: number, task: string): Delegation {
	const d: Delegation = { consultations: [], tasks: 0, done: 0, implement: 0, verify: 0, consult: 0, design: 0, roles: {}, rework: 0, maxConcurrent: 0, outOfScope: 0 };
	const base = join(repo, ".pi", "orchestrator");
	const events: [number, number][] = [];
	if (existsSync(base)) {
		for (const sess of readdirSync(base)) {
			const f = join(base, sess, "ledger.json");
			if (!existsSync(f)) continue;
			try {
				const l = JSON.parse(readFileSync(f, "utf8"));
				const ts = Object.values(l.tasks ?? {}) as { phase?: string }[];
				d.tasks += ts.length;
				d.done += ts.filter((t) => t.phase === "done").length;
				d.project = l.project?.state ?? d.project;
				const attempts = Object.values(l.attempts ?? {}) as Attempt[];
				for (const a of attempts) {
					if (a.purpose === "consult" && a.startedAt) d.consultations.push({
						worker: a.worker, origin: a.origin, sessionMode: a.sessionMode,
						packetBytes: a.packet?.bytes, evidenceCount: a.packet?.evidenceCount, result: a.packet?.result,
					});
					if (a.status === "QUEUED" || a.status === "CANCELLED") continue;
					if (a.purpose in d) d[a.purpose]++;
					d.roles[a.role] = (d.roles[a.role] ?? 0) + 1;
					if (a.purpose === "implement" && (a.n ?? 1) > 1) d.rework++;
					if (a.startedAt) events.push([Date.parse(a.startedAt), 1], [a.endedAt ? Date.parse(a.endedAt) : Date.parse(a.startedAt), -1]);
				}
				d.outOfScope += (Object.values(l.revisions ?? {}) as { outOfScope?: string[] }[]).filter((r) => r.outOfScope?.length).length;
			} catch {
				/* unreadable ledger: leave zeros */
			}
		}
	}
	events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	let cur = 0;
	for (const [, delta] of events) d.maxConcurrent = Math.max(d.maxConcurrent, (cur += delta));
	const e = metaOf(task).expect;
	if (e) d.expectation = e.min !== undefined && workerCount < e.min ? "missed" : e.max !== undefined && workerCount > e.max ? "over" : "met";
	return d;
}

interface Spawned {
	stdout: string;
	stderr: string;
	code: number | null;
	timedOut: boolean;
}

function spawnPi(args: string[], repo: string, limitMs: number): Promise<Spawned> {
	return new Promise((res) => {
		const p = spawn(PI, args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], env: process.env });
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		p.stdout.on("data", (c) => (stdout += c));
		p.stderr.on("data", (c) => (stderr = (stderr + c).slice(-4000)));
		const timer = setTimeout(() => {
			timedOut = true;
			p.kill("SIGTERM");
			setTimeout(() => p.exitCode === null && p.kill("SIGKILL"), 5000).unref();
		}, Math.max(1000, limitMs));
		p.on("close", (code) => {
			clearTimeout(timer);
			res({ stdout, stderr, code, timedOut });
		});
	});
}

const REVIEW = `Independently review the work already done in this repository for the task below. Do not edit project files; put scratch files outside the project.
Run the code and tests and try the edge and adversarial inputs the task implies. Do not stop at the first defect: list every defect with a concrete counterexample, grouped by root cause, then missing regression tests.
End with the line "DEFECTS: none" if you found no defect.

Task:
`;

async function runOne(task: string, variant: Variant, trial: number): Promise<RunResult> {
	const repo = prepare(task, variant);
	const prompt = readFileSync(join(here, "tasks", task, "task.md"), "utf8").trim();
	const started = Date.now();
	const limitMs = (opt("--timeout") ? timeoutMin : (metaOf(task).timeoutMin ?? timeoutMin)) * 60_000;
	const left = () => limitMs - (Date.now() - started);
	const first = await spawnPi(argsFor(variant, prompt), repo, left());
	let rootOut = first.stdout;
	let code = first.code;
	let timedOut = first.timedOut;
	let stderr = first.stderr;
	let root = foldLines(first.stdout);
	const extra: RunResult["workers"] = [];
	if (variant === "reviewed" && !timedOut) {
		// Direct work, then one independent review, then the root fixes what the review found.
		const rev = await spawnPi(reviewerArgs(`${REVIEW}${prompt}`), repo, left());
		const rf = foldLines(rev.stdout);
		writeFileSync(join(dirname(repo), "reviewer.jsonl"), rev.stdout);
		extra.push({ id: "reviewer", usage: rf.usage, model: rf.model });
		timedOut = rev.timedOut;
		if (!timedOut && !/DEFECTS:\s*none/i.test(rf.final)) {
			const fix = await spawnPi(argsFor("baseline", `${prompt}\n\nAn independent reviewer examined your work and reported:\n${rf.final.slice(-6000)}\n\nFix every defect it found and add regression tests for them.`), repo, left());
			const ff = foldLines(fix.stdout);
			rootOut += fix.stdout;
			code = fix.code;
			timedOut = fix.timedOut;
			stderr = fix.stderr || stderr;
			root = { ...ff, usage: add(root.usage, ff.usage), model: root.model ?? ff.model };
		}
	}
	const wallMs = Date.now() - started;
	writeFileSync(join(dirname(repo), "root.jsonl"), rootOut);
	if (stderr) writeFileSync(join(dirname(repo), "root.stderr"), stderr);
	const workers = [...workerUsage(repo), ...extra];
	const c = check(task, repo);
	return {
		task,
		variant,
		trial,
		pass: c.pass,
		checkError: c.error,
		criteria: c.criteria,
		delegation: orchestrates(variant) ? delegationOf(repo, workers.length, task) : undefined,
		exitCode: code,
		timedOut,
		wallMs,
		root: { ...root.usage, model: root.model },
		workers,
		total: workers.reduce((acc, w) => add(acc, w.usage), root.usage),
		finalText: root.final.slice(0, 2000),
		workdir: keep || !c.pass ? dirname(repo) : undefined,
	};
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

console.log(`tiers: ${tiersFile}`);
console.log(`root:  ${tiers.root.model}${tiers.root.thinking ? `:${tiers.root.thinking}` : ""}`);
for (const [r, o] of Object.entries(tiers.roles)) console.log(`  ${pad(r, 13)} ${o.model ?? "(root model)"}${o.thinking ? `:${o.thinking}` : ""}`);
console.log(`plan:  ${tasks.length} task(s) x ${variants.join("+")} x ${trials} trial(s) = ${tasks.length * variants.length * trials} runs (suite: ${list("--tasks") ? "custom" : suite}), timeout ${opt("--timeout") ? `${timeoutMin}m` : "per task"}\n`);

if (dryRun) {
	for (const v of variants) {
		console.log(`${v}: pi ${argsFor(v, "<task.md>").join(" ")}`);
		if (v === "reviewed") console.log(`  then reviewer: pi ${reviewerArgs("<review prompt + task.md>").join(" ")}\n  then fix: pi ${argsFor("baseline", "<task.md + review>").join(" ")}`);
		if (v === "unreviewed") console.log(`  with .pi/orchestrator.json verification: "off"`);
	}
	process.exit(0);
}

const results: RunResult[] = [];
console.log(`${pad("task", 18)} ${pad("variant", 13)} ${pad("#", 2)} ${pad("result", 7)} ${pad("wall", 8)} ${pad("workers", 8)} ${pad("par", 4)} ${pad("crit", 6)} ${pad("turns", 6)} ${pad("in", 8)} ${pad("cached", 8)} ${pad("out", 8)} cost`);
for (let trial = 1; trial <= trials; trial++) {
	for (const task of tasks) {
		for (const v of variants) {
			const r = await runOne(task, v, trial);
			results.push(r);
			const status = r.timedOut ? "TIMEOUT" : r.pass ? "PASS" : "FAIL";
			const t = r.total;
			console.log(
				`${pad(task, 18)} ${pad(v, 13)} ${pad(String(trial), 2)} ${pad(status, 7)} ${pad(`${(r.wallMs / 1000).toFixed(0)}s`, 8)} ${pad(String(r.workers.length), 8)} ${pad(r.delegation ? String(r.delegation.maxConcurrent) : "-", 4)} ${pad(r.criteria ? `${r.criteria.passed}/${r.criteria.total}` : "-", 6)} ${pad(String(t.turns), 6)} ${pad(k(t.input), 8)} ${pad(k(t.cacheRead), 8)} ${pad(k(t.output), 8)} ${t.cost ? `$${t.cost.toFixed(4)}` : "-"}`,
			);
			if (!r.pass && r.checkError) console.log(`    check: ${r.checkError.split("\n")[0]}`);
			const dg = r.delegation;
			if (dg) console.log(`    delegation: ${dg.tasks} tasks (${dg.done} done), implement ${dg.implement}, verify ${dg.verify}, design ${dg.design}, rework ${dg.rework}, roles ${JSON.stringify(dg.roles)}${dg.expectation === "missed" ? "  << NO/LOW DELEGATION for a task that warrants it" : dg.expectation === "over" ? "  << OVER-DELEGATED for a direct task" : ""}`);
			if (r.workdir) console.log(`    kept: ${r.workdir}`);
		}
	}
}

// Per task x variant summary: pass rate and medians over trials.
console.log("\nsummary (median over trials)");
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
for (const task of tasks) {
	for (const v of variants) {
		const rs = results.filter((r) => r.task === task && r.variant === v);
		const passed = rs.filter((r) => r.pass);
		const crit = rs.filter((r) => r.criteria);
		const critTxt = crit.length ? `  criteria ${((100 * crit.reduce((a, r) => a + r.criteria!.passed, 0)) / crit.reduce((a, r) => a + r.criteria!.total, 0)).toFixed(0)}%` : "";
		const miss = rs.filter((r) => r.delegation?.expectation === "missed").length;
		const over = rs.filter((r) => r.delegation?.expectation === "over").length;
		console.log(
			`  ${pad(task, 20)} ${pad(v, 13)} pass ${passed.length}/${rs.length}${critTxt}  wall ${(med(rs.map((r) => r.wallMs)) / 1000).toFixed(0)}s  tokens in ${k(med(rs.map((r) => r.total.input)))} out ${k(med(rs.map((r) => r.total.output)))}  workers ${med(rs.map((r) => r.workers.length))}${miss ? `  delegation-missed ${miss}/${rs.length}` : ""}${over ? `  over-delegated ${over}/${rs.length}` : ""}`,
		);
	}
}

// Per variant totals. Cost per success needs every run to report a price; tokens always work.
console.log("\nper variant");
for (const v of variants) {
	const rs = results.filter((r) => r.variant === v);
	if (!rs.length) continue;
	const ok = rs.filter((r) => r.pass);
	const sum = (f: (r: RunResult) => number) => rs.reduce((a, r) => a + f(r), 0);
	const expecting = rs.filter((r) => r.delegation?.expectation !== undefined);
	const J = sum((r) => r.total.cost + (lambda * r.wallMs) / 60000);
	const deleg = orchestrates(v) ? `  delegation expectations met ${expecting.filter((r) => r.delegation!.expectation === "met").length}/${expecting.length}, runs with workers ${rs.filter((r) => r.workers.length).length}/${rs.length}` : "";
	console.log(
		`  ${pad(v, 13)} pass ${ok.length}/${rs.length}  wall ${(sum((r) => r.wallMs) / 60000).toFixed(1)}m  tokens/success ${ok.length ? k(Math.round(sum((r) => r.total.input + r.total.output) / ok.length)) : "-"}  ${rs.every((r) => r.total.cost) ? `cost/success $${(sum((r) => r.total.cost) / Math.max(1, ok.length)).toFixed(4)}  J/success $${(J / Math.max(1, ok.length)).toFixed(4)} (lambda $${lambda}/min)` : "cost n/a"}${deleg}`,
	);
}

mkdirSync(dirname(jsonOut), { recursive: true });
writeFileSync(jsonOut, JSON.stringify({ at: new Date().toISOString(), tiers, tasks, variants, trials, lambda, results }, null, 2));
console.log(`\nwrote ${jsonOut}`);
