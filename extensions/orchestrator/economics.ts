/**
 * Economic routing: estimate J = C_planning + C_execution + C_verification +
 * C_recovery + lambda*T for execution strategies, from empirical profiles
 * (with priors), and decide whether delegation pays.
 *
 * Units: money in $, time in seconds; lambda is $ per minute (config) and is
 * converted once (lambdaPerSec). Unknown prices are reported as unknown.
 *
 * Every estimate is forward-looking: spent cost never enters a decision
 * (sunk costs); history only updates the probabilities and rates used.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { requiredWork, type LedgerData, type Risk, type Task, type Usage } from "./ledger.ts";
import { type Config, modelAllowed, type Price, type Role, type Thinking, userDir } from "./roles.ts";

export type Strategy = "direct" | "single" | "consult" | "orchestrate";
export const SIZES = ["xs", "s", "m", "l", "xl"] as const;
export type Size = (typeof SIZES)[number];
/** Turns root needs per task size when it already holds the context (a turn = one model call + its tools). */
export const SIZE_TURNS: Record<Size, number> = { xs: 1, s: 2, m: 4, l: 8, xl: 16 };
/** A fresh worker first re-discovers context and ends with a structured report. */
export const workerTurns = (s: Size) => Math.round(2 + 1.3 * SIZE_TURNS[s]);

// ------------------------------------------------------------------ statistics

/** Running mean/variance (Welford) with a capped count so profiles stay adaptive. */
export interface Stat {
	n: number;
	mean: number;
	m2: number;
}
const CAP = 40;

export function stat(mean: number, sd: number, n = 2): Stat {
	return { n, mean, m2: sd * sd * Math.max(1, n - 1) };
}

export function observe(s: Stat, x: number): Stat {
	if (!Number.isFinite(x)) return s;
	const n = Math.min(s.n + 1, CAP);
	const d = x - s.mean;
	const mean = s.mean + d / n;
	const m2 = (s.m2 * (n - 1)) / Math.max(1, s.n) + d * (x - mean);
	return { n, mean, m2 };
}

export function sd(s: Stat): number {
	return Math.sqrt(s.m2 / Math.max(1, s.n - 1));
}

/** Beta-binomial success estimate. */
export interface Rate {
	ok: number;
	n: number;
}
export const rate = (r: Rate) => (r.ok + 1) / (r.n + 2);

// ------------------------------------------------------------------ profiles

export interface Profile {
	/** Seconds per model turn (incl. tool time). */
	turnS: Stat;
	/** $ per turn (API-equivalent when subscription-billed). */
	turnCost: Stat;
	/** Process startup seconds (spawn to first event). */
	startupS: Stat;
	/** First-attempt acceptance (implement) / usable answers (consult, verify). */
	first: Rate;
	/** Success of rework attempts after a failure. */
	rework: Rate;
	/** Actual/estimated duration ratio (calibration). */
	calib: Stat;
}

export interface RootProfile {
	turnS: Stat;
	turnCost: Stat;
	/** Root context tokens; doing work directly grows them for every later turn. */
	context: Stat;
	/** $ per million cached context tokens re-read per turn. */
	cachePrice: number;
}

/** Priors (no data yet): roughly a mid-size coding model worker and a stronger root. */
export function priorProfile(thinking?: string): Profile {
	const f = thinking === "off" || thinking === "minimal" ? 0.6 : thinking === "low" ? 0.8 : thinking === "high" ? 1.4 : thinking === "xhigh" || thinking === "max" ? 2 : 1;
	const p = thinking === "off" || thinking === "minimal" ? 0.55 : thinking === "low" ? 0.65 : thinking === "high" ? 0.78 : thinking === "xhigh" || thinking === "max" ? 0.8 : 0.72;
	return {
		turnS: stat(6 * f, 3 * f),
		turnCost: stat(0.002 * f, 0.001 * f),
		startupS: stat(2.5, 1),
		first: { ok: Math.round(p * 10), n: 10 },
		rework: { ok: 6, n: 10 },
		calib: stat(1, 0.4),
	};
}

export function priorRoot(): RootProfile {
	return { turnS: stat(8, 4), turnCost: stat(0.006, 0.004), context: stat(30_000, 15_000), cachePrice: 0.25 };
}

interface ProfileFile {
	version: 1;
	workers: Record<string, Profile>;
	roots: Record<string, RootProfile>;
}

export class Profiles {
	data: ProfileFile = { version: 1, workers: {}, roots: {} };
	private dirty = false;
	private timer?: NodeJS.Timeout;

	readonly dir: string;

	constructor(dir: string) {
		this.dir = dir;
		try {
			const raw = JSON.parse(readFileSync(join(dir, "profiles.json"), "utf8"));
			if (raw?.version === 1) this.data = { version: 1, workers: raw.workers ?? {}, roots: raw.roots ?? {} };
		} catch {
			/* first run */
		}
	}

	static at(config: Config): Profiles {
		return new Profiles(config.profiles || join(userDir(), "orchestrator"));
	}

	worker(key: string, thinking?: string): Profile {
		return this.data.workers[key] ?? priorProfile(thinking);
	}

	root(model = "root"): RootProfile {
		return this.data.roots[model] ?? priorRoot();
	}

	/** Record a finished worker attempt (duration, turns, cost, startup) and its calibration. */
	observeAttempt(key: string, thinking: string | undefined, u: Usage, ms: number, est?: { ms: number }): void {
		const p = structuredClone(this.worker(key, thinking));
		const turns = Math.max(1, u.turns);
		p.turnS = observe(p.turnS, ms / 1000 / turns);
		const c = u.cost + (u.subscription ?? 0);
		if (!u.unpriced || c > 0) p.turnCost = observe(p.turnCost, c / turns);
		if (u.startupMs) p.startupS = observe(p.startupS, u.startupMs / 1000);
		if (est?.ms) p.calib = observe(p.calib, ms / est.ms);
		this.data.workers[key] = p;
		this.touch();
	}

	observeOutcome(key: string, thinking: string | undefined, kind: "first" | "rework", ok: boolean): void {
		const p = structuredClone(this.worker(key, thinking));
		const r = p[kind];
		p[kind] = { ok: Math.min(r.ok + (ok ? 1 : 0), 200), n: Math.min(r.n + 1, 200) };
		if (p[kind].n >= 200) p[kind] = { ok: Math.round(p[kind].ok * 0.9), n: 180 };
		this.data.workers[key] = p;
		this.touch();
	}

	observeRoot(model: string, turnS: number, cost: number, context: number): void {
		const r = structuredClone(this.root(model));
		if (turnS > 0) r.turnS = observe(r.turnS, turnS);
		if (cost > 0) r.turnCost = observe(r.turnCost, cost);
		if (context > 0) r.context = observe(r.context, context);
		this.data.roots[model] = r;
		this.touch();
	}

	/** Routing decisions and their outcomes, for later evaluation (append-only JSONL). */
	record(entry: Record<string, unknown>): void {
		try {
			mkdirSync(this.dir, { recursive: true });
			appendFileSync(join(this.dir, "routes.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
		} catch {
			/* best effort */
		}
	}

	private touch(): void {
		this.dirty = true;
		if (this.timer) return;
		this.timer = setTimeout(() => this.flush(), 500);
		this.timer.unref?.();
	}

	flush(): void {
		this.timer = undefined;
		if (!this.dirty) return;
		this.dirty = false;
		try {
			const file = join(this.dir, "profiles.json");
			mkdirSync(dirname(file), { recursive: true });
			const tmp = `${file}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
			renameSync(tmp, file);
		} catch {
			/* best effort */
		}
	}
}

// ------------------------------------------------------------------ pricing

export function priceFor(model: string | undefined, pricing: Record<string, Price>): Price | undefined {
	if (!model) return undefined;
	if (pricing[model]) return pricing[model];
	const prov = model.includes("/") ? model.slice(0, model.indexOf("/")) : "";
	return prov ? pricing[`${prov}/*`] : undefined;
}

/**
 * Apply configured model pricing and billing to a worker's usage: an explicit
 * price replaces the catalog estimate; subscription-billed usage moves to the
 * API-equivalent `subscription` field instead of spend.
 */
export function priceUsage(u: Usage, model: string | undefined, cfg: Pick<Config, "pricing" | "billing">): Usage {
	const out = { ...u };
	const p = priceFor(model, cfg.pricing);
	if (p) {
		out.cost = (u.input * p.input + u.output * p.output + u.cacheRead * (p.cacheRead ?? p.input) + u.cacheWrite * (p.cacheWrite ?? p.input)) / 1e6;
		out.unpriced = undefined;
	}
	const prov = model?.includes("/") ? model.slice(0, model.indexOf("/")) : undefined;
	if (prov && cfg.billing[prov] === "subscription") {
		out.subscription = (out.subscription ?? 0) + out.cost;
		out.cost = 0;
	}
	return out;
}

export function equivalent(u: Usage): number {
	return u.cost + (u.subscription ?? 0);
}

export function budgetCost(u: Usage, budget: Config["budget"]): number {
	return budget.mode === "api-equivalent" ? equivalent(u) : u.cost;
}

export function formatCost(u: Usage): string {
	const unknown = u.unpriced ? (u.cost ? "+?" : "?") : "";
	const sub = u.subscription ? ` (+$${u.subscription.toFixed(4)} subscription)` : "";
	return `$${u.cost.toFixed(4)}${unknown}${sub}`;
}

// ------------------------------------------------------------------ estimates

/** An estimate with uncertainty: cost $, time s, J = C + lambda*T, sd of J. */
export interface Est {
	C: number;
	T: number;
	J: number;
	sd: number;
	/** Probability the result is correct without root intervention. */
	p: number;
	notes?: string[];
}

export interface Econ {
	lambdaPerSec: number;
	mode: Config["mode"];
	concurrency: number;
	defectCost: number;
	/** Risk aversion: decisions use J + rho*sd. */
	rho: number;
	/** Minimum success probability for a worker configuration to count as adequate. */
	adequacy: Record<Risk, number>;
	/** Negligible-benefit threshold ($): delegation must beat direct by more. */
	epsilon: number;
	/** Relative threshold: delegation must beat direct by this fraction of J(direct) unless reliability improves. */
	relEpsilon: number;
}

export function econ(cfg: Config): Econ {
	const mode = cfg.mode;
	const base = mode === "quality" ? 0.8 : mode === "cost" ? 0.55 : 0.65;
	return {
		lambdaPerSec: cfg.lambda / 60,
		mode,
		concurrency: Math.max(1, cfg.concurrency),
		defectCost: cfg.defectCost * (mode === "quality" ? 3 : mode === "cost" ? 0.5 : 1),
		rho: mode === "quality" ? 0.5 : mode === "cost" ? 0 : 0.25,
		adequacy: { routine: base, substantial: base + 0.05, high: base + 0.1 },
		epsilon: 0.002,
		relEpsilon: mode === "cost" ? 0.05 : 0.1,
	};
}

export const J = (e: Econ, C: number, T: number) => C + e.lambdaPerSec * T;
const riskAdj = (e: Econ, x: Est) => x.J + e.rho * x.sd;

/** Size of a task: declared, or inferred from its criteria, scope and brief. */
export function taskSize(t: Pick<Task, "criteria" | "write" | "brief"> & { size?: Size }): Size {
	if (t.size) return t.size;
	const n = t.criteria.length + Math.max(0, t.write.length - 1) + Math.floor((t.brief?.length ?? 0) / 800);
	return n <= 1 ? "s" : n <= 4 ? "m" : n <= 8 ? "l" : "xl";
}

export interface Worker {
	role: string;
	thinking?: string;
	model: string;
	key: string;
	profile: Profile;
}

const CHECK_S = 5;
const VERIFY_TURNS = 3;
export const TOKENS_PER_TURN = 12_000;
/** Root output tokens written per planned task (coordination cost of planning). */
const PLAN_TOKENS_PER_TASK = 180;
const ROOT_OUT_PRICE = 10; // $/Mtok when unknown

/** Expected cost of one worker attempt of `turns` turns. */
function attempt(w: Profile, turns: number): { C: number; T: number; sdT: number } {
	const k = w.calib.mean > 0 ? w.calib.mean : 1;
	const T = (sumStartup(w) + turns * w.turnS.mean) * k;
	const sdT = Math.sqrt(sd(w.startupS) ** 2 + turns * sd(w.turnS) ** 2) * k + 0.3 * T;
	return { C: turns * w.turnCost.mean, T, sdT };
}
const sumStartup = (w: Profile) => w.startupS.mean;

/** Point estimate of one implement attempt (for estimated-vs-actual calibration and reserves). */
export function attemptEstimate(w: Profile, size: Size): { ms: number; cost: number } {
	const a = attempt(w, workerTurns(size));
	return { ms: Math.round(a.T * 1000), cost: a.C };
}

function needsVerifier(t: Pick<Task, "risk" | "criteria">): boolean {
	if (t.risk === "high") return true;
	return t.criteria.some((c) => !c.check && (t.risk === "substantial" || c.independent));
}

/** Probability a defect escapes acceptance (criteria judged without a command). */
function escape(t: Pick<Task, "risk" | "criteria">, p: number, verified: boolean): number {
	const judged = t.criteria.length ? t.criteria.filter((c) => !c.check).length / t.criteria.length : 1;
	return (1 - p) * judged * (verified ? 0.15 : 0.5);
}

/** One task delegated to worker `w`: execution, checks, verifier, expected recovery. */
export function estimateTask(e: Econ, t: Pick<Task, "risk" | "criteria" | "write" | "brief"> & { size?: Size }, w: Profile, root: RootProfile): Est {
	const turns = workerTurns(taskSize(t));
	const exec = attempt(w, turns);
	const checks = t.criteria.filter((c) => c.check).length * CHECK_S;
	const ver = needsVerifier(t) ? attempt(w, VERIFY_TURNS) : { C: 0, T: 0, sdT: 0 };
	const p1 = rate(w.first);
	const pr = rate(w.rework);
	// Recovery: a rework (shorter, same context) on failure; on a second failure root takes over.
	const rw = attempt(w, Math.ceil(turns * 0.5));
	const rt = Math.ceil(SIZE_TURNS[taskSize(t)] * 0.5) + 1;
	const rootFix = { C: rt * root.turnCost.mean, T: rt * root.turnS.mean };
	const recC = (1 - p1) * (rw.C + (1 - pr) * rootFix.C);
	const recT = (1 - p1) * (rw.T + checks + (1 - pr) * rootFix.T);
	const C = exec.C + ver.C + recC + escape(t, p1, needsVerifier(t)) * e.defectCost;
	const T = exec.T + checks + ver.T + recT;
	const sdJ = Math.hypot(e.lambdaPerSec * exec.sdT, e.lambdaPerSec * (1 - p1) * rw.T, sd(w.turnCost) * turns);
	return { C, T, J: J(e, C, T), sd: sdJ, p: p1 + (1 - p1) * pr };
}

/** Root doing the task itself: serial turns, context growth, self-run checks. */
export function estimateDirect(e: Econ, t: Pick<Task, "risk" | "criteria" | "write" | "brief"> & { size?: Size }, root: RootProfile, laterTurns = 6): Est {
	// Root starts with the conversation's context, so it needs fewer turns than a fresh worker.
	const turns = SIZE_TURNS[taskSize(t)];
	const checks = t.criteria.filter((c) => c.check).length * CHECK_S;
	const pRoot = 0.9;
	// Context-dependent cost: ~1.5k tokens per direct turn stay in root context for every later turn.
	const ctx = turns * 1500 * laterTurns * (root.cachePrice / 1e6);
	const C = turns * root.turnCost.mean + ctx + (1 - pRoot) * 0.5 * turns * root.turnCost.mean + escape(t, pRoot, false) * e.defectCost;
	const T = turns * root.turnS.mean + checks + (1 - pRoot) * 0.5 * turns * root.turnS.mean;
	const sdJ = Math.hypot(e.lambdaPerSec * Math.sqrt(turns) * sd(root.turnS), Math.sqrt(turns) * sd(root.turnCost)) + 0.2 * J(e, C, T);
	return { C, T, J: J(e, C, T), sd: sdJ, p: pRoot };
}

export interface PlanShape {
	tasks: (Pick<Task, "id" | "risk" | "criteria" | "write" | "brief" | "hard" | "required"> & { size?: Size })[];
	checks: number;
}

export interface RouteEstimate {
	direct: Est;
	orchestrate: Est;
	/** Expected J(delegate) - J(direct): negative favors delegation. */
	delta: number;
	sdDelta: number;
	/** Probability that delegation is actually cheaper (normal approximation). */
	pDelegateBetter: number;
	/** Largest coordination overhead (s) at which delegation would still break even. */
	maxOverheadS: number;
	choice: "direct" | "orchestrate";
	confident: boolean;
	/** Expected regret of deciding now: the value of more information (e.g. a classifier). */
	voi: number;
	reasons: string[];
	perTask: Record<string, { size: Size; worker: Est; direct: Est }>;
}

const phi = (z: number) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
export function Phi(z: number): number {
	// Abramowitz-Stegun 7.1.26 via erf.
	const t = 1 / (1 + 0.3275911 * Math.abs(z / Math.SQRT2));
	const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
	return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Critical path of task durations over hard deps, bounded below by work/concurrency. */
export function makespan(tasks: { id: string; hard: string[] }[], dur: Map<string, number>, concurrency: number): number {
	const ids = new Set(tasks.map((t) => t.id));
	const memo = new Map<string, number>();
	const by = new Map(tasks.map((t) => [t.id, t]));
	const cp = (id: string, seen = new Set<string>()): number => {
		if (memo.has(id)) return memo.get(id)!;
		if (seen.has(id)) return 0;
		seen.add(id);
		const t = by.get(id)!;
		const pre = t.hard.map((h) => h.split(":")[0]).filter((h) => ids.has(h));
		const v = (dur.get(id) ?? 0) + Math.max(0, ...pre.map((p) => cp(p, seen)));
		memo.set(id, v);
		return v;
	};
	const path = Math.max(0, ...tasks.map((t) => cp(t.id)));
	const work = [...dur.values()].reduce((a, b) => a + b, 0);
	return Math.max(path, work / concurrency);
}

/**
 * Compare doing the whole plan directly (root, serially) with delegating it
 * (planning turn, parallel workers on the critical path, verification,
 * expected recovery, root wake-ups and finalize).
 */
export function estimatePlan(e: Econ, plan: PlanShape, w: (t: PlanShape["tasks"][number]) => Profile, root: RootProfile, o: { planned?: boolean } = {}): RouteEstimate {
	const perTask: RouteEstimate["perTask"] = {};
	const durW = new Map<string, number>();
	let Cw = 0;
	let varW = 0;
	let Cd = 0;
	let Td = 0;
	let varD = 0;
	let pAll = 1;
	for (const t of plan.tasks) {
		const we = estimateTask(e, t, w(t), root);
		const de = estimateDirect(e, t, root);
		perTask[t.id] = { size: taskSize(t), worker: we, direct: de };
		durW.set(t.id, we.T);
		Cw += we.C;
		varW += we.sd ** 2;
		Cd += de.C;
		Td += de.T;
		varD += de.sd ** 2;
		pAll *= we.p;
	}
	const n = plan.tasks.length;
	// Coordination: one planning turn (output tokens scale with tasks), expected wake-ups, finalize.
	// Once the plan is written (at the gate) its cost is sunk and no longer counts.
	const planC = o.planned ? 0 : root.turnCost.mean + n * PLAN_TOKENS_PER_TASK * (ROOT_OUT_PRICE / 1e6);
	const planT = o.planned ? 0 : root.turnS.mean + (n * PLAN_TOKENS_PER_TASK) / 60;
	const wakes = 1 + (1 - pAll);
	const coordC = planC + wakes * root.turnCost.mean;
	const coordT = planT + wakes * root.turnS.mean + plan.checks * CHECK_S;
	const Tw = makespan(plan.tasks, durW, e.concurrency) + coordT;
	const orchestrate: Est = { C: Cw + coordC, T: Tw, J: J(e, Cw + coordC, Tw), sd: Math.sqrt(varW), p: pAll };
	const Tdir = Td + plan.checks * CHECK_S;
	const direct: Est = { C: Cd, T: Tdir, J: J(e, Cd, Tdir), sd: Math.sqrt(varD), p: 0.9 };
	const delta = riskAdj(e, orchestrate) - riskAdj(e, direct);
	const sdDelta = Math.hypot(orchestrate.sd, direct.sd) || 1e-9;
	const pDelegateBetter = Phi(-delta / sdDelta);
	const reasons: string[] = [];
	const eps = Math.max(e.epsilon, e.relEpsilon * direct.J);
	let choice: "direct" | "orchestrate" = delta < -eps ? "orchestrate" : "direct";
	if (delta < 0 && delta >= -eps) reasons.push(`benefit $${(-delta).toFixed(4)} is negligible (< ${Math.round(e.relEpsilon * 100)}% of direct)`);
	const parallel = n > 1 ? (Tw - coordT) / Math.max(1, [...durW.values()].reduce((a, b) => a + b, 0)) : 1;
	if (n > 1 && parallel > 0.9) reasons.push("no usable parallelism (tasks form a chain)");
	if (plan.tasks.some((t) => t.risk !== "routine" && t.criteria.some((c) => !c.check))) reasons.push("independent verification of judged criteria improves reliability");
	const confident = Math.abs(delta) > 2 * eps && (pDelegateBetter > 0.8 || pDelegateBetter < 0.2);
	// Expected loss of the current choice if it is wrong.
	const z = Math.abs(delta) / sdDelta;
	const voi = sdDelta * phi(z) - Math.abs(delta) * (1 - Phi(z));
	const maxOverheadS = Math.max(0, (direct.J - (orchestrate.J - e.lambdaPerSec * coordT - coordC)) / Math.max(1e-9, e.lambdaPerSec));
	if (choice === "orchestrate" && pDelegateBetter < 0.5) choice = "direct";
	return { direct, orchestrate, delta, sdDelta, pDelegateBetter, maxOverheadS, choice, confident, voi, reasons, perTask };
}

// ------------------------------------------------------------------ granularity

export interface Suggestion {
	kind: "merge" | "split" | "chain";
	tasks: string[];
	gain: number;
	text: string;
}

/**
 * Granularity advice: merge tasks too small to pay for a worker (a dependent
 * pair, or tiny siblings), split large multi-scope tasks when parallel slots
 * are free, and flag chains that only add coordination.
 */
export function granularity(e: Econ, plan: PlanShape, w: (t: PlanShape["tasks"][number]) => Profile): Suggestion[] {
	const out: Suggestion[] = [];
	const by = new Map(plan.tasks.map((t) => [t.id, t]));
	const dependents = new Map<string, string[]>();
	for (const t of plan.tasks) for (const h of t.hard) dependents.set(h.split(":")[0], [...(dependents.get(h.split(":")[0]) ?? []), t.id]);
	const overhead = (t: PlanShape["tasks"][number]) => {
		const p = w(t);
		return J(e, p.turnCost.mean * 2, p.startupS.mean + 2 * p.turnS.mean); // startup + re-reading context
	};
	const small = (t: PlanShape["tasks"][number]) => SIZE_TURNS[taskSize(t)] <= SIZE_TURNS.s;
	for (const t of plan.tasks) {
		const deps = t.hard.map((h) => h.split(":")[0]).filter((h) => by.has(h));
		if (deps.length === 1 && (dependents.get(deps[0]) ?? []).length === 1) {
			const p = by.get(deps[0])!;
			if (small(t) || small(p)) {
				const gain = overhead(t);
				out.push({ kind: "merge", tasks: [p.id, t.id], gain, text: `merge ${p.id}+${t.id}: ${t.id} only waits on ${p.id} and one is small; saves a worker startup and handoff (~$${gain.toFixed(4)})` });
			}
		}
	}
	const tiny = plan.tasks.filter((t) => taskSize(t) === "xs" && !t.hard.length);
	if (tiny.length >= 2) {
		const gain = tiny.slice(1).reduce((a, t) => a + overhead(t), 0);
		out.push({ kind: "merge", tasks: tiny.map((t) => t.id), gain, text: `bundle tiny tasks ${tiny.map((t) => t.id).join(",")} into one assignment (~$${gain.toFixed(4)})` });
	}
	for (const t of plan.tasks) {
		const sz = taskSize(t);
		const tops = new Set(t.write.map((p) => p.split("/")[0]));
		if ((sz === "l" || sz === "xl") && tops.size >= 2 && plan.tasks.length < e.concurrency) {
			const p = w(t);
			const saved = (workerTurns(sz) * p.turnS.mean) / 2 - p.startupS.mean;
			const gain = e.lambdaPerSec * saved - p.turnCost.mean * 2;
			if (gain > e.epsilon) out.push({ kind: "split", tasks: [t.id], gain, text: `split ${t.id} by scope (${[...tops].join(", ")}) to run in parallel (~$${gain.toFixed(4)} faster)` });
		}
	}
	return out.sort((a, b) => b.gain - a.gain);
}

// ------------------------------------------------------------------ worker choice and retries

/** Candidate worker configurations: implementers x efforts, filtered by permissions. */
export function candidates(cfg: Config, roles: Map<string, Role>, modelOf: (r: Role) => string, profiles: Profiles, prefer?: string): Worker[] {
	const names = prefer ? [prefer] : cfg.implementers.length ? cfg.implementers : [cfg.implementer];
	const out: Worker[] = [];
	for (const name of names) {
		const r = roles.get(name);
		if (!r || r.readOnly) continue;
		const model = modelOf(r);
		if (!modelAllowed(model, cfg.models)) continue;
		const efforts: (Thinking | undefined)[] = prefer || !cfg.efforts.length ? [r.thinking] : cfg.efforts;
		for (const th of efforts) {
			const key = `${model}|${th ?? "-"}`;
			out.push({ role: name, thinking: th, model, key, profile: profiles.worker(key, th) });
		}
	}
	return out;
}

/** Cheapest adequate worker for a task (min risk-adjusted J among those meeting the adequacy bar). */
export function chooseWorker(e: Econ, t: Pick<Task, "risk" | "criteria" | "write" | "brief"> & { size?: Size }, cands: Worker[], root: RootProfile): { w: Worker; est: Est; why: string } | undefined {
	if (!cands.length) return undefined;
	const scored = cands.map((w) => ({ w, est: estimateTask(e, t, w.profile, root) }));
	const bar = e.adequacy[t.risk];
	const adequate = scored.filter((s) => rate(s.w.profile.first) >= bar);
	const pool = adequate.length ? adequate : scored;
	pool.sort((a, b) => riskAdj(e, a.est) - riskAdj(e, b.est));
	const best = pool[0];
	const why = cands.length === 1 ? "only candidate" : `${adequate.length ? "cheapest adequate" : "none meets the adequacy bar; best expected"} of ${cands.length} (J $${best.est.J.toFixed(4)}, p ${rate(best.w.profile.first).toFixed(2)})`;
	return { ...best, why };
}

export interface RetryDecision {
	action: "retry" | "escalate-effort" | "root";
	/** For escalate-effort: the configuration to use. */
	worker?: Worker;
	why: string;
}

/**
 * After a failed attempt: forward-looking expected cost to completion of each
 * option (rework with the same worker, a fresh stronger configuration, or
 * handing the task to root). Spent cost is ignored; failures only lower the
 * estimated success probability of repeating the same thing.
 */
export function decideRetry(
	e: Econ,
	t: Pick<Task, "risk" | "criteria" | "write" | "brief"> & { size?: Size },
	same: Worker | undefined,
	stronger: Worker[],
	root: RootProfile,
	failures: number,
): RetryDecision {
	const turns = workerTurns(taskSize(t));
	const rootTake = estimateDirect(e, t, root);
	// Root handling it: one wake-up turn plus the direct estimate.
	const Jroot = rootTake.J + J(e, root.turnCost.mean, root.turnS.mean);
	const opts: { action: RetryDecision["action"]; worker?: Worker; Jx: number; p: number }[] = [];
	if (same) {
		const p = rate(same.profile.rework) * 0.8 ** Math.max(0, failures - 1);
		const a = attempt(same.profile, Math.ceil(turns * 0.5));
		opts.push({ action: "retry", worker: same, p, Jx: J(e, a.C, a.T) + (1 - p) * Jroot });
	}
	for (const w of stronger) {
		const p = rate(w.profile.first);
		const a = attempt(w.profile, turns);
		opts.push({ action: "escalate-effort", worker: w, p, Jx: J(e, a.C, a.T) + (1 - p) * Jroot });
	}
	opts.sort((a, b) => a.Jx - b.Jx);
	const best = opts[0];
	if (!best || best.Jx >= Jroot) {
		return { action: "root", why: `retry has negative expected value: best option ${best ? `${best.action} J $${best.Jx.toFixed(4)} (p ${best.p.toFixed(2)})` : "none"} >= root takes over J $${Jroot.toFixed(4)}` };
	}
	return { action: best.action, worker: best.worker, why: `${best.action} J $${best.Jx.toFixed(4)} (p ${best.p.toFixed(2)}) < root J $${Jroot.toFixed(4)}` };
}

// ------------------------------------------------------------------ budgets

export interface Remaining {
	/** Expected cost/time of the open required work (incl. final checks): the reserve. */
	required: { C: number; T: number; tokens: number };
	optional: { C: number; T: number; tokens: number };
}

/** Forward estimate of the remaining work in the ledger. */
export function remaining(e: Econ, d: LedgerData, w: (t: Task) => Profile, root: RootProfile): Remaining {
	const r: Remaining = { required: { C: 0, T: 0, tokens: 0 }, optional: { C: 0, T: 0, tokens: 0 } };
	const required = requiredWork(d);
	for (const t of Object.values(d.tasks)) {
		if (t.phase === "done" || t.phase === "cancelled") continue;
		const est = t.candidate ? { C: needsVerifier(t) ? attempt(w(t), VERIFY_TURNS).C : 0, T: t.criteria.length * CHECK_S } : estimateTask(e, t, w(t), root);
		const bucket = required.has(t.id) ? r.required : r.optional;
		bucket.C += est.C;
		bucket.T += est.T;
		bucket.tokens += workerTurns(taskSize(t)) * TOKENS_PER_TURN;
	}
	r.required.T += d.project.checks.length * CHECK_S;
	return r;
}

export function formatEst(x: Est): string {
	return `J $${x.J.toFixed(4)} (C $${x.C.toFixed(4)} + T ${Math.round(x.T)}s) ±${x.sd.toFixed(4)}`;
}

// ------------------------------------------------------------------ route advice (before planning)

export interface RouteFeatures {
	/** Independently testable parts. */
	parts: number;
	/** Effort per part. */
	size: Size;
	coupling: "low" | "high";
	risk: Risk;
	/** Can commands decide acceptance (tests, scripts)? */
	checks: boolean;
	/** Needs reasoning beyond root's own (novel algorithm, subtle design). */
	hard?: boolean;
	/** Observation-heavy (large logs, wide exploration) that would bloat root context. */
	observation?: "low" | "high";
}

export interface RouteAdvice {
	strategy: Strategy;
	deterministic: boolean;
	why: string[];
	direct: Est;
	delegate?: Est;
	estimate?: RouteEstimate;
}

/**
 * Pre-plan routing among direct / single worker / consultation / full
 * orchestration. Obvious cases are decided by rule (no estimate needed);
 * the rest by expected J with uncertainty.
 */
export function routeAdvice(e: Econ, f: RouteFeatures, w: Profile, root: RootProfile): RouteAdvice {
	const crit = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, text: "criterion", version: 1, check: f.checks ? "check" : undefined }));
	const one = { risk: f.risk, criteria: crit(2), write: ["x"], brief: "", size: f.size };
	const joint = f.coupling === "high" || f.parts <= 1;
	const tasks = joint
		? [{ id: "T1", hard: [], required: true, ...one, size: scale(f.size, f.parts) }]
		: Array.from({ length: f.parts }, (_, i) => ({ id: `T${i + 1}`, hard: [], required: true, ...one, write: [`p${i}`] }));
	const est = estimatePlan(e, { tasks, checks: 0 }, () => w, root);
	const direct = est.direct;
	if (f.observation === "high") {
		// Observation stays in root context for every later turn.
		const extra = 20_000 * 6 * (root.cachePrice / 1e6) * Math.max(1, f.parts);
		direct.C += extra;
		direct.J += extra;
	}
	if (f.hard) return { strategy: "consult", deterministic: true, why: ["needs reasoning beyond root: consult a stronger reasoner, then act on its answer"], direct };
	const obvious = f.parts <= 1 && SIZE_TURNS[f.size] <= SIZE_TURNS.s && f.observation !== "high";
	if (obvious) return { strategy: "direct", deterministic: true, why: ["one small change: a worker's startup and handoff cost more than doing it"], direct };
	est.delta = est.orchestrate.J + e.rho * est.orchestrate.sd - (direct.J + e.rho * direct.sd);
	const delegate = est.delta < -Math.max(e.epsilon, e.relEpsilon * direct.J) && Phi(-est.delta / (Math.hypot(est.orchestrate.sd, direct.sd) || 1e-9)) >= 0.5;
	const why = [`delegate ${formatEst(est.orchestrate)} vs direct ${formatEst(direct)}`, ...est.reasons];
	if (f.coupling === "high" && f.parts > 1) why.push("tightly coupled parts belong in one assignment");
	if (!delegate) return { strategy: "direct", deterministic: false, why, direct, delegate: est.orchestrate, estimate: est };
	return { strategy: tasks.length > 1 ? "orchestrate" : "single", deterministic: false, why, direct, delegate: est.orchestrate, estimate: est };
}

function scale(s: Size, k: number): Size {
	const i = SIZES.indexOf(s) + (k >= 4 ? 2 : k >= 2 ? 1 : 0);
	return SIZES[Math.min(SIZES.length - 1, i)];
}

/** Price both bounded Sol efforts using independently learned profiles. */
export function solEstimates(profiles: Profiles, model: string) {
	const estimate = (effort: "medium" | "high") => attemptEstimate(profiles.worker(model + "|" + effort, effort), "s");
	return { medium: estimate("medium"), high: estimate("high") };
}

export interface ConsultationOptions {
	size?: Size;
	coupling?: "low" | "high";
	hard?: boolean;
	independentReview?: boolean;
	distinct?: string;
}

export interface ConsultationDecision {
	route: "direct" | "single" | "batch";
	selected: number[];
	reason: string;
	estimates: Record<"direct" | "single" | "batch", { C: number; T: number; J: number }>;
}

/** Evaluate the actual worker profiles and the scheduler's parallel capacity.
 * Keep unrelated questions separate. A common input is evidence of overlap,
 * unless the caller supplies distinct scopes or requests independent review. */
export function consultationRoute(e: Econ, requests: { task: string; role: string; cwd?: string; profile: Profile }[],
	root: RootProfile, options: ConsultationOptions = {}, forced?: "direct" | "orchestrate"): ConsultationDecision {
	const size = options.size ?? "s";
	const first = requests[0];
	const files = (s: string): string[] => s.match(/(?:[\w.-]*\/)+[\w.-]+|[\w-]+\.[\w-]+/g) ?? [];
	const shared = requests.length > 1 && requests.every((r) => r.cwd === first.cwd) &&
		(requests.every((r) => r.task.trim() === first.task.trim()) ||
			files(first.task).some((path) => requests.every((r) => files(r.task).includes(path))));
	const coupled = options.coupling === "high" || shared;
	const hard = options.hard || requests.some((r) => ["large", "xlarge"].includes(r.role));
	const preferred = requests.findIndex((r) => hard ? ["large", "xlarge"].includes(r.role) : r.role === "small-scout");
	const i = Math.max(0, preferred);
	const advice = routeAdvice(e, { parts: coupled ? 1 : requests.length, size, risk: "routine", checks: false,
		coupling: coupled ? "high" : "low", hard }, requests[i].profile, root);
	const point = (C: number, T: number) => ({ C, T, J: J(e, C, T) });
	const one = attempt(requests[i].profile, workerTurns(size));
	const lanes = Array(Math.max(1, Math.min(requests.length, e.concurrency))).fill(0);
	let cost = 0;
	for (const r of requests) {
		const a = attempt(r.profile, workerTurns(size));
		cost += a.C;
		lanes[lanes.indexOf(Math.min(...lanes))] += a.T;
	}
	const estimates = { direct: point(advice.direct.C, advice.direct.T), single: point(one.C, one.T), batch: point(cost, Math.max(...lanes)) };
	const all = requests.map((_, j) => j);
	const choose = (selected: number[], reason: string): ConsultationDecision => ({
		route: !selected.length ? "direct" : selected.length === 1 ? "single" : "batch", selected, reason, estimates,
	});
	if (options.independentReview) return choose(all, "Independent review explicitly requested");
	if (forced === "direct") return choose([], "Direct work requested");
	if (options.distinct?.trim()) return choose(all, "Caller identified distinct investigations");
	if (forced !== "orchestrate" && !hard && options.size && advice.strategy === "direct" && (size === "xs" || estimates.direct.J <= estimates.single.J))
		return choose([], size === "xs" ? "One small question avoids a worker handoff" : "Direct work has lower estimated cost including time");
	if (coupled && requests.length > 1 && estimates.single.J <= estimates.batch.J)
		return choose([i], hard ? "One strong reasoner for a coupled problem" : "One scout for overlapping discovery");
	return choose(all, requests.length === 1 ? "One bounded consultation" : "Independent investigations");
}
