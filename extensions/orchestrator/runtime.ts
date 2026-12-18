import { type ConsultationPacket, evidencePrompt, extractEvidence, isSol, parseConsultationResult, questionKey, solPrompt, validatePacket } from "./consultation.ts";
/**
 * Orchestration runtime: event-driven scheduler and automatic control loop.
 *
 * Root submits a plan; the runtime then performs every deterministic step without
 * another root inference turn:
 *
 *   READY task -> enqueue implement attempt (assignment generated from the task record)
 *   queued     -> start when a slot (global/provider/model/role) and all locks are free
 *   completion -> record (idempotent), capture scoped revision, release locks
 *              -> run declared checks (machine-observed evidence)
 *              -> ingest structured worker criteria (assessment evidence)
 *              -> dispatch an independent verifier when policy requires it
 *              -> rework automatically on failure within the retry budget
 *              -> accept automatically when every gap is closed and policy allows
 *              -> unlock consumers and refill slots immediately
 *
 * Root is woken only by attention events: exhausted retries, escalations,
 * acceptance it must adjudicate, contradictions, drift, or plan completion.
 */
import { TrialUsage } from "./usage.ts";
import { attemptReport, bounded, taskReport, type Detail } from "./report.ts";
import { spawn } from "node:child_process";
import { accessSync, constants, createWriteStream, existsSync, realpathSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { delimiter, join, relative, resolve } from "node:path";
import { createWorktree, mergeWorktree, removeWorktree, type Worktree } from "./worktree.ts";
import {
	acceptanceGaps,
	activeAttempts,
	activeProbes,
	artifactPaths,
	closure,
	inFocus,
	requiredWork,
	checkingTask,
	checkScopes,
	depPath,
	depRevision,
	digest,
	after,
	type Attempt,
	type Completion,
	criterionStatus,
	depTask,
	explainBlocked,
	formatTask,
	Ledger,
	type LedgerData,
	LedgerError,
	pendingAfter,
	pinValid,
	type Plan,
	type Probe,
	projectGaps,
	type Purpose,
	reverseIndex,
	summary,
	type Task,
	taskState,
	unsatisfiable,
	type Usage,
	unpinnedAfter,
	ops,
} from "./ledger.ts";
import { capture, caseInsensitive, makeManifest, changedPaths, diff, formatDiff, inScope, type Manifest, normalizeScope, overlaps, short, SnapshotError, workspaceRoot } from "./manifest.ts";
import { type Config, modelAllowed, type Role, type Thinking } from "./roles.ts";
import {
	attemptEstimate,
	budgetCost,
	equivalent,
	consultationRoute,
	solEstimates,
	type ConsultationOptions,
	candidates,
	chooseWorker,
	decideRetry,
	econ,
	estimatePlan,
	formatCost,
	formatEst,
	granularity,
	type PlanShape,
	priceUsage,
	type Profile,
	Profiles,
	remaining,
	type RouteEstimate,
	taskSize,
	TOKENS_PER_TURN,
	workerTurns,
	type Worker,
} from "./economics.ts";
import { addUsage, emptyUsage, formatUsage, isRateLimit, runWorker, stopProcessGroup, type WorkerResult } from "./worker.ts";

export interface RuntimeEvent {
	seq: number;
	at: number;
	text: string;
	task?: string;
	/** Needs a root decision. */
	attention: boolean;
}

export interface ConsultRequest {
	role: string;
	task?: string;
	consultation?: ConsultationPacket;
	prepareEvidence?: boolean;
	requiredTools?: string[];
	worker?: string;
	cwd?: string;
	candidateCheck?: string;
}

export interface RuntimeOptions {
	usageFile?: string;
	cwd: string;
	stateDir: string;
	config: Config;
	roles: Map<string, Role>;
	defaultModel?: string;
	/** Called (debounced) when attention events arrive while nobody is waiting. */
	onAttention?: (events: RuntimeEvent[]) => void;
	/** Test hook: replaces worker subprocesses. */
	runWorker?: typeof runWorker;
	/** Empirical cost/latency profiles (default: config.profiles or the user dir). */
	profiles?: Profiles;
}

interface Waiter {
	mode: "any" | "all";
	from: number;
	resolve: () => void;
}

const EST_DEFAULT_MS = 90_000;
const MAX_INPUT_RESTARTS = 2;

/** Resolve only a bare Python launcher, never rewrite arguments, paths or shell expressions. */
export function pythonCheck(command: string, cwd: string, path = process.env.PATH): string {
	const match = /^(\s*(?:PYTHONDONTWRITEBYTECODE=1\s+)?)(python3?)(?=\s|$)/.exec(command);
	if (!match || path === undefined) return command;
	const available = (name: string) => path.split(delimiter).some((dir) => {
		const file = resolve(cwd, dir, name);
		try {
			accessSync(file, constants.X_OK);
			return statSync(file).isFile();
		} catch { return false; }
	});
	if (available(match[2])) return command;
	if (match[2] === "python" && available("python3")) return match[0] + "3" + command.slice(match[0].length);
	throw new LedgerError(`Missing check launcher ${match[2]} on PATH. Provide an available interpreter before dispatch.`);
}

function missingCommand(x: { exitCode: number; tail: string }) {
	return x.exitCode === 127 && /(?:command not found|: not found|no such file or directory)/i.test(x.tail);
}

export class Runtime {
	readonly ledger: Ledger;
	readonly cwd: string;
	readonly stateDir: string;
	config: Config;
	roles: Map<string, Role>;
	defaultModel?: string;
	root = "";
	isGit = false;
	/** Automatic scheduling of READY tasks is on (after execute). */
	auto = false;
	/** Restrict automatic scheduling to these tasks (and their dependency closure), if set. */
	get focus(): Set<string> | undefined {
		const ids = this.snapshot?.project.execution?.focus;
		return ids?.length ? new Set(ids) : undefined;
	}
	readonly events: RuntimeEvent[] = [];
	private seq = 0;
	private waiters: Waiter[] = [];
	private controllers = new Map<string, AbortController>();
	private running = new Map<string, Promise<void>>();
	private pumping = false;
	private finalizing = false;
	/** A cancelled worker may still be exiting after the ledger releases its locks. */
	private draining = new Set<string>();
	private pumpAgain = false;
	private cooldown = new Map<string, number>();
	private infraTries = new Map<string, number>();
	private pumpTimer?: NodeJS.Timeout;
	private lastStall = "";
	private lastBudget = "";

	/** Budget enforcement over total worker usage. */
	overBudget(d: LedgerData): string | undefined {
		const b = this.config.budget;
		if (!b || (!b.cost && !b.tokens && !b.seconds)) return undefined;
		const u = this.spent(d);
		const cost = budgetCost(u, b);
		if (b.cost && b.mode === "api-equivalent" && (u.unpriced || u.missingUsage)) return "API-equivalent cost unknown; configure pricing";
		if (b.cost && cost >= b.cost) return `cost $${cost.toFixed(2)}${u.unpriced ? "+unknown" : ""} >= $${b.cost}`;
		const tok = u.input + u.output + u.cacheRead + u.cacheWrite;
		if (b.tokens && tok >= b.tokens) return `tokens ${tok} >= ${b.tokens}`;
		const el = this.elapsed(d);
		if (b.seconds && el >= b.seconds) return `time ${Math.round(el)}s >= ${b.seconds}s`;
		return undefined;
	}

	/** Seconds since the project's first plan. */
	elapsed(d: LedgerData): number {
		const at = d.project.route?.at ?? Object.values(d.tasks).map((t) => t.createdAt).sort()[0];
		return at ? (Date.now() - Date.parse(at)) / 1000 : 0;
	}

	/** Worker plus root usage: what the budget and the cost model count. */
	spent(d: LedgerData): Usage {
		return addUsage(this.usage(d), this.rootUsage);
	}

	private reservation(d: LedgerData, a: Attempt) {
		const key = this.workerKey(a);
		const size = a.task && a.purpose === "implement" ? taskSize(d.tasks[a.task]) : "xs";
		const est = a.est ?? attemptEstimate(this.profiles.worker(key.key, key.thinking), size);
		return { ...est, tokens: workerTurns(size) * TOKENS_PER_TURN };
	}

	private reserved(d: LedgerData, required = requiredWork(d)) {
		let cost = 0, tokens = 0, optionalCost = 0, optionalTokens = 0;
		for (const a of Object.values(d.attempts)) {
			if (a.status !== "RUNNING") continue;
			const est = this.reservation(d, a);
			cost += est.cost;
			tokens += est.tokens;
			if (!a.task || !required.has(a.task)) {
				optionalCost += est.cost;
				optionalTokens += est.tokens;
			}
		}
		return { cost, tokens, optionalCost, optionalTokens };
	}

	/** Reserve estimates for concurrent attempts. A single required worker can
	 * still make progress under a conservative estimate until actual spend hits the limit. */
	private reserveHold(d: LedgerData, a: Attempt): string | undefined {
		const b = this.config.budget;
		if (!b.cost && !b.tokens && !b.seconds) return undefined;
		const own = this.reservation(d, a);
		const u = this.spent(d);
		const tok = u.input + u.output + u.cacheRead + u.cacheWrite;
		const required = requiredWork(d);
		const r = this.reserved(d, required);
		const cost = budgetCost(u, b);
		if (a.task ? !required.has(a.task) : b.mode === "api-equivalent") {
			const rem = remaining(this.econ, d, (x) => this.profileFor(x), this.profiles.root(this.rootModel));
			// remaining() includes running required tasks. Do not reserve those twice.
			if (b.cost && cost + r.optionalCost + rem.required.C + own.cost > b.cost) return `cost reserve for required work ($${rem.required.C.toFixed(3)})`;
			if (b.tokens && tok + r.optionalTokens + rem.required.tokens + own.tokens > b.tokens) return `token reserve for required work (${rem.required.tokens})`;
			if (b.seconds && this.elapsed(d) + rem.required.T + own.ms / 1000 > b.seconds) return `time reserve for required work (${Math.round(rem.required.T)}s)`;
		}
		if (r.tokens) {
			if (b.cost && cost + r.cost + own.cost > b.cost) return "cost reserved for running attempts";
			if (b.tokens && tok + r.tokens + own.tokens > b.tokens) return "tokens reserved for running attempts";
		}
		return undefined;
	}

	private notifyTimer?: NodeJS.Timeout;
	private notifyFrom = 0;
	private onAttention?: (events: RuntimeEvent[]) => void;
	private run: typeof runWorker;
	/** Last committed ledger state (sync reads for guards). */
	snapshot: LedgerData | null = null;
	private ready: Promise<void> | null = null;
	/** Per-attempt pre-dispatch workspace manifests (for change attribution). */
	private before = new Map<string, Manifest>();
	private progress = new Map<string, string>();
	onProgress?: () => void;

	constructor(o: RuntimeOptions) {
		this.trial = new TrialUsage(o.usageFile);
		this.cwd = o.cwd;
		this.stateDir = o.stateDir;
		this.config = o.config;
		this.roles = o.roles;
		this.defaultModel = o.defaultModel;
		this.onAttention = o.onAttention;
		this.run = o.runWorker ?? runWorker;
		this.ledger = new Ledger(o.stateDir, undefined, true);
		this.profiles = o.profiles ?? Profiles.at(o.config);
	}

	readonly trial: TrialUsage;
	readonly profiles: Profiles;
	/** Root's own usage this session (observed from its turns), for coordination cost accounting. */
	rootUsage: Usage = emptyUsage();
	rootModel = "root";
	/** Session-level route forced by the user (/route), overriding config.route. */
	forceRoute?: "auto" | "direct" | "orchestrate";

	get econ() {
		return econ(this.config);
	}

	/** Load, migrate/validate, and recover orphaned work from a previous process. */
	init(): Promise<void> {
		this.ready ??= (async () => {
			const ws = await workspaceRoot(this.cwd);
			this.root = ws.root;
			this.isGit = ws.git;
			await this.ledger.load();
			// No ledger yet (direct work, consults only so far): create nothing until something is planned.
			if (!existsSync(this.ledger.file)) {
				this.snapshot = await this.ledger.read((d) => d);
				return;
			}
			// Older ledgers have no execution field. Only interrupted task work
			// implies a plan was running, never a standalone consultation.
			const interrupted = await this.read((d) => Object.values(d.attempts).some(
				(a) => a.task && (a.status === "RUNNING" || a.status === "QUEUED"),
			) || Object.values(d.tasks).some((t) => t.checking));
			const rec = await this.mutate((d) => {
				const r = ops.recover(d, this.ledger.runtime);
				return r.join("; ") || "recovered: nothing";
			}, "recover");
			// Older ledgers stored only the manifest digest. Reconstruct paths only
			// for matching bytes, before any queued work can use an artifact.
			const recovered = this.snapshot!;
			const paths = new Map<string, string[]>();
			for (const t of Object.values(recovered.tasks)) {
				const rid = t.accepted?.revision ?? t.candidate;
				const rev = rid && recovered.revisions[rid];
				if (!rev || rev.outputPaths || rev.outputs.startsWith("legacy:")) continue;
				const m = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit }).catch(() => undefined);
				if (m?.digest === rev.outputs) paths.set(rev.id, this.outputPaths(m));
			}
			if (paths.size || Object.keys(recovered.published).length ||
				Object.values(recovered.tasks).some((t) => [...t.hard, ...after(t)].some((dep) => depPath(dep) !== undefined))) {
				await this.mutate((d) => {
					for (const [rid, names] of paths) d.revisions[rid].outputPaths = names;
					ops.reconcileArtifacts(d);
				}, "recover artifacts");
			}
			for (const n of this.ledger.notices) this.emit(n, { attention: true });
			if (rec !== "recovered: nothing") this.emit(rec, { attention: false });
			const d = this.snapshot!;
			this.rootUsage = d.project.rootUsage ?? emptyUsage();
			const intent = d.project.execution;
			const queued = Object.values(d.attempts).some((a) => a.status === "QUEUED");
			this.auto = d.project.state === "OPEN" && (!!intent || interrupted);
			if (this.auto || queued) void this.pump();
		})();
		return this.ready;
	}

	normalize = (p: string): string => normalizeScope(this.root || this.cwd, p, this.cwd);

	async mutate<T>(fn: (d: LedgerData) => T, type = "op"): Promise<T> {
		const r = await this.ledger.mutate(fn, type);
		this.snapshot = await this.ledger.read((d) => d);
		this.trial.save(this.snapshot);
		return r;
	}

	read<T>(fn: (d: LedgerData) => T): Promise<T> {
		return this.ledger.read(fn);
	}

	// ------------------------------------------------------------------ events

	emit(text: string, o: { task?: string; attention?: boolean } = {}): void {
		const ev: RuntimeEvent = { seq: ++this.seq, at: Date.now(), text, task: o.task, attention: !!o.attention };
		this.events.push(ev);
		if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
		this.wake();
		if (ev.attention && this.waiters.length === 0 && this.onAttention) this.scheduleNotify();
	}

	private scheduleNotify(): void {
		if (this.notifyTimer) return;
		this.notifyFrom ||= this.seq - 1;
		this.notifyTimer = setTimeout(() => {
			this.notifyTimer = undefined;
			const evs = this.events.filter((e) => e.seq > this.notifyFrom);
			this.notifyFrom = this.seq;
			if (evs.some((e) => e.attention)) this.onAttention?.(evs);
		}, 750);
		this.notifyTimer.unref?.();
	}

	eventsSince(seq: number): RuntimeEvent[] {
		return this.events.filter((e) => e.seq > seq);
	}

	get cursor(): number {
		return this.seq;
	}

	private wake(): void {
		for (const w of [...this.waiters]) {
			if (w.mode === "any" && this.events.some((e) => e.seq > w.from && (e.attention || /SUCCEEDED|FAILED|DONE/.test(e.text)))) {
				this.waiters.splice(this.waiters.indexOf(w), 1);
				w.resolve();
			}
		}
		if (this.idle()) {
			for (const w of this.waiters.splice(0)) w.resolve();
		}
	}

	/** No running/queued work and no automatic work left to start. */
	idle(): boolean {
		if (this.running.size || this.pumping || this.checkRuns.size) return false;
		const d = this.snapshot;
		if (!d) return true;
		if (Object.values(d.attempts).some((a) => a.status === "RUNNING")) return false;
		if (Object.values(d.tasks).some((t) => t.checking)) return false;
		// Queued work that cannot start (budget hold or a detected stall) is settled: root must decide.
		const held = !!this.overBudget(d);
		// Optional work held back to protect the required-work reserve is settled too.
		const queued = Object.values(d.attempts).filter((a) => a.status === "QUEUED" && inFocus(d, a.task) && !(this.reserveNoted.has(a.id) && this.reserveHold(d, a)));
		if (queued.length && !held) {
			const cooling = [...this.cooldown.values()].some((t) => t > Date.now());
			const stalled = this.lastStall !== "" && this.lastStall === queued.map((a) => `${a.id}${a.task ? `(${a.task})` : ""}`).join(",");
			if (cooling || !stalled) return false;
		}
		if (d.project.state === "OPEN" && !held && this.autoCandidates(d).some((t) => !this.queueFull(d, t))) return false;
		return true;
	}

	/** Block until an event of interest (any), or until all work drains (all); abortable; optional timeout. */
	wait(mode: "any" | "all", signal?: AbortSignal, timeoutMs = 0): Promise<"done" | "event" | "timeout" | "aborted"> {
		if (this.stopping || signal?.aborted) return Promise.resolve("aborted");
		if (this.idle()) return Promise.resolve("done");
		return new Promise((resolve) => {
			let timer: NodeJS.Timeout | undefined;
			const w: Waiter = {
				mode,
				from: this.seq,
				resolve: () => {
					if (timer) clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					resolve(this.stopping ? "aborted" : this.idle() ? "done" : "event");
				},
			};
			const onAbort = () => {
				this.waiters.splice(this.waiters.indexOf(w), 1);
				if (timer) clearTimeout(timer);
				resolve("aborted");
			};
			if (timeoutMs > 0) {
				timer = setTimeout(() => {
					const i = this.waiters.indexOf(w);
					if (i >= 0) this.waiters.splice(i, 1);
					signal?.removeEventListener("abort", onAbort);
					resolve("timeout");
				}, timeoutMs);
			}
			signal?.addEventListener("abort", onAbort, { once: true });
			this.waiters.push(w);
		});
	}

	// ------------------------------------------------------------------ plan / execute

	async plan(plan: Plan & { route?: { strategy: "orchestrate" | "direct"; reason?: string } }, o: { strategy?: string; preview?: boolean } = {}): Promise<string> {
		await this.init();
		// Bind the actual command in the spec, worker brief and observed evidence.
		plan = structuredClone(plan);
		let substituted = false;
		const prepare = (cmd: string) => {
			const resolved = pythonCheck(cmd, this.cwd);
			if (resolved !== cmd) substituted = true;
			return resolved;
		};
		for (const task of plan.tasks ?? []) for (const c of task.criteria ?? task.acceptance ?? []) {
			if (typeof c !== "string" && c.check) c.check = prepare(c.check);
		}
		plan.checks = plan.checks?.map((c) => typeof c === "string" ? prepare(c) : { ...c, check: prepare(c.check ?? c.text) });
		const launcher = substituted ? " (python unavailable, using python3)" : "";
		// Ablation: no independent review. Every task is routine; probes are off below.
		if (this.config.verification === "off" && plan.tasks) plan = { ...plan, tasks: plan.tasks.map((t) => ({ ...t, risk: "routine" as const })) };
		if (this.config.verification === "strict" && plan.tasks) {
			plan = { ...plan, tasks: plan.tasks.map((t) => ({
				...t, criteria: (t.criteria ?? t.acceptance ?? []).map((c) =>
					typeof c === "string" ? { text: c, independent: true } : c.check ? c : { ...c, independent: true }),
			})) };
		}
		const iso = (plan.tasks ?? []).filter((t) => t.isolate).map((t) => t.id);
		if (iso.length && !this.isGit) throw new LedgerError(`isolate needs a git repository: ${iso.join(",")}`);
		const roles = new Set(this.roles.keys());
		if (o.preview) {
			// Do not run the route classifier, mutate the ledger, or feed an active scheduler.
			const draft = structuredClone(this.snapshot!);
			const events = ops.plan(draft, plan, { normalize: this.normalize, roles });
			return [`preview v${draft.project.planVersion}: ${events}${launcher}`, ...planWarnings(draft)].join("\n");
		}
		const first = !Object.keys(this.snapshot!.tasks).length;
		const gate = first ? await this.gate(plan, o.strategy) : undefined;
		const abort: string[] = [];
		const ev = await this.mutate((d) => {
			for (const id of plan.remove ?? []) {
				if (d.tasks[id]) abort.push(...activeAttempts(d, d.tasks[id]).filter((a) => a.status === "RUNNING").map((a) => a.id));
			}
			const out = ops.plan(d, plan, { normalize: this.normalize, roles });
			if (gate) d.project.route = gate.record;
			return out;
		}, "plan");
		this.abortWorkers(abort);
		if (plan.remove?.length) this.stopChecks(plan.remove);
		this.unenqueueable.clear();
		const d = this.snapshot!;
		const warnings = planWarnings(d);
		for (const g of granularity(this.econ, this.shape(Object.values(d.tasks).filter((t) => t.phase === "open"), d.project.checks.length), (t) => this.profileFor(t as Task))) warnings.push(g.text);
		const ready = Object.values(d.tasks).filter((t) => taskState(d, t) === "READY").map((t) => t.id);
		const order = criticalOrder(d, this.estimates(d));
		let out = `plan v${d.project.planVersion}: ${ev}${launcher}\nready: ${ready.join(",") || "-"} | critical order: ${order.slice(0, 12).join(" > ")}`;
		if (gate) out += `\nroute: ${gate.text}`;
		if (warnings.length) out += `\nwarnings:\n- ${warnings.join("\n- ")}`;
		return out;
	}

	private shape(tasks: (Task | NonNullable<Plan["tasks"]>[number])[], checks: number): PlanShape {
		return {
			checks,
			tasks: tasks.map((t) => ({
				id: t.id,
				risk: t.risk ?? "routine",
				required: t.required ?? true,
				hard: t.hard ?? [],
				write: t.write ?? [],
				brief: t.brief,
				size: t.size,
				criteria: (("specVersion" in t ? t.criteria : ((t as any).criteria ?? (t as any).acceptance)) ?? []).map((c: any, i: number) =>
					typeof c === "string" ? { id: `c${i + 1}`, text: c, version: 1 } : { id: c.id ?? `c${i + 1}`, text: c.text, check: c.check, independent: c.independent, version: 1 },
				),
			})),
		};
	}

	/** Profile of the worker configuration that would implement a task. */
	profileFor(t: Pick<Task, "role" | "risk" | "criteria" | "write" | "brief"> & { size?: Task["size"] }): Profile {
		const c = candidates(this.config, this.roles, (r) => this.modelOf(r), this.profiles, t.role);
		const best = chooseWorker(this.econ, t, c, this.profiles.root(this.rootModel));
		return best?.w.profile ?? this.profiles.worker("-", undefined);
	}

	/**
	 * Routing gate for a new project: compare doing the plan directly with
	 * delegating it. Enforced only when the estimate is confident (or a cheap
	 * classifier, consulted only when its expected value exceeds its cost,
	 * agrees); root may override with a reason; the user may force a route.
	 */
	private async gate(plan: Plan & { route?: { strategy: "orchestrate" | "direct"; reason?: string } }, strategy?: string): Promise<{ record: NonNullable<LedgerData["project"]["route"]>; text: string }> {
		const e = this.econ;
		const shape = this.shape(plan.tasks ?? [], (plan.checks ?? []).length);
		const est = estimatePlan(e, shape, (t) => this.profileFor(t as Task), this.profiles.root(this.rootModel), { planned: true });
		const user = this.forceRoute && this.forceRoute !== "auto" ? this.forceRoute : this.config.route !== "auto" ? this.config.route : undefined;
		const summary = `delegate ${formatEst(est.orchestrate)} vs direct ${formatEst(est.direct)}; P(delegate cheaper) ${est.pDelegateBetter.toFixed(2)}; break-even overhead ${Math.round(est.maxOverheadS)}s`;
		const rec = (strat: string, by: string, reason?: string, extra: Record<string, unknown> = {}) => {
			this.profiles.record({
				kind: "route",
				strategy: strat,
				by,
				reason,
				tasks: shape.tasks.map((t) => ({ id: t.id, size: taskSize(t), risk: t.risk, criteria: t.criteria.length, checks: t.criteria.filter((c) => c.check).length })),
				estimate: { orchestrate: est.orchestrate, direct: est.direct, delta: est.delta, p: est.pDelegateBetter, voi: est.voi },
				...extra,
			});
			return {
				strategy: strat,
				by,
				reason,
				at: new Date().toISOString(),
				est: { C: est.orchestrate.C, T: est.orchestrate.T, J: est.orchestrate.J },
				direct: { C: est.direct.C, T: est.direct.T, J: est.direct.J },
			};
		};
		if (user === "direct") {
			rec("direct", "user");
			throw new LedgerError("route: the user forced direct execution (config route / /route); do the work yourself without a plan", "route");
		}
		if (user === "orchestrate") return { record: rec("orchestrate", "user"), text: `orchestrate (forced by user); ${summary}` };
		if (strategy) return { record: rec(strategy, "root", "explicit path"), text: `${strategy}; ${summary}` };
		if (plan.route?.strategy === "orchestrate") {
			if (!plan.route.reason) throw new LedgerError("route override needs a reason");
			return { record: rec("orchestrate", "root", plan.route.reason), text: `orchestrate (root override: ${plan.route.reason}); ${summary}` };
		}
		if (plan.route?.strategy === "direct") {
			rec("direct", "root", plan.route.reason);
			throw new LedgerError("route: direct chosen by root; nothing planned", "route");
		}
		if (this.config.gate === "off" || est.choice === "orchestrate") return { record: rec("orchestrate", "gate"), text: `orchestrate; ${summary}${est.reasons.length ? ` (${est.reasons.join("; ")})` : ""}` };
		// Direct looks cheaper. When uncertain, buy information only if it is worth more than it costs;
		// otherwise act on the expectation.
		let agreed = true;
		let light = "";
		const lr = this.roles.get("light");
		if (!est.confident && lr && !isSol(this.modelOf(lr)) && modelAllowed(this.modelOf(lr), this.config.models)) {
			const lp = this.profiles.worker(`${this.modelOf(lr)}|${lr.thinking ?? "-"}`, lr.thinking);
			const callJ = lp.turnCost.mean + e.lambdaPerSec * (lp.startupS.mean + lp.turnS.mean);
			if (est.voi > callJ) {
				const q = `Route this plan. Answer route: root if one strong agent should just do it directly, or route: small if delegating parallel parts to workers is clearly worth the coordination.\nEstimates: ${summary}.\nTasks:\n${shape.tasks.map((t) => `- ${t.id} [${taskSize(t)}, ${t.risk}] deps ${t.hard.join(",") || "-"}; ${t.criteria.length} criteria`).join("\n")}`;
				light = await this.consult({ role: "light", task: q }, undefined, "classifier");
				const m = /route:\s*([\w-]+)/i.exec(light);
				agreed = !m || m[1].toLowerCase() === "root";
				if (!agreed) return { record: rec("orchestrate", "light", m?.[1], { light: light.slice(0, 300) }), text: `orchestrate (classifier: ${m?.[1]}); ${summary}` };
			}
		}
		if (this.config.gate === "enforce" && agreed) {
			rec("direct", "gate", est.reasons.join("; "));
			const why = [`route: direct is cheaper (${summary})`, ...est.reasons, "Do the work yourself, or resubmit with route:{strategy:\"orchestrate\",reason} if delegation is justified (e.g. independent verification or context isolation the estimate misses)."];
			throw new LedgerError(why.join("\n"), "route");
		}
		return { record: rec("orchestrate", "gate", "advisory"), text: `advisory: direct looks cheaper; ${summary}${est.reasons.length ? ` (${est.reasons.join("; ")})` : ""}` };
	}

	/**
	 * Lightweight single-worker path: one bounded assignment to one worker
	 * (a one-task plan under the same locks, checks and acceptance), waited for
	 * and reported compactly. No plan schema for root to fill.
	 */
	async single(o: { task: string; write?: string[]; check?: string; role?: string; requiredTools?: string[]; risk?: Task["risk"]; size?: Task["size"] }, signal?: AbortSignal): Promise<string> {
		await this.init();
		const role = o.role ?? (o.requiredTools?.length ? this.config.implementer : undefined);
		if (role !== undefined) {
			const error = this.dispatchError(role, o.requiredTools, true);
			if (error) return error;
		}
		let k = 1;
		while (this.snapshot!.tasks[`S${k}`]) k++;
		const id = `S${k}`;
		const criteria = o.check ? [{ id: "check", text: `\`${o.check}\` passes`, check: o.check }] : ["the assignment is done as described"];
		await this.plan({ tasks: [{ id, goal: o.task, write: o.write, criteria, role, requiredTools: o.requiredTools, risk: o.risk, size: o.size }] }, { strategy: "single" });
		const from = this.cursor;
		const focus = this.auto && !this.focus ? undefined : [...(this.focus ?? []), id];
		await this.execute({ tasks: focus });
		const settled = () => {
			const t = this.snapshot!.tasks[id];
			const st = taskState(this.snapshot!, t);
			return ["DONE", "FAILED", "BLOCKED", "CANCELLED"].includes(st) || (st === "SUBMITTED" && !acceptanceGaps(this.snapshot!, t).length && !this.policyAllows(t));
		};
		while (!settled()) {
			const r = await this.wait("any", signal, 0);
			if (r === "aborted" || (r === "done" && !settled())) break;
		}
		const d = this.snapshot!;
		const holds = this.eventsSince(from).filter((e) => !e.task && e.attention);
		return [taskReport(d, d.tasks[id]), ...holds.map((e) => "! " + e.text)].join("\n");
	}

	/** Start automatic execution (optionally only for some tasks). */
	async execute(o: { tasks?: string[] } = {}): Promise<void> {
		await this.init();
		const d = this.snapshot!;
		const ids = o.tasks ?? [];
		for (const id of ids) if (!d.tasks[id]) throw new LedgerError(`unknown task ${id}`);
		await this.mutate((L) => {
			if (L.project.state !== "OPEN") throw new LedgerError("project closed; submit a plan first");
			L.project.execution = { focus: [...closure(L, ids)], targets: [...ids] };
			return "execution enabled";
		}, "execute");
		this.auto = true;
		await this.pump();
	}

	// ------------------------------------------------------------------ scheduling

	/** A reserve-held optional attempt cannot occupy the last required admission slot. */
	private queueFull(d: LedgerData, task: Task): boolean {
		const required = requiredWork(d);
		const queued = Object.values(d.attempts).filter((a) => a.status === "QUEUED" && inFocus(d, a.task) &&
			!(required.has(task.id) && a.task && !required.has(a.task) && this.reserveHold(d, a)));
		return queued.length >= Math.max(1, this.config.maxQueued);
	}

	/** Admit required work before optional tasks, even when the queue is smaller than the plan. */
	private autoCandidates(d: LedgerData): Task[] {
		const required = requiredWork(d);
		return Object.values(d.tasks).filter((t) =>
			(this.auto || t.pendingRework) && inFocus(d, t.id) && t.phase === "open" &&
			taskState(d, t) === "READY" && !t.candidate && !this.unenqueueable.has(t.id),
		).sort((a, b) => Number(required.has(b.id)) - Number(required.has(a.id)) || b.priority - a.priority);
	}

	/** Moving average of attempt duration per role, for critical-path estimates. */
	private estimates(d: LedgerData): Map<string, number> {
		const sums = new Map<string, [number, number]>();
		for (const a of Object.values(d.attempts)) {
			if (a.status !== "SUCCEEDED" || !a.startedAt || !a.endedAt || a.purpose !== "implement") continue;
			const ms = Date.parse(a.endedAt) - Date.parse(a.startedAt);
			const [s, n] = sums.get(a.role) ?? [0, 0];
			sums.set(a.role, [s + ms, n + 1]);
		}
		const est = new Map<string, number>();
		for (const t of Object.values(d.tasks)) {
			const role = t.role ?? this.config.implementer;
			const [s, n] = sums.get(role) ?? [0, 0];
			est.set(t.id, n ? s / n : EST_DEFAULT_MS);
		}
		return est;
	}

	private provider(role: Role): string {
		const m = role.model ?? this.defaultModel ?? "default";
		return m.includes("/") ? m.slice(0, m.indexOf("/")) : m;
	}

	private modelOf(role: Role): string {
		return role.model ?? this.defaultModel ?? "default";
	}

	/** Requirements only narrow eligibility. Never add tools or silently switch roles. */
	private dispatchError(name: string, required: string[] = [], implement = false): string | undefined {
		const problem = (role: Role): string | undefined => {
			const model = this.modelOf(role);
			if (!modelAllowed(model, this.config.models)) return `model ${model} is not permitted (config models)`;
			const missing = required.filter((tool) => (!implement && isSol(model)) || !role.tools.includes(tool));
			if (missing.length) return `missing required tools: ${missing.join(", ")}`;
			if (implement && role.readOnly) return "read-only; cannot implement";
		};
		const role = this.roles.get(name);
		const reason = role ? problem(role) : "unknown role";
		if (!reason) return;
		const eligible = [...this.roles.values()].filter((r) => !problem(r)).map((r) => r.name).sort();
		const fallback = !implement && required.includes("bash")
			? " Alternatively, run the check yourself if authorized and send the results to a permitted read-only consultant."
			: "";
		return `[${name}] ${reason}. Eligible roles: ${eligible.join(", ") || "none"}.${fallback}`;
	}

	/** An artifact pin must still refer to the files visible at dispatch. */
	private async refreshArtifacts(d: LedgerData, t: Task): Promise<void> {
		const seen = new Set<string>();
		for (const dep of t.hard) {
			if (depPath(dep) === undefined) continue;
			const rid = depRevision(d, dep);
			if (!rid || seen.has(rid)) continue;
			seen.add(rid);
			const rev = d.revisions[rid];
			const producer = d.tasks[rev.task];
			const current = await capture(this.root, producer.write.length ? producer.write : undefined, { git: this.isGit });
			if (current.digest === rev.outputs && await this.inputDigest(producer) === rev.inputs) continue;
			await this.mutate((L) => {
				if (depRevision(L, dep) === rid) ops.reopen(L, producer.id, dep + " changed before dispatch");
			});
			this.pumpAgain = true;
		}
	}

	/** Serialized scheduling pass: enqueue ready work, start what slots and locks allow. */
	async pump(): Promise<void> {
		if (this.pumping) {
			this.pumpAgain = true;
			return;
		}
		this.pumping = true;
		try {
			do {
				this.pumpAgain = false;
				await this.pumpOnce();
			} while (this.pumpAgain);
		} catch (err) {
			this.emit(`scheduler error: ${(err as Error).message}`, { attention: true });
		} finally {
			this.pumping = false;
			this.wake();
		}
	}

	private async pumpOnce(): Promise<void> {
		if (this.stopping || this.finalizing || this.draining.size) return;
		await this.init();
		if (this.stopping) return;
		// 1. Enqueue newly ready tasks (assignments generated from task records).
		if (this.snapshot!.project.state === "OPEN") {
			const d = this.snapshot!;
			const cands = this.autoCandidates(d);
			for (const t of cands) {
				if (this.queueFull(this.snapshot!, t)) break;
				await this.maybeDesign(t.id).catch((err) => this.emit(`${t.id}: probe design not dispatched: ${(err as Error).message}`, { task: t.id }));
				// Design may have consumed the last slot. Leave implementation
				// READY so that draining the queue retries it on the next pass.
				if (this.queueFull(this.snapshot!, t)) break;
				await this.enqueueImplement(t.id, t.pendingRework).catch((err) => {
					if (err instanceof LedgerError && err.code === "busy") return;
					// Do not retry every pump (and keep idle() false); cleared by plan/resolve.
					this.unenqueueable.add(t.id);
					this.emit(`${t.id}: cannot enqueue: ${(err as Error).message}`, { task: t.id, attention: true });
				});
			}
			if (this.auto) await this.sweep();
		}
		// 2. Start queued attempts by priority while slots allow.
		const d = this.snapshot!;
		const est = this.estimates(d);
		const cp = criticalPaths(d, est);
		const nowMs = Date.now();
		const required = requiredWork(d);
		const queued = Object.values(d.attempts)
			.filter((a) => a.status === "QUEUED" && inFocus(d, a.task))
			.map((a) => ({ a, score: this.score(d, a, cp, nowMs, required) }))
			.sort((x, y) => y.score - x.score);
		const active = Object.values(d.attempts).filter((a) => a.status === "RUNNING");
		const count = (f: (a: Attempt) => string) => {
			const m = new Map<string, number>();
			for (const a of active) m.set(f(a), (m.get(f(a)) ?? 0) + 1);
			return m;
		};
		const roleOf = (a: Attempt) => this.roles.get(a.role)!;
		const byProvider = count((a) => this.provider(roleOf(a)));
		const byModel = count((a) => this.modelOf(roleOf(a)));
		const byRole = count((a) => a.role);
		let slots = this.config.concurrency - active.length;
		let soonest = Infinity;
		const over = this.overBudget(d);
		if (over && queued.length) {
			if (this.lastBudget !== over) {
				this.lastBudget = over;
				const rem = remaining(this.econ, d, (x) => this.profileFor(x), this.profiles.root(this.rootModel));
				const open = Object.values(d.tasks).filter((t) => t.required && t.phase !== "done" && t.phase !== "cancelled").map((t) => t.id);
				this.emit(
					`budget reached (${over}); ${queued.length} queued attempts held. Unfinished required: ${open.join(",") || "-"} (est. $${rem.required.C.toFixed(3)}, ${Math.round(rem.required.T)}s more). Raise the budget, cancel, or finalize outcome FAILED to report incomplete work.`,
					{ attention: true },
				);
			}
			slots = 0;
		}
		for (const { a } of queued) {
			if (slots <= 0 || this.draining.size || this.stopping || this.finalizing) break;
			const role = this.roles.get(a.role);
			// Role definitions and model permissions can change while waiting for a slot.
			const requiredTools = a.purpose === "implement" && a.task ? d.tasks[a.task].requiredTools : a.requiredTools;
			const resolved = role && this.modelOf(role);
			const changedModel = a.model && a.model !== resolved && (a.sessionMode === "resumed" || a.purpose === "consult");
			const missingPacket = a.purpose === "consult" && isSol(resolved ?? "") !== !!a.packet;
			const error = this.dispatchError(a.role, requiredTools, a.purpose === "implement") ??
				(changedModel ? "Worker model changed. Retry with a fresh session." :
					missingPacket ? "Consultation requires a matching Sol packet." : undefined);
			if (!role || error) {
				const event = await this.mutate((L) => ops.cancelAttempt(L, a.id, error ?? `unknown role ${a.role}`));
				if (a.task && a.purpose === "implement") this.unenqueueable.add(a.task);
				this.pumpAgain = true;
				this.emit(event, { task: a.task, attention: true });
				continue;
			}
			const prov = this.provider(role);
			const model = this.modelOf(role);
			const cool = this.cooldown.get(prov) ?? 0;
			if (cool > nowMs) {
				soonest = Math.min(soonest, cool);
				continue;
			}
			const lim = this.config.limits;
			// Each start commits a RUNNING attempt. Count it before admitting the next one.
			const current = this.snapshot!;
			if (!inFocus(current, a.task)) continue;
			if (a.task && a.purpose === "implement" && current.tasks[a.task].hard.some((h) =>
				depPath(h) !== undefined && current.tasks[depTask(h)]?.checking)) continue;
			if (this.overBudget(current)) {
				this.pumpAgain = true;
				break;
			}
			const hold = this.reserveHold(current, a);
			if (hold) {
				if (!this.reserveNoted.has(a.id)) {
					this.reserveNoted.add(a.id);
					const label = a.task && !required.has(a.task) ? `${a.task}, optional` : a.task ?? a.purpose;
					this.emit(`${a.id} (${label}) held: would spend the ${hold}`, { task: a.task });
				}
				continue;
			}
			if ((lim.provider?.[prov] ?? Infinity) <= (byProvider.get(prov) ?? 0)) continue;
			if ((lim.model?.[model] ?? Infinity) <= (byModel.get(model) ?? 0)) continue;
			if ((lim.role?.[a.role] ?? Infinity) <= (byRole.get(a.role) ?? 0)) continue;
			let started: { event: string; busy?: unknown } | undefined;
			try {
				if (a.task && a.purpose === "implement") await this.refreshArtifacts(current, current.tasks[a.task]);
				started = await this.mutate((L) => {
					const result = ops.start(L, a.id, this.ledger.runtime, { strictReads: this.config.strictReads });
					if (!result.busy) {
						L.attempts[a.id].model = model;
						L.attempts[a.id].thinking ??= role.thinking;
					}
					return result;
				}, "start");
			} catch (err) {
				await this.mutate((L) => ops.cancelAttempt(L, a.id, (err as Error).message, "SUPERSEDED")).catch(() => undefined);
				this.emit(`${a.id} dropped: ${(err as Error).message}`, { task: a.task });
				continue;
			}
			if (started.busy) continue; // Paused by focus or waiting for a lock.
			slots--;
			byProvider.set(prov, (byProvider.get(prov) ?? 0) + 1);
			byModel.set(model, (byModel.get(model) ?? 0) + 1);
			byRole.set(a.role, (byRole.get(a.role) ?? 0) + 1);
			this.emit(started.event, { task: a.task });
			if (this.auto && slots > 0 && this.autoCandidates(this.snapshot!).length) this.pumpAgain = true;
			const attempt = this.snapshot!.attempts[a.id];
			if (!this.stopping && attempt.status === "RUNNING") this.launch(attempt, role);
		}
		clearTimeout(this.pumpTimer);
		if (soonest < Infinity && !this.stopping) {
			this.pumpTimer = setTimeout(() => void this.pump(), Math.max(50, soonest - Date.now()));
			// Keep the event loop alive while a waiter depends on this retry.
		}
		this.detectStall();
	}

	/**
	 * Recover work no event handler owns: running attempts whose inputs went
	 * stale (restart now rather than at completion) and submitted candidates
	 * nobody is evaluating (after recovery, amendment or a lost handler).
	 */
	private async sweep(): Promise<void> {
		const d = this.snapshot!;
		const stale = Object.values(d.attempts).filter((a) => a.status === "RUNNING" && a.stale && a.purpose === "implement" && this.running.has(a.id));
		if (stale.length) await this.restart(stale.map((a) => a.id), "inputs changed");
		for (const t of Object.values(this.snapshot!.tasks)) {
			const rev = t.candidate;
			if (!rev || this.handled.has(rev) || t.phase !== "open" || !inFocus(this.snapshot!, t.id)) continue;
			if (this.snapshot!.revisions[rev]?.status !== "submitted" || t.checking) continue;
			if (this.snapshot!.locks.some((l) => l.mode === "write" && checkScopes(t).some((key) => overlaps(key, l.key)))) continue;
			const busy = t.attempts.some((x) => ["QUEUED", "RUNNING"].includes(this.snapshot!.attempts[x].status));
			if (busy) continue;
			this.emit(`${t.id}: resuming evaluation of ${rev}`, { task: t.id });
			this.track(this.afterSubmit(t.id));
		}
		this.releaseStaged();
	}

	private handled = new Set<string>();
	private reserveNoted = new Set<string>();
	private unenqueueable = new Set<string>();
	private releasing = new Set<string>();

	/** Candidates built ahead of staged deps whose producers have now been accepted: re-pin and evaluate. */
	private releaseStaged(): void {
		const d = this.snapshot!;
		for (const t of Object.values(d.tasks)) {
			if (!inFocus(d, t.id) || t.phase !== "open" || !t.candidate || !after(t).length || this.releasing.has(t.id)) continue;
			const rev = d.revisions[t.candidate];
			if (rev?.status !== "submitted" || t.checking || activeAttempts(d, t).length) continue;
			if (pendingAfter(d, t).length || !unpinnedAfter(d, t, rev).length) continue;
			this.releasing.add(t.id);
			this.track(this.afterSubmit(t.id).finally(() => this.releasing.delete(t.id)));
		}
	}

	/** Priority: required > user priority > critical path (with aging); verification inherits urgency. */
	private score(d: LedgerData, a: Attempt, cp: Map<string, number>, nowMs: number, required: Set<string>): number {
		const t = a.task ? d.tasks[a.task] : undefined;
		const age = (nowMs - Date.parse(a.queuedAt)) / 1000;
		if (!t) return 2e6 + a.priority * 1e5 + age; // consults: root is waiting on them
		let s = (required.has(t.id) ? 1e6 : 0) + t.priority * 1e5 + (cp.get(t.id) ?? 0) / 1000 + age;
		if (a.purpose === "verify") s += 50; // closest to unlocking
		if (a.purpose === "design") s += 25; // runs beside the implementation it will check
		// Soft dependency: prefer to run after active soft producers.
		if (t.soft.some((p) => d.tasks[p] && ["QUEUED", "RUNNING", "CHECKING", "VERIFYING"].includes(taskState(d, d.tasks[p])))) s -= 5e5;
		return s;
	}

	/** Deadlock/starvation detection: queued work that can never start, or a dead plan. */
	private detectStall(): void {
		const d = this.snapshot!;
		const running = Object.values(d.attempts).some((a) => a.status === "RUNNING");
		const queued = Object.values(d.attempts).filter((a) => a.status === "QUEUED" && inFocus(d, a.task) && !this.reserveHold(d, a));
		if (!running && queued.length && this.running.size === 0 && !this.overBudget(d)) {
			const cool = [...this.cooldown.values()].some((t) => t > Date.now());
			if (!cool) {
				const holders = queued.map((a) => `${a.id}${a.task ? `(${a.task})` : ""}`).join(",");
				if (this.lastStall !== holders) {
					this.lastStall = holders;
					this.emit(`stall: ${holders} queued but nothing can start (limits or locks)`, { attention: true });
				}
			}
		}
		if (!this.auto) return;
		for (const t of Object.values(d.tasks)) {
			if (t.phase === "open" && taskState(d, t) === "WAITING" && unsatisfiable(d, t)) {
				const key = `unsat:${t.id}`;
				if (!this.events.some((e) => e.text.startsWith(key))) {
					this.emit(`${key} ${explainBlocked(d, t).join("; ")}`, { task: t.id, attention: t.required });
				}
			}
		}
	}

	// ------------------------------------------------------------------ assignments

	/** Bounded listing of existing files in a task's scopes: saves workers exploration turns. */
	private async scopeListing(t: Task): Promise<string> {
		const scopes = [...new Set([...t.write, ...t.read])].filter((s) => s !== "");
		if (!scopes.length) return "";
		try {
			const m = await capture(this.root, scopes, { git: this.isGit });
			const names = m.entries.map((e) => e.p);
			if (!names.length) return "Existing files in scope: none yet";
			return `Existing files in scope: ${names.slice(0, 40).join(", ")}${names.length > 40 ? ` …(+${names.length - 40})` : ""}`;
		} catch {
			return "";
		}
	}

	private assignment(d: LedgerData, t: Task): NonNullable<Attempt["assignment"]> {
		return {
			goal: digest(t.goal), details: digest(t.brief ?? ""), guidance: digest(t.guidance ?? ""),
			criteria: Object.fromEntries(t.criteria.map((c) => [c.id, digest(JSON.stringify(c))])),
			inputs: digest(JSON.stringify([t.read, ...[t.hard, t.soft, after(t)].map((deps) => deps.map((h) => [h, depRevision(d, h)]))])),
		};
	}

	private implementBrief(d: LedgerData, t: Task, rework: string | undefined, listing: string,
		prev?: Attempt["assignment"], next = this.assignment(d, t), n = t.attempts.filter((x) => d.attempts[x]?.purpose === "implement").length + 1): string {
		const changed = t.criteria.filter((c) => prev?.criteria[c.id] !== next.criteria[c.id]);
		const removed = Object.keys(prev?.criteria ?? {}).filter((id) => !Object.hasOwn(next.criteria, id));
		const same = prev && prev.goal === next.goal && prev.details === next.details && !changed.length && !removed.length;
		const continuation = same ? "goal, details and acceptance criteria are unchanged since your last attempt." : "apply the following changes.";
		const lines = [`[${t.id}] implement (attempt ${n}, ${t.risk})` + (prev ? `: continue in this session; ${continuation}` : "")];
		if (prev?.goal !== next.goal) lines.push(`Goal: ${t.goal}`);
		if (prev?.details !== next.details && (t.brief || prev)) lines.push(`Details: ${t.brief || "(removed)"}`);
		lines.push(`Write scope: ${t.write.length ? t.write.map((w) => w || "<workspace>").join(", ") : "<workspace> (undeclared)"}; change nothing outside it.`);
		if (!prev && listing) lines.push(listing);
		if (prev?.inputs !== next.inputs) {
			if (prev) lines.push("Inputs changed. Recheck these inputs before reusing earlier observations.");
			if (t.read.length || prev) lines.push("Read: " + (t.read.join(", ") || "(none)"));
			for (const h of [...t.hard, ...t.soft, ...after(t)]) {
				const p = d.tasks[depTask(h)];
				const rev = p?.accepted?.revision ?? p?.candidate;
				const r = rev ? d.revisions[rev] : undefined;
				const note = t.soft.includes(h)
					? " (soft: may be unfinished; code to its contract)"
					: after(t).includes(h) && p?.phase !== "done"
						? " (staged: may be unfinished; build to its specified interface; your checks run once it is accepted)"
						: "";
				lines.push(`Input ${h}: ${p ? taskState(d, p) : "?"}${r ? ` ${r.id} changed ${r.changed.slice(0, 8).join(",")}` : ""}${note}`);
			}
		}
		if (removed.length) lines.push("Removed criteria: " + removed.join(", "));
		if (changed.length) lines.push(prev ? "New or changed acceptance criteria:" : "Acceptance criteria:");
		for (const c of changed) lines.push(`- ${c.id}: ${c.text}${c.check ? ` (runtime will run: \`${c.check}\`)` : ""}`);
		const assess = t.criteria.filter((c) => !c.check).map((c) => c.id);
		if (assess.length) lines.push("Report COMPLETION.criteria for " + assess.join(",") + " after checking them yourself.");
		if (t.criteria.some((c) => c.check)) lines.push("Run the listed check commands yourself before finishing.");
		if (prev?.guidance !== next.guidance && (t.guidance || prev)) lines.push("Root guidance: " + (t.guidance || "(removed)"));
		if (rework) {
			lines.push("Previous attempt did not pass:\n" + rework);
			lines.push("Fix every listed defect in this attempt, including others with the same root cause, and add a regression test for each counterexample.");
		}
		return lines.join("\n");
	}

	/** Model-judged behavior criteria that no deciding probe covers yet. */
	private undecided(t: Task) {
		const probes = activeProbes(t);
		return t.criteria.filter((c) => !c.check && c.kind !== "coverage" && !probes.some((p) => p.criterion === c.id && p.decides));
	}

	/**
	 * Spec-derived probes for substantial/high tasks: an independent
	 * verifier-role worker writes them from the specification while the task is
	 * implemented, so defects come back as deterministic output instead of
	 * successive model review rounds.
	 */
	private async maybeDesign(id: string): Promise<void> {
		if (this.config.probes !== "design" || this.probesOff) return;
		const t0 = this.snapshot!.tasks[id];
		if (!t0 || t0.risk === "routine" || t0.designSpec === t0.specVersion || !this.undecided(t0).length) return;
		const roleName = t0.verifier ?? this.config.verifier;
		const role = this.roles.get(roleName);
		if (!role || !modelAllowed(this.modelOf(role), this.config.models)) return;
		const a = await this.mutate((d) => {
			const t = d.tasks[id];
			if (t.designSpec === t.specVersion || activeAttempts(d, t, "design").length) return undefined;
			t.designSpec = t.specVersion;
			return ops.enqueue(d, { task: id, purpose: "design", role: roleName, brief: this.designBrief(t), cwd: this.cwd, runtime: this.ledger.runtime, readOnly: role.readOnly });
		}, "enqueue");
		if (a) this.emit(`${id} probe design queued ${a.id} (${a.worker})`, { task: id });
	}

	private designBrief(t: Task): string {
		const lines = [`[${t.id}] design probes (${t.risk} risk). Do not edit project files; scratch output outside the project.`, `Goal: ${t.goal}`];
		if (t.brief) lines.push(`Details: ${t.brief}`);
		lines.push(
			`The implementation will be written in ${t.write.length ? t.write.map((w) => w || "<workspace>").join(", ") : "the workspace"} and may not exist yet: derive expected behavior from the specification (this assignment and any spec/README files in the workspace), never from an implementation.`,
			"Write executable acceptance probes for these criteria:",
			...this.undecided(t).map((c) => `- ${c.id}: ${c.text}`),
			"Each probe is one shell command run from the workspace root once the implementation exists; exit 0 means the behavior holds. Prefer compact `node --input-type=module -e '...'` or `python3 -c` probes that import the specified interface and assert specified results, including the edge and adversarial inputs the spec implies (boundaries, invalid input, very large values, whitespace and newlines, empty input). One probe may cover several cases; print the failing case before exiting non-zero.",
			'Set "decides":true only on probes that together fully decide their criterion; otherwise false (they then catch regressions and an independent review still judges the criterion).',
			"Return the probes in COMPLETION.probes with status success.",
		);
		return lines.join("\n");
	}

	private async onDesigned(a: Attempt, r: WorkerResult, inputs: string): Promise<void> {
		const id = a.task!;
		const done = await this.mutate((d) => ops.complete(d, a.id, this.ledger.runtime, this.resultFields(r)), "complete");
		if (!done.accepted) return;
		const list = r.ok && r.completion?.status === "success" ? (r.completion.probes ?? []) : [];
		let added: Probe[] = [];
		if (list.length) {
			added = await this.mutate((d) => d.tasks[id].specVersion === a.specVersion ? ops.addProbes(d, id, list, { by: a.worker, source: "design", inputs }) : [], "probes").catch((err) => {
				this.emit(`${id}: probes from ${a.worker} rejected: ${(err as Error).message}`, { task: id });
				return [] as Probe[];
			});
		}
		const deciding = [...new Set(added.filter((p) => p.decides).map((p) => p.criterion))];
		this.emit(`${id} probe design by ${a.worker}: ${added.length} probes${deciding.length ? ` (deciding ${deciding.join(",")})` : ""}${r.ok ? "" : ` (${r.error ?? "failed"})`}`, { task: id });
		const d = this.snapshot!;
		const t = d.tasks[id];
		if (t.phase !== "open" || !t.candidate || d.revisions[t.candidate]?.status !== "submitted") return;
		if (activeAttempts(d, t, "implement").length || pendingAfter(d, t).length || unpinnedAfter(d, t, d.revisions[t.candidate]).length) return;
		if (added.length && (await this.runChecks(id, [...new Set(added.map((p) => p.criterion))])) === "drift") return;
		await this.evaluate(id);
	}

	/** A verifier's counterexample becomes a regression probe only if it really fails on the revision it reviewed. */
	private async adoptCounterexamples(a: Attempt, list: NonNullable<Completion["probes"]>): Promise<void> {
		const id = a.task!;
		const d = this.snapshot!;
		const t = d.tasks[id];
		const rev = a.revision ? d.revisions[a.revision] : undefined;
		if (!rev || t.candidate !== rev.id) return;
		const keep: typeof list = [];
		for (const p of list.slice(0, 8)) {
			const x = await this.exec(p.command, rev.cwd || this.cwd, `${id}-cx`, id);
			if (x.exitCode !== 0 && !x.timedOut && !missingCommand(x)) keep.push({ ...p, decides: false });
		}
		const cur = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit }).catch(() => undefined);
		if (!cur || cur.digest !== rev.outputs || !keep.length) {
			if (list.length) this.emit(`${id}: ${keep.length}/${list.length} counterexamples from ${a.worker} reproduced${cur && cur.digest === rev.outputs ? "" : " (workspace moved; none kept)"}`, { task: id });
			return;
		}
		const added = await this.mutate((L) => L.tasks[id].candidate === rev.id ? ops.addProbes(L, id, keep, { by: a.worker, source: "counterexample", inputs: rev.inputs }) : [], "probes").catch(() => [] as Probe[]);
		this.emit(`${id}: ${added.length}/${list.length} counterexamples from ${a.worker} reproduced and kept as regression probes`, { task: id });
	}

	private advised = new Set<string>();

	private get probesOff(): boolean {
		return this.config.probes === "off" || this.config.verification === "off";
	}

	/**
	 * The same criterion failing on consecutive revisions means the strategy is
	 * not working: consult the advisor once per criterion version, and keep its
	 * answer as guidance for every later assignment of the task.
	 */
	private async adviseOnRepeat(id: string, reason: string): Promise<void> {
		const n = this.config.escalateAfter;
		if (!n) return;
		const d = this.snapshot!;
		const t = d.tasks[id];
		const failedOn = (rid: string, cid: string) => Object.values(d.evidence).some((e) => e.task === id && e.revision === rid && e.criterion === cid && e.result === "FAIL" && e.status !== "resolved");
		const streak = (cid: string) => {
			let k = 0;
			for (let i = t.revisions.length - 1; i >= 0 && failedOn(t.revisions[i], cid); i--) k++;
			return k;
		};
		const repeat = t.criteria.filter((c) => streak(c.id) >= n && !this.advised.has(`${id}:${c.id}:${c.version}`));
		if (!repeat.length) return;
		const role = this.roles.get(this.config.advisor);
		if (!role || isSol(this.modelOf(role)) || !modelAllowed(this.modelOf(role), this.config.models)) return;
		for (const c of repeat) this.advised.add(`${id}:${c.id}:${c.version}`);
		const ids = repeat.map((c) => c.id).join(",");
		const last = t.attempts.map((x) => d.attempts[x]).filter((x) => x.purpose === "implement").at(-1);
		const history = repeat
			.map((c) => {
				const fails = Object.values(d.evidence).filter((e) => e.task === id && e.criterion === c.id && e.result === "FAIL" && e.status !== "resolved");
				return `${c.id}: ${c.text}\n${fails.slice(-4).map((e) => `  ${e.revision}: ${e.method.slice(0, 300)}`).join("\n")}`;
			})
			.join("\n");
		const q = [
			`Task ${t.id}: ${t.goal}`,
			t.brief ? `Details: ${t.brief}` : "",
			`${ids} failed on ${n} consecutive revisions; repeating the same approach is not working.`,
			history,
			`Latest failure:\n${reason.slice(0, 3000)}`,
			last ? attemptReport(last) : "",
			"Diagnose the root cause and give the implementer a precise, different approach. Say so if a criterion or probe itself looks wrong.",
		]
			.filter(Boolean)
			.join("\n");
		this.emit(`${id}: ${ids} failed on ${n} consecutive revisions; consulting ${this.config.advisor}`, { task: id });
		const ans = await this.consult({ role: this.config.advisor, task: q });
		const advice = ans.split("\n").slice(1).join("\n").trim().slice(0, 2000);
		if (!advice) return;
		await this.mutate((L) => {
			const tt = L.tasks[id];
			tt.guidance = `${tt.guidance ? `${tt.guidance}\n` : ""}Advice from ${this.config.advisor} after ${ids} failed repeatedly: ${advice}`.slice(-4000);
			return `${id} advice recorded`;
		});
	}

	/**
	 * Criteria a verifier must judge on `rev`: everything except coverage
	 * criteria already satisfied (below high risk they need no independent PASS).
	 */
	private verifierCriteria(d: LedgerData, t: Task, revId: string) {
		const rev = d.revisions[revId];
		return t.criteria.filter((c) => !(c.kind === "coverage" && t.risk !== "high" && !c.independent && criterionStatus(d, t, rev, c).pass));
	}

	/** The latest completed verification of an earlier revision of this task. */
	private priorVerification(d: LedgerData, t: Task, revId: string): Attempt | undefined {
		return t.attempts
			.map((x) => d.attempts[x])
			.filter((a) => a?.purpose === "verify" && a.status === "SUCCEEDED" && a.revision !== revId && a.completion)
			.at(-1);
	}

	/** Files changed by the revisions after `from` up to `to`. */
	private changedSince(d: LedgerData, t: Task, from: string | undefined, to: string): string[] {
		const ids = t.revisions;
		const i = from ? ids.indexOf(from) : -1;
		const j = ids.indexOf(to);
		return [...new Set(ids.slice(i + 1, j + 1).flatMap((r) => d.revisions[r]?.changed ?? []))];
	}

	private verifyBrief(d: LedgerData, t: Task, revId: string, worker?: string): string {
		const r = d.revisions[revId];
		const previous = this.priorVerification(d, t, revId);
		const base = previous?.revision ? d.revisions[previous.revision] : undefined;
		const prior = base?.specVersion === t.specVersion && base.inputs === r.inputs ? previous : undefined;
		const resumed = !!prior && prior.worker === worker && d.revisions[prior.revision!]?.specVersion === t.specVersion;
		const lines = [`[${t.id}] verify ${revId} independently (${t.risk} risk). Do not edit project files; scratch output outside the project.`];
		const failed = t.attempts.map((id) => d.attempts[id]).filter((a) =>
			a.purpose === "verify" && a.revision === revId && a.status === "FAILED").at(-1);
		if (failed) lines.push(`Previous report ${failed.id} unusable (${failed.error?.slice(0, 200)}). Reuse observations on this revision, resolve inconsistencies and return one verdict per requested id.`);
		// A resumed session already holds the goal and details.
		if (!resumed) {
			lines.push(`Goal under test: ${t.goal}`);
			if (t.brief) lines.push(`Details: ${t.brief}`);
		}
		if (prior) {
			// Revision-aware: carry what is already known instead of rediscovering it.
			const changed = this.changedSince(d, t, prior.revision, revId);
			lines.push(`Re-verification: ${prior.worker === worker ? "you" : prior.worker} verified ${prior.revision} before. Changed since: ${changed.slice(0, 30).join(", ") || "(no file changes recorded)"}.`);
			const found = [
				...(prior.completion!.criteria ?? []).filter((c) => c.result !== "PASS").map((c) => `${c.id} ${c.result}${c.note ? `: ${c.note.slice(0, 300)}` : ""}`),
				...(prior.completion!.unresolved ?? []).map((u) => u.slice(0, 300)),
			];
			if (found.length) lines.push(`Previously reported (confirm each is fixed):\n${found.slice(0, 20).map((f) => `- ${f}`).join("\n")}`);
			const passed = (prior.completion!.criteria ?? []).filter((c) => prior.completion!.status === "success" && c.result === "PASS").map((c) => c.id);
			if (passed.length) lines.push(`Previously PASS: ${passed.join(",")}. Re-test those only where the change could affect them, plus your earlier failing probes.`);
		} else lines.push(`Changed: ${r.changed.slice(0, 30).join(", ") || "(none recorded)"}`);
		lines.push(
			"Do one complete review before returning: evaluate every criterion below with real checks (run code/tests, try edge and adversarial inputs the spec implies). Do not stop at the first defect.",
			"COMPLETION.status describes execution: success for a completed review even when criteria FAIL. For each FAIL include location (file:line or symbol) and note (input, expected vs actual). Use failed only if you could not complete the review.",
			"Judge behavior criteria by demonstrated behavior: a missing or weak test is not a FAIL of a behavior criterion.",
			'In COMPLETION.unresolved list every defect as "defect: <root cause>: <counterexample>" (one entry per root cause, all its symptoms in it), and every missing regression test as "coverage: <what is untested>".',
		);
		// Deterministic results the runtime already has: do not pay a model to rerun them.
		const observed = Object.values(d.evidence).filter((e) => e.revision === revId && e.by === "runtime" && e.status === "active");
		const probes = activeProbes(t).filter((p) => p.inputs === r.inputs);
		if (observed.length || probes.length) {
			const parts = observed.map((e) => `${e.criterion} ${e.result} (${e.method.slice(0, 120)})`);
			const quiet = probes.filter((p) => !observed.some((e) => e.method.startsWith(`probe ${p.id} `)));
			if (quiet.length) parts.push(`${quiet.length} regression probes passed`);
			lines.push(`The runtime already ran these on ${revId}; do not rerun them, spend your effort on behavior they do not cover: ${parts.join("; ")}.`);
		}
		if (!this.probesOff) lines.push("For each FAIL, add to COMPLETION.probes a shell command (run from the workspace root) that reproduces the counterexample: it must exit non-zero on this revision and 0 once fixed. It becomes a regression check.");
		lines.push("Report COMPLETION.criteria for each id:");
		for (const c of this.verifierCriteria(d, t, revId)) lines.push(`- ${c.id}${c.kind === "coverage" ? " (coverage: do the committed tests exercise this?)" : ""}: ${c.text}${c.check ? " (has a runtime check; judge what it does not cover)" : ""}`);
		return lines.join("\n");
	}

	/**
	 * Worker configuration for an implement attempt: an explicit role (task or
	 * root), the reused worker's configuration, or the cheapest adequate
	 * implementer x effort by expected J.
	 */
	private pickWorker(t: Task, o: { worker?: string; role?: string; thinking?: string }): { w: Worker; why: string } | undefined {
		const d = this.snapshot!;
		const reuse = o.worker ? d.workers[o.worker]?.role : undefined;
		const prefer = o.role ?? reuse ?? t.role;
		const cands = candidates(this.config, this.roles, (r) => this.modelOf(r), this.profiles, prefer);
		if (o.thinking) for (const c of cands) c.thinking = o.thinking;
		const best = chooseWorker(this.econ, t, cands, this.profiles.root(this.rootModel));
		return best ? { w: best.w, why: best.why } : undefined;
	}

	private workerKey(a: Pick<Attempt, "role" | "thinking">): { key: string; thinking?: string } {
		const r = this.roles.get(a.role);
		const thinking = a.thinking ?? r?.thinking;
		return { key: `${r ? this.modelOf(r) : "default"}|${thinking ?? "-"}`, thinking };
	}

	private async enqueueImplement(id: string, o: { fresh?: boolean; rework?: string; worker?: string; role?: string; thinking?: string } = {}): Promise<Attempt> {
		const t0 = this.snapshot?.tasks[id];
		const listing = t0 ? await this.scopeListing(t0) : "";
		const pick = t0 ? this.pickWorker(t0, o) : undefined;
		return this.mutate((d) => {
			const t = d.tasks[id];
			const roleName = pick?.w.role ?? o.role ?? t.role ?? this.config.implementer;
			const role = this.roles.get(roleName);
			if (!role) throw new LedgerError(`unknown role ${roleName}`);
			const error = this.dispatchError(roleName, t.requiredTools, true);
			if (error) throw new LedgerError(error, "permission");
			if (this.queueFull(d, t)) throw new LedgerError("queue full; backpressure", "busy");
			if (o.rework !== undefined && t.pendingRework?.rework !== o.rework) throw new LedgerError("stale rework", "busy");
			const prior = o.worker ? t.attempts.map((x) => d.attempts[x]).filter((a) => a.worker === o.worker && a.purpose === "implement").at(-1) : undefined;
			const worker = prior && prior.role === roleName && prior.model === this.modelOf(role) &&
				d.workers[prior.worker] && !d.workers[prior.worker].busy ? prior.worker : undefined;
			const assignment = this.assignment(d, t);
			const prev = worker && prior?.status === "SUCCEEDED" ? prior.assignment : undefined;
			const att = ops.enqueue(d, {
				task: id,
				purpose: "implement",
				role: roleName,
				worker,
				brief: this.implementBrief(d, t, o.rework, listing, prev, assignment),
				cwd: this.cwd,
				runtime: this.ledger.runtime,
				readOnly: role.readOnly,
			});
			att.sessionMode = worker ? "resumed" : o.worker ? "incompatible" : o.fresh ? "reset" : "fresh";
			att.assignment = assignment;
			att.model = this.modelOf(role);
			if (worker) att.repair = o.rework;
			if (o.rework !== undefined) t.retries++;
			t.pendingRework = undefined;
			const thinking = o.thinking ?? pick?.w.thinking;
			if (thinking && thinking !== role.thinking) att.thinking = thinking;
			if (pick) att.est = attemptEstimate(pick.w.profile, taskSize(t));
			return att;
		}, "enqueue");
	}

	private async enqueueVerify(id: string): Promise<Attempt | undefined> {
		return this.mutate((d) => {
			const t = d.tasks[id];
			if (!t.candidate) return undefined;
			if (activeAttempts(d, t, "verify").length) return undefined;
			const roleName = t.verifier ?? this.config.verifier;
			const vr = this.roles.get(roleName);
			if (!vr) throw new LedgerError(`unknown verifier role ${roleName}`);
			if (!modelAllowed(this.modelOf(vr), this.config.models)) throw new LedgerError(`${roleName}: model ${this.modelOf(vr)} is not permitted (config models)`, "permission");
			// Persistent verifier: the task's previous verifier continues its session (still independent of the authors).
			const rev = d.revisions[t.candidate];
			const prev = t.attempts
				.map((x) => d.attempts[x])
				.filter((a) => (a?.purpose === "verify" || a?.purpose === "design") && a.role === roleName && a.model === this.modelOf(vr))
				.map((a) => a.worker)
				.reverse()
				.find((w) => d.workers[w] && !d.workers[w].busy && !t.implementors.includes(w) && !rev.authors.includes(w));
			const att = ops.enqueue(d, {
				task: id,
				purpose: "verify",
				role: roleName,
				worker: prev,
				brief: this.verifyBrief(d, t, t.candidate, prev),
				cwd: d.revisions[t.candidate].cwd || this.cwd,
				runtime: this.ledger.runtime,
				revision: t.candidate,
			});
			att.sessionMode = prev ? "resumed" : "fresh";
			att.model = this.modelOf(vr);
			return att;
		}, "enqueue");
	}

	private pending = new Map<string, { controller: AbortController; result: Promise<string> }>();

	private consultEffort(o: ConsultRequest): Thinking | undefined {
		const role = this.roles.get(o.role);
		return role && o.candidateCheck && this.config.solEffort === "medium-first" &&
			isSol(this.modelOf(role)) && role.thinking === "high" ? "medium" : role?.thinking;
	}

	private consultError(o: ConsultRequest): string | undefined {
		const error = this.dispatchError(o.role);
		if (error) return error;
		if (isSol(this.modelOf(this.roles.get(o.role)!))) {
			if (!o.consultation || o.task !== undefined || o.prepareEvidence || o.requiredTools?.length)
				return "Sol requires a consultation packet instead of a task or tools. Use small-scout to prepare evidence.";
			try { validatePacket(o.consultation); } catch (err) { return (err as Error).message; }
		} else {
			if (o.consultation) return "A consultation packet requires a role resolving to Sol.";
			const missing = this.dispatchError(o.role, o.requiredTools);
			if (missing) return missing;
			if (!o.task?.trim()) return "A nonempty task is required.";
			if (o.prepareEvidence && (o.role !== "small-scout" || o.candidateCheck))
				return "Use small-scout without a candidate check to prepare evidence.";
		}
	}

	private async enqueueConsult(o: ConsultRequest, origin: Attempt["origin"] = "delegate") {
		return this.mutate((d) => {
			const error = this.consultError(o);
			if (error) throw new LedgerError(error, "permission");
			const cwd = o.cwd ?? this.cwd;
			const model = this.modelOf(this.roles.get(o.role)!);
			const prior = o.worker ? Object.values(d.attempts).filter((a) => a.worker === o.worker).at(-1) : undefined;
			if (o.worker && (!prior || prior.purpose !== "consult" || prior.model !== model || prior.cwd !== cwd ||
				!!o.consultation !== !!prior.packet || !!o.prepareEvidence !== (prior.origin === "evidence")))
				throw new LedgerError("Incompatible worker context. Omit worker to start a new consultation.");
			let brief = o.task!;
			let packet: Attempt["packet"];
			if (o.consultation) {
				const key = questionKey(o.consultation);
				if (prior && (prior.packet?.key !== key || prior.status !== "SUCCEEDED"))
					throw new LedgerError("Sol follow-ups require the same question and deliverables. Omit worker for a new question.");
				const { items, pins } = extractEvidence(o.consultation.evidence, this.root, cwd, d, prior?.packet?.pins);
				brief = JSON.stringify({ ...o.consultation, evidence: items });
				packet = { key, pins, evidenceCount: items.length, bytes: Buffer.byteLength(brief) };
			}
			const a = ops.enqueue(d, { purpose: "consult", role: o.role, requiredTools: o.requiredTools, worker: o.worker,
				brief, cwd, runtime: this.ledger.runtime });
			a.thinking = this.consultEffort(o);
			a.model = model;
			a.origin = packet ? (prior ? "followup" : "packet") : o.prepareEvidence ? "evidence" : origin;
			a.packet = packet;
			a.sessionMode = prior ? "resumed" : "fresh";
			return a;
		}, "enqueue");
	}

	/** Standalone consultations used by the advisor and classifier are never cancellable via delegate IDs. */
	async consult(o: ConsultRequest, signal?: AbortSignal, origin?: "classifier" | "advisor" | "retry"): Promise<string> {
		await this.init();
		try {
			return await this.runConsult(o, await this.enqueueConsult(o, origin), signal);
		} catch (err) {
			return (err as Error).message;
		}
	}

	async delegate(requests: ConsultRequest[], options: ConsultationOptions & { wait?: "first" | "all" } = {}, signal?: AbortSignal) {
		await this.init();
		const lines: string[] = [];
		const valid = requests.filter((o) => {
			const error = this.consultError(o);
			if (error) lines.push(error);
			return !error;
		});
		if (!valid.length) return { text: lines.join("\n"), outstanding: [] as string[], count: 0 };
		const forced = this.forceRoute ?? this.config.route;
		const decision = consultationRoute(this.econ, valid.map((o) => {
			const effort = this.consultEffort(o);
			const model = this.modelOf(this.roles.get(o.role)!);
			return { ...o, task: o.consultation?.question ?? o.task!, profile: this.profiles.worker(`${model}|${effort ?? "-"}`, effort) };
		}), this.profiles.root(this.rootModel), options, forced === "auto" ? undefined : forced);
		this.trial.routes.push(decision);
		this.trial.save(this.snapshot!);
		const estimates = Object.entries(decision.estimates).map(([k,v]) => `${k} $${v.C.toFixed(4)} ~${Math.round(v.T)}s`);
		lines.push(`Route ${decision.route}: ${decision.reason}. Estimates: ${estimates.join(", ")}.`);
		if (decision.selected.length < valid.length)
			lines.push(`Deferred dispatches: ${valid.filter((_, i) => !decision.selected.includes(i)).map((o) => requests.indexOf(o) + 1).join(", ")}. ` +
				(decision.route === "direct" ? "Handle directly." : "Use distinct for separate scopes or independentReview for requested reviews."));
		const ids: string[] = [];
		for (const i of decision.selected) {
			const o = valid[i];
			try {
				const a = await this.enqueueConsult(o);
				const controller = new AbortController();
				const result = this.runConsult(o, a, controller.signal).catch((err) => `[${a.id}] ${(err as Error).message}`);
				this.pending.set(a.id, { controller, result });
				ids.push(a.id);
			} catch (err) {
				lines.push(`[${o.role}] ${(err as Error).message}`);
			}
		}
		const batch = await this.collect(ids, options.wait, signal);
		return { ...batch, text: [...lines, batch.text].join("\n") };
	}

	async collect(ids: string[], mode: "first" | "all" | "cancel" = "all", signal?: AbortSignal) {
		const entries = [...new Set(ids)].flatMap((id) => {
			const job = this.pending.get(id);
			return job ? [{ id, ...job }] : [];
		});
		const abort = () => entries.forEach((e) => e.controller.abort());
		const start = Date.now();
		if (signal?.aborted || mode === "cancel") abort();
		else signal?.addEventListener("abort", abort, { once: true });
		try {
			const jobs = entries.map(async (e) => ({ id: e.id, answer: await e.result }));
			const done = mode === "first" && jobs.length ? [await Promise.race(jobs)] : await Promise.all(jobs);
			// Atomic claim after awaiting, including when two collection calls overlap.
			const lines = done.filter((r) => this.pending.delete(r.id)).map((r) => `${r.id} ${r.answer}`);
			const outstanding = entries.map((e) => e.id).filter((id) => this.pending.has(id));
			const count = lines.length;
			if (!count && ids.length) lines.push("No uncollected consultations for these IDs.");
			if (outstanding.length) lines.push("Outstanding consultation IDs: " + outstanding.join(", "));
			return { text: lines.join("\n\n"), outstanding, count };
		} finally {
			signal?.removeEventListener("abort", abort);
			this.trial.waited(start);
			this.trial.save(this.snapshot!);
		}
	}

	private async runConsult(o: ConsultRequest, first: Attempt, signal?: AbortSignal): Promise<string> {
		const start = Date.now();
		const { done, out, text } = await this.awaitConsult(first, signal);
		if (!o.candidateCheck || done.packet?.result === "needs_evidence") return text;
		const model = first.model!;
		const estimates = isSol(model) ? solEstimates(this.profiles, model) : undefined;
		const incomplete = !!done.startedAt && (!done.usage?.turns || !!done.usage.unpriced || !!done.usage.missingUsage);
		const total = done.usage ? equivalent(done.usage) : 0;
		const combined = (result: "pass" | "fail" | "interrupted") => {
			const elapsedMs = Date.now() - start;
			this.trial.checkedConsults.push({ attempts: [done.id], elapsedMs, apiEquivalent: total, incomplete, result, estimates });
			this.trial.save(this.snapshot!);
			return `\nConsultation total: 1 attempt, $${total.toFixed(6)} API-equivalent${incomplete ? " (incomplete)" : ""}, ${elapsedMs}ms elapsed`;
		};
		if (done.status !== "SUCCEEDED" || signal?.aborted || this.stopping) return text + combined("interrupted");
		const check = await this.exec(o.candidateCheck, first.cwd, first.id + "-candidate", undefined, out ?? "", signal);
		if (!check.timedOut && check.exitCode === 0) return text + "\nCandidate check PASS" + combined("pass");
		return text + "\nCandidate check FAIL (exit " + check.exitCode + (check.timedOut ? ", timeout" : "") + "): " + check.tail + combined("fail");
	}

	private async awaitConsult(a: Attempt, signal?: AbortSignal) {
		let cancelling: Promise<string[]> | undefined;
		const onAbort = () => { cancelling ??= this.cancelAttempts([a.id], "aborted by root"); };
		if (signal?.aborted) onAbort();
		signal?.addEventListener("abort", onAbort, { once: true });
		await this.pump();
		while (true) {
			const cur = this.snapshot!.attempts[a.id];
			if (!["QUEUED", "RUNNING"].includes(cur.status)) break;
			const res = await this.wait("any", signal, 5000);
			if (res === "aborted" || signal?.aborted) break;
			// Settled while still queued: held by budget or a stall. Do not spin.
			if (res === "done" && this.snapshot!.attempts[a.id].status === "QUEUED") {
				await this.cancelAttempts([a.id], "not started: queue held (budget or stall)");
				break;
			}
		}
		signal?.removeEventListener("abort", onAbort);
		if (cancelling) {
			await cancelling;
			await this.running.get(a.id);
		}
		const done = this.snapshot!.attempts[a.id];
		const out = this.outputs.get(a.id);
		this.outputs.delete(a.id);
		const text = `[${done.worker} ${done.status === "SUCCEEDED" ? "ok" : `${done.status}: ${done.error ?? ""}`} ${done.id}]\n${out ?? "(no answer)"}${done.completion?.escalation ? `\nescalation: ${done.completion.escalation.question}` : ""}`;
		return { done, out, text };
	}

	private outputs = new Map<string, string>();
	private worktrees = new Map<string, Worktree>();
	private merging: Promise<unknown> = Promise.resolve();

	/** Merges into the main workspace are serialized. */
	private mergeLock<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.merging.then(fn, fn);
		this.merging = run.catch(() => undefined);
		return run;
	}
	private bgSeq = 0;

	/** Track detached follow-up work so waiters do not see a false idle. */
	private track(p: Promise<unknown>): void {
		const key = `bg${++this.bgSeq}`;
		const done = p
			.catch((err) => this.emit(`background error: ${(err as Error).message}`, { attention: true }))
			.then(() => undefined)
			.finally(() => {
				this.running.delete(key);
				void this.pump();
			});
		this.running.set(key, done);
	}

	// ------------------------------------------------------------------ worker lifecycle

	private outputPaths(m: Manifest): string[] {
		const ci = caseInsensitive(this.root);
		return m.entries.map((e) => ci ? e.p.toLowerCase() : e.p);
	}

	/** Overlapping files in an explicit write scope are outputs, tracked separately. */
	private async inputDigest(t: Task, root = this.root): Promise<string> {
		const scopes = [...t.read, ...artifactPaths(t.hard)];
		if (!scopes.length) return "";
		const m = await capture(root, scopes, { git: this.isGit });
		if (!t.write.length) return m.digest;
		const ci = caseInsensitive(root);
		return makeManifest(m.entries.filter((e) => !inScope(e.p, t.write, ci))).digest;
	}

	private async matchesRevision(t: Task, revision: string): Promise<boolean> {
		const rev = this.snapshot!.revisions[revision];
		if (!rev || t.candidate !== revision) return false;
		const m = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit });
		return m.digest === rev.outputs && await this.inputDigest(t) === rev.inputs;
	}

	/** Pi keys a persisted session by both worker id and cwd. Rebuild any delta
	 * if the old session has disappeared, including after process recovery. */
	private async dispatchBrief(a: Attempt, cwd: string, task?: Task): Promise<string> {
		const d = this.snapshot!;
		if (a.packet) {
			const packet: ConsultationPacket = JSON.parse(a.brief);
			extractEvidence(packet.evidence, this.root, cwd, d, a.packet.pins);
		}
		if (a.sessionMode !== "resumed") return a.brief;
		const session = d.workers[a.worker]?.session;
		if (session && (this.run !== runWorker ||
			(await import("@earendil-works/pi-coding-agent")).SessionManager.findById(cwd, session, join(this.stateDir, "sessions"))))
			return a.brief;

		let brief = a.brief;
		if (a.purpose === "implement" && task) {
			brief = this.implementBrief(d, task, a.repair, await this.scopeListing(task), undefined, a.assignment, a.n);
		} else if (a.purpose === "verify" && task) {
			brief = this.verifyBrief(d, task, a.revision!);
		} else if (a.packet) {
			const history = Object.values(d.attempts).filter((p) => p.worker === a.worker && p.status === "SUCCEEDED");
			// A prior restore already includes all older evidence.
			const prior = history.slice(Math.max(0, history.map((p) => p.sessionMode).lastIndexOf("missing")));
			const packet: ConsultationPacket = JSON.parse(brief);
			const earlier = prior.map((p) => JSON.parse(p.brief) as ConsultationPacket);
			packet.evidence = [...earlier.flatMap((p) => p.evidence), ...packet.evidence];
			brief = JSON.stringify(Object.assign({}, ...earlier, packet));
		}
		await this.mutate((ledger) => {
			const attempt = ledger.attempts[a.id];
			attempt.sessionMode = "missing";
			attempt.brief = brief;
			if (attempt.packet) {
				attempt.packet.bytes = Buffer.byteLength(brief);
				attempt.packet.evidenceCount = JSON.parse(brief).evidence.length;
			}
		}, "session restore");
		return brief;
	}

	private launch(a: Attempt, base: Role): void {
		const role: Role = { ...base, thinking: (a.thinking as Thinking) ?? base.thinking };
		if (a.packet) Object.assign(role, { tools: [], context: false, prompt: solPrompt });
		if (a.origin === "evidence") role.prompt += "\n" + evidencePrompt;
		const ctl = new AbortController();
		this.controllers.set(a.id, ctl);
		const p = (async () => {
			let pre: Manifest | undefined;
			let cwd = a.cwd;
			const task = a.task ? this.snapshot!.tasks[a.task] : undefined;
			let wtError: string | undefined;
			if (a.purpose === "implement" && task?.isolate) {
				// Isolated tasks hold no write locks, so they must never run in place.
				if (!this.isGit) wtError = "isolate requires a git repository";
				else try {
					const wt = await createWorktree(this.root, join(this.stateDir, "wt", digest(a.worker)), [...task.write, ...task.read, ...artifactPaths(task.hard)]);
					this.worktrees.set(a.id, wt);
					cwd = join(wt.dir, relative(realpathSync(this.root), realpathSync(a.cwd)));
				} catch (err) {
					wtError = `worktree failed: ${(err as Error).message}`;
				}
			}
			if (a.purpose === "implement" && !this.worktrees.has(a.id)) {
				try {
					pre = await capture(this.root, undefined, { git: this.isGit });
					this.before.set(a.id, pre);
				} catch {
					/* attribution only */
				}
			}
			let r: WorkerResult;
			let inputs = "";
			try {
				if (task && (a.purpose === "implement" || a.purpose === "design") && !wtError) {
					inputs = await this.inputDigest(task, this.worktrees.get(a.id)?.dir);
				}
				if (wtError) throw new Error(wtError);
				if (task && a.purpose === "verify" && !await this.matchesRevision(task, a.revision!)) {
					// No model work or evidence against a revision that already moved.
					return await this.discardStaleReview(a);
				}
				const brief = await this.dispatchBrief(a, cwd, task);
				if (ctl.signal.aborted || this.stopping) throw new Error("aborted");
				this.ledger.assertOwner();
				r = await this.run({
					worker: a.worker,
					role,
					task: brief,
					...(a.packet || a.origin === "evidence" ? { structured: false, packetJson: true, noTools: !!a.packet } : {}),
					cwd,
					stateDir: this.stateDir,
					defaultModel: this.defaultModel,
					timeoutMs: this.config.timeoutSeconds * 1000,
					signal: ctl.signal,
					onProgress: (l) => {
						this.progress.set(a.id, l);
						this.onProgress?.();
					},
				});
			} catch (err) {
				r = {
					worker: a.worker,
					role: a.role,
					ok: false,
					exitCode: 127,
					output: "",
					truncated: false,
					error: `launch failed: ${(err as Error).message}`,
					failure: "infra",
					observed: [],
					usage: emptyUsage(),
					transcript: "",
					ms: 0,
				};
			}
			this.progress.delete(a.id);
			try {
				await this.onComplete(a, r, inputs);
			} catch (err) {
				const message = `${a.id}: completion handling failed: ${(err as Error).message}`;
				if (this.snapshot!.attempts[a.id].status === "RUNNING") {
					await this.mutate((d) => {
						ops.cancelAttempt(d, a.id, message);
						if (a.task) ops.block(d, a.task, message);
						return message;
					});
				}
				this.emit(message, { task: a.task, attention: true });
			} finally {
				// Infra failures, shutdown and discarded completions skip integrate().
				const wt = this.worktrees.get(a.id);
				if (wt) {
					await removeWorktree(this.root, wt);
					this.worktrees.delete(a.id);
				}
				// Late results cannot submit work, but their reported spend still counts.
				if (!this.snapshot!.attempts[a.id]?.usage) {
					const usage = this.resultFields(r).usage;
					await this.mutate((d) => {
						const cur = d.attempts[a.id];
						if (cur?.runtime === this.ledger.runtime && cur.startedAt && !cur.usage) {
							cur.usage = usage;
							cur.model = r.model ?? cur.model;
							cur.endedAt = new Date().toISOString();
						}
					}, "late usage");
				}
			}
		})().finally(() => {
			this.draining.delete(a.id);
			this.controllers.delete(a.id);
			this.running.delete(a.id);
			this.before.delete(a.id);
			void this.pump();
		});
		this.running.set(a.id, p);
	}

	private async onComplete(a: Attempt, r: WorkerResult, inputs: string): Promise<void> {
		// Shutting down: leave the attempt RUNNING; recovery on the next load expires and redoes it.
		if (this.stopping) return;
		const cur = this.snapshot!.attempts[a.id];
		// Discard late submissions. The launch cleanup accounts for their usage.
		if (cur.status !== "RUNNING") {
			this.emit(`${a.id} finished after ${cur.status}; result discarded`, { task: a.task });
			return;
		}
		let outcome: "decision" | "needs_evidence" | undefined;
		if (r.ok && (a.packet || a.origin === "evidence")) {
			try {
				if (a.packet) {
					const result = parseConsultationResult(r.output);
					outcome = result.status;
					r.output = JSON.stringify(result);
				} else {
					const { evidence, observed } = JSON.parse(r.output);
					const { items } = extractEvidence(evidence, this.root, a.cwd, this.snapshot!);
					r.output = JSON.stringify({ evidence: items, observed });
				}
			} catch (err) {
				r = { ...r, ok: false, failure: "malformed", output: "", error: "Invalid consultation response: " + (err as Error).message };
			}
		}
		if (a.purpose === "consult") this.outputs.set(a.id, r.output);
		// Infra failures: retry without consuming the task's rework budget.
		if (!r.ok && r.failure === "infra" && r.error !== "aborted") {
			const tries = (this.infraTries.get(a.task ?? a.id) ?? 0) + 1;
			this.infraTries.set(a.task ?? a.id, tries);
			const role = this.roles.get(a.role)!;
			if (isRateLimit(r.error)) {
				const backoff = Math.min(120_000, 5_000 * 2 ** (tries - 1));
				this.cooldown.set(this.provider(role), Date.now() + backoff);
			}
			await this.mutate((d) => ops.complete(d, a.id, this.ledger.runtime, { ...this.resultFields(r) }).event, "complete");
			if (a.task && tries <= this.config.infraRetries) {
				this.emit(`${a.id} infra failure (${r.error}); retry ${tries}/${this.config.infraRetries}`, { task: a.task });
				if (a.purpose === "implement") await this.enqueueImplement(a.task, { worker: a.worker }).catch(() => undefined);
				else if (a.purpose === "design") {
					await this.mutate((d) => ((d.tasks[a.task!].designSpec = undefined), "design retry"));
					await this.maybeDesign(a.task).catch(() => undefined);
				} else await this.enqueueVerify(a.task).catch(() => undefined);
			} else if (a.task && a.purpose === "design") {
				this.emit(`${a.task}: probe design failed (${r.error}); continuing without probes`, { task: a.task });
				await this.evaluate(a.task);
			} else if (a.task) {
				await this.mutate((d) => ops.fail(d, a.task!, `infrastructure: ${r.error}`));
				this.emit(`${a.task} FAILED: infrastructure (${r.error}) after ${tries} tries`, { task: a.task, attention: true });
			} else this.emit(`${a.id} ${a.worker} failed: ${r.error}`);
			return;
		}
		this.infraTries.delete(a.task ?? a.id);
		if (r.error !== "aborted") {
			const k = this.workerKey(a);
			this.profiles.observeAttempt(k.key, k.thinking, this.resultFields(r).usage, r.ms, a.est);
		}
		if (a.purpose === "consult" || !a.task) {
			await this.mutate((d) => {
				const packet = d.attempts[a.id].packet;
				if (packet) packet.result = outcome;
				return ops.complete(d, a.id, this.ledger.runtime, this.resultFields(r)).event;
			}, "complete");
			this.emit(`${a.id} ${a.worker} ${r.ok ? "SUCCEEDED" : "FAILED"}`);
			return;
		}
		if (a.purpose === "implement") return this.onImplemented(a, r, inputs);
		if (a.purpose === "design") return this.onDesigned(a, r, inputs);
		return this.onVerified(a, r);
	}

	private resultFields(r: WorkerResult) {
		const role = this.roles.get(r.role);
		return {
			ok: r.ok,
			error: r.error ?? (r.malformed ? `malformed completion: ${r.malformed}` : undefined),
			failure: r.failure === "malformed" ? ("malformed" as const) : r.failure,
			usage: priceUsage(r.usage, r.model?.includes("/") ? r.model : role ? this.modelOf(role) : r.model, this.config),
			completion: r.completion,
			observed: r.observed,
			ptr: r.transcript,
			session: r.session,
			model: r.model,
		};
	}

	/**
	 * Isolated attempts integrate one at a time (merge -> capture -> checks ->
	 * acceptance), so a later merge never moves files under an earlier check.
	 */
	private async onImplemented(a: Attempt, r: WorkerResult, inputs: string): Promise<void> {
		if (this.worktrees.has(a.id)) {
			// Never wait for another merge while holding a read lock it needs.
			if (this.snapshot!.locks.some((l) => l.attempt === a.id && l.mode === "read")) {
				await this.mutate((d) => ops.prepareMerge(d, a.id), "prepare merge");
			}
			return this.mergeLock(() => this.integrate(a, r, inputs));
		}
		return this.integrate(a, r, inputs);
	}

	private async integrate(a: Attempt, r: WorkerResult, inputs: string): Promise<void> {
		const id = a.task!;
		const status = r.completion?.status ?? (r.ok ? "partial" : "failed");
		// Mechanical capture: scoped outputs + attribution of changed files.
		let outputs: Manifest | undefined;
		let snapErr: string | undefined;
		let changed: string[] = [];
		let outOfScope: string[] = [];
		const t0 = this.snapshot!.tasks[id];
		let mergeErr: string | undefined;
		let assessedOutputs: string | undefined;
		const wt = this.worktrees.get(a.id);
		if (wt) {
			try {
				// Validate (scope, clean apply) and merge; wait while a direct writer holds overlapping paths.
				const ok = r.ok && (status === "success" || status === "partial");
				if (ok) {
					if (r.completion?.criteria?.length) {
						assessedOutputs = (await capture(wt.dir, t0.write.length ? t0.write : undefined, { git: true })).digest;
					}
					const busy = () => {
						const d = this.snapshot!;
						const mine = t0.write.length ? t0.write : [""];
						if (d.locks.some((l) => (l.mode === "write" || l.mode === "guard" || this.config.strictReads) && l.attempt !== a.id && mine.some((w) => overlaps(w, l.key)))) return true;
						if (this.config.strictReads && d.locks.some((l) => l.mode === "write" && l.attempt !== a.id &&
							[...t0.read, ...artifactPaths(t0.hard)].some((key) => overlaps(key, l.key)))) return true;
						return mine.some((key) => checkingTask(d, key));
					};
					const valid = () => {
						const cur = this.snapshot!.attempts[a.id];
						return cur.status === "RUNNING" && this.snapshot!.tasks[id].phase === "open" && !cur.stale && !this.stopping;
					};
					for (let i = 0; i < 1200 && busy() && valid(); i++) await new Promise((res) => setTimeout(res, 250));
					// Never merge for an attempt that was cancelled, superseded or went stale meanwhile.
					const currentInputs = await this.inputDigest(t0);
					if (!valid()) mergeErr = "attempt no longer current; not merged";
					else if (inputs !== currentInputs) mergeErr = "read inputs changed during implementation; not merged";
					else if (busy()) mergeErr = "overlapping writer or check still active after 300s; not merged";
					else {
						const m = await mergeWorktree(this.root, wt, t0.write, caseInsensitive(this.root), async () => {
							this.ledger.assertOwner();
							if (!valid() || busy()) throw new LedgerError("integration cancelled or workspace busy");
							await this.mutate((d) => ops.reserveMerge(d, a.id, this.config.strictReads), "merge");
							if (inputs !== await this.inputDigest(t0) || !valid()) throw new LedgerError("inputs changed before integration", "stale");
						});
						if (!m.ok) mergeErr = m.error;
						changed = m.changed;
					}
				}
			} catch (err) {
				if (!(err instanceof LedgerError)) throw err;
				mergeErr = err.message;
			} finally {
				await removeWorktree(this.root, wt);
				this.worktrees.delete(a.id);
			}
		}
		try {
			outputs = await capture(this.root, t0.write.length ? t0.write : undefined, { git: this.isGit });
			const pre = this.before.get(a.id);
			if (pre) {
				const post = await capture(this.root, undefined, { git: this.isGit });
				const all = changedPaths(diff(pre, post));
				const d = this.snapshot!;
				// Changes inside the write scopes of attempts that ran concurrently are attributed to them.
				const myStart = Date.parse(d.attempts[a.id].startedAt ?? new Date().toISOString());
				const others = Object.values(d.attempts)
					.filter((o) => o.id !== a.id && o.task && o.purpose === "implement" && o.startedAt && (!o.endedAt || Date.parse(o.endedAt) >= myStart))
					.flatMap((o) => {
						const w = d.tasks[o.task!].write;
						return w.length ? w : [""];
					});
				changed = all.filter((p) => !t0.write.length || inScope(p, t0.write));
				outOfScope = all.filter((p) => t0.write.length && !inScope(p, t0.write) && !inScope(p, others));
			}
		} catch (err) {
			snapErr = err instanceof SnapshotError ? err.message : `snapshot failed: ${(err as Error).message}`;
		}
		if (r.ok && !mergeErr) {
			try {
				if (inputs !== await this.inputDigest(t0)) mergeErr = "read inputs changed during implementation";
			} catch (err) {
				snapErr = (err as Error).message;
			}
		}
		const assessmentChanged = assessedOutputs !== undefined && assessedOutputs !== outputs?.digest;
		const submit = r.ok && !snapErr && !mergeErr && (status === "success" || status === "partial");
		const res = await this.mutate((d) => {
			const done = ops.complete(d, a.id, this.ledger.runtime, this.resultFields(r));
			if (!done.accepted) return { event: done.event, rev: undefined as string | undefined, accepted: false };
			const att = d.attempts[a.id];
			if (att.stale) return { event: `${done.event}; stale (${att.stale}), not submitted`, rev: undefined, accepted: true };
			if (!submit) return { event: done.event, rev: undefined, accepted: true };
			const rev = ops.submit(d, { task: id, attempt: a.id, outputs: outputs!.digest, outputCount: outputs!.entries.length, outputPaths: this.outputPaths(outputs!), inputs, changed, outOfScope, cwd: a.cwd });
			if (!assessmentChanged && r.completion?.criteria?.length) this.recordCriteria(d, id, a.id, r.completion.criteria);
			this.handled.add(rev.id);
			return { event: `${done.event}; submitted ${rev.id} (${changed.length} changed)`, rev: rev.id, accepted: true };
		}, "complete");
		this.emit(`${res.event}${r.completion?.summary ? ` — ${r.completion.summary.slice(0, 160)}` : ""}`, { task: id });
		// Result not accepted (attempt cancelled/expired/superseded): whoever ended it owns what happens next.
		if (!res.accepted) return;
		const att = this.snapshot!.attempts[a.id];
		if (att.stale) {
			// Inputs changed underneath: restart against the new inputs (no retry budget).
			await this.enqueueImplement(id, { worker: a.worker }).catch((err) => this.emit(`${id}: restart failed: ${err.message}`, { task: id, attention: true }));
			return;
		}
		if (mergeErr) return this.rework(id, a, `${mergeErr}\nThe workspace may have changed since your attempt started; redo the change against the current files.`);
		if (snapErr) return this.escalate(id, `snapshot failed: ${snapErr}`);
		if (outOfScope.length) this.emit(`${id}: ${a.worker} changed files outside its write scope: ${outOfScope.join(", ")}`, { task: id, attention: true });
		if (status === "blocked") {
			const q = r.completion?.escalation?.question ?? r.completion?.unresolved?.join("; ") ?? "worker blocked";
			await this.mutate((d) => ops.block(d, id, q));
			this.emit(`${id} BLOCKED by ${a.worker}: ${q}`, { task: id, attention: true });
			return;
		}
		if (!res.rev) return this.rework(id, a, r.error ?? `worker reported ${status}${r.completion?.unresolved?.length ? `: ${r.completion.unresolved.join("; ")}` : ""}`);
		// Implementor self-assessment of criteria without checks (claims; eligibility decided by policy).
		if (assessmentChanged) {
			this.emit(id + ": integrated outputs differ from the worker snapshot, discarded self-assessment", { task: id });
		}
		await this.afterSubmit(id);
	}

	private async discardStaleReview(a: Attempt, r?: WorkerResult): Promise<void> {
		const id = a.task!;
		const done = await this.mutate((d) => ops.complete(d, a.id, this.ledger.runtime, {
			ok: false, failure: "stale", error: "revision changed during verification",
			usage: r ? this.resultFields(r).usage : emptyUsage(),
		}), "discard review");
		if (!done.accepted || this.stopping || this.snapshot!.tasks[id].candidate !== a.revision) return;
		if (!await this.detectDrift(id)) this.handled.delete(a.revision!);
	}

	private async onVerified(a: Attempt, r: WorkerResult): Promise<void> {
		const id = a.task!;
		const report = r.completion;
		const crit = report?.criteria ?? [];
		const task = this.snapshot!.tasks[id];
		if (!await this.matchesRevision(task, a.revision!)) return this.discardStaleReview(a, r);
		const duplicate = new Set(crit.map((x) => x.id)).size !== crit.length;
		const unknownFailure = crit.some((x) => x.result === "FAIL" && !task.criteria.some((c) => c.id === x.id));
		const defect = report?.unresolved?.find((s) => /^\s*defect\s*:/i.test(s));
		const contradiction = defect && !crit.some((x) => x.result === "FAIL" && task.criteria.some((c) => c.id === x.id));
		// A runtime check can already decide a criterion below high risk.
		// High risk always requires the complete independent review.
		const snapshot = this.snapshot!;
		const complete = this.verifierCriteria(snapshot, task, a.revision!).every((c) =>
			(task.risk !== "high" && c.check && criterionStatus(snapshot, task, snapshot.revisions[a.revision!], c).pass) ||
			crit.some((x) => x.id === c.id && (x.result === "PASS" || x.result === "FAIL")));
		// Older reviewers used failed for the artifact verdict. Salvage only
		// explicit negative evidence. Never promote a PASS from such a report.
		const failures = crit.filter((c) => c.result === "FAIL" && task.criteria.some((t) => t.id === c.id));
		const negative = report?.status === "failed" && failures.length > 0 && !report.escalation;
		const verdicts = negative || !complete ? failures : crit;
		const usable = r.ok && !r.malformed && (report?.status === "success" || negative) &&
			(complete || (task.risk !== "high" && failures.length > 0)) && !duplicate && !contradiction && !unknownFailure;
		const problem = r.error ?? r.malformed ?? (duplicate ? "duplicate criterion verdict"
			: unknownFailure ? "FAIL for unknown criterion"
			: contradiction ? "unresolved defect without a failing verdict: " + defect
			: !complete ? (task.risk === "high" ? "incomplete high-risk verdict" : "incomplete verdict") : report?.status ?? "no completion");
		const fields = this.resultFields(r);
		// Release the guard and attach all verdicts in the same ledger transaction.
		const done = await this.mutate((d) => {
			const result = ops.complete(d, a.id, this.ledger.runtime, usable ? fields : { ...fields, ok: false, error: problem });
			if (result.accepted && usable && d.tasks[id].candidate === a.revision) {
				const reported = new Set(verdicts.map((c) => c.id));
				const missing = this.verifierCriteria(d, d.tasks[id], a.revision!).filter((c) => !reported.has(c.id))
					.map((c) => ({ id: c.id, result: "NOT_RUN" as const, note: "not reported by verifier" }));
				this.recordCriteria(d, id, a.id, [...verdicts, ...missing]);
			}
			return result;
		}, "complete");
		if (!done.accepted || this.snapshot!.tasks[id].candidate !== a.revision) return;
		if (!usable) {
			if (report?.status === "blocked") return this.escalate(id, report.escalation?.question || report.summary || "verifier blocked");
			this.emit(`${a.id} verification of ${id} unusable (${problem})`, { task: id });
			const d = this.snapshot!;
			const tries = d.tasks[id].attempts.filter((x) => d.attempts[x].purpose === "verify" && d.attempts[x].revision === a.revision).length;
			if (tries < 2 && d.tasks[id].candidate === a.revision) {
				try {
					if (await this.enqueueVerify(id)) return;
				} catch (err) {
					if (this.snapshot!.tasks[id].candidate === a.revision && this.snapshot!.tasks[id].phase === "open")
						return this.escalate(id, `${a.id} verification retry unavailable: ${(err as Error).message}`);
					return;
				}
			}
			return this.escalate(id, `verification produced no usable result (${problem})`);
		}
		const cx = (report.probes ?? []).filter((p) => failures.some((c) => c.id === p.criterion));
		if (cx.length && !this.probesOff) await this.adoptCounterexamples(a, cx);
		this.emit(`${a.id} verified ${a.revision}: ${verdicts.map((c) => `${c.id}=${c.result}`).join(" ") || "no criteria"}`, { task: id });
		if (this.snapshot!.tasks[id].candidate === a.revision) await this.evaluate(id);
	}

	private recordCriteria(d: LedgerData, task: string, attempt: string, crit: NonNullable<Completion["criteria"]>): void {
		const a = d.attempts[attempt];
		const ids = new Set(d.tasks[task].criteria.map((c) => c.id));
		for (const c of crit) {
			// A single report cannot supersede its own failure.
			if (!ids.has(c.id) || (c.result !== "FAIL" && crit.some((x) => x.id === c.id && x.result === "FAIL"))) continue;
			const method = a.purpose + " " + a.role + (c.location ? " " + c.location : "") + (c.note ? ": " + c.note.slice(0, 200) : "");
			ops.evidence(d, { task, criterion: c.id, result: c.result, method, by: a.worker, kind: "assessment", source: { attempt } });
		}
	}

	/** After a new candidate: run declared checks, then verification/acceptance policy. */
	private async afterSubmit(id: string): Promise<void> {
		const t = this.snapshot!.tasks[id];
		const rev = t.candidate;
		if (rev) this.handled.add(rev);
		if (rev && after(t).length) {
			// Built ahead of staged producers: checks and verification wait for their final revisions.
			const pend = pendingAfter(this.snapshot!, t);
			if (pend.length) {
				this.emit(`${id} ${rev} built ahead of ${pend.join(",")}; checks and verification wait for their acceptance`, { task: id });
				return;
			}
			if (unpinnedAfter(this.snapshot!, t, this.snapshot!.revisions[rev]).length) {
				const nr = await this.mutate((d) => ops.repin(d, id), "repin");
				if (nr) {
					this.handled.add(nr.id);
					this.emit(`${id}: staged deps accepted; ${rev} re-pinned as ${nr.id}, checking`, { task: id });
					return this.afterSubmit(id);
				}
			}
		}
		const ok = await this.runChecks(id);
		if (ok === "drift") return;
		await this.evaluate(id);
	}

	private checkRuns = new Map<string, Promise<unknown>>();

	/** Probe design and root rechecks can arrive during the original check suite. */
	async runChecks(id: string, only?: string[]): Promise<"ok" | "fail" | "drift" | "none" | "blocked"> {
		const rev = this.snapshot!.tasks[id].candidate;
		const prior = this.checkRuns.get(id) ?? Promise.resolve();
		const run = prior.catch(() => undefined).then(() =>
			this.snapshot!.tasks[id].candidate === rev ? this.checkCandidate(id, only) : "drift" as const);
		this.checkRuns.set(id, run);
		try {
			return await run;
		} finally {
			if (this.checkRuns.get(id) === run) {
				this.checkRuns.delete(id);
				if (!this.running.size && !this.stopping) void this.pump();
			}
		}
	}

	private async checkCandidate(id: string, only?: string[]): Promise<"ok" | "fail" | "drift" | "none" | "blocked"> {
		const d0 = this.snapshot!;
		const t0 = d0.tasks[id];
		const revId = t0.candidate;
		if (!revId) return "none";
		const checks = t0.criteria.filter((c) => c.check && (!only || only.includes(c.id)));
		const probes = this.probesOff ? [] : activeProbes(t0).filter((p) => p.inputs === d0.revisions[revId].inputs && (!only || only.includes(p.criterion)));
		if (!checks.length && !probes.length) return "none";
		const rev0 = d0.revisions[revId];
		const commands: { crit: string; label: string; command: string; probe?: Probe }[] = [
			...checks.map((c) => ({ crit: c.id, label: c.id, command: c.check! })),
			...probes.map((p) => ({ crit: p.criterion, label: p.id, command: p.command, probe: p })),
		];
		const criteria = [...new Set(commands.map((c) => c.crit))];
		const acquired = await this.mutate((d) => {
			const t = d.tasks[id];
			if (t.phase !== "open" || t.candidate !== revId || d.project.state !== "OPEN") return false;
			if (d.locks.some((l) => l.mode === "write" && checkScopes(t).some((key) => overlaps(key, l.key)))) return false;
			ops.beginChecks(d, d.revisions[revId], criteria);
			return `${id} checking ${revId}`;
		});
		if (!acquired) {
			this.handled.delete(revId);
			this.emit(id + ": check deferred because the candidate is unavailable", { task: id });
			return "drift";
		}
		let result: "ok" | "fail" = "ok";
		let completed = false;
		try {
			const reports: string[] = [];
			const stable = async () => {
				const d = this.snapshot!;
				if (d.tasks[id].candidate !== revId || d.tasks[id].phase !== "open" || this.stopping || d.project.state !== "OPEN") return false;
				const post = await capture(this.root, t0.write.length ? t0.write : undefined, { git: this.isGit }).catch(() => undefined);
				if (!post || post.digest !== rev0.outputs) {
					this.emit(id + ": outputs changed or unreadable during checks, evidence discarded (resolve recheck)", { task: id, attention: true });
					return false;
				}
				if (await this.inputDigest(t0) !== rev0.inputs) {
					await this.reopenForInputs(t0, revId);
					return false;
				}
				return true;
			};
			// Persist each stable observation before running the next command.
			// A later failure, interruption or drift cannot erase earlier failures.
			if (!await stable()) return "drift";
			for (const { crit, label, command, probe } of commands) {
				const x = await this.exec(command, rev0.cwd || this.cwd, id + "-" + label, id);
				if (!await stable()) return "drift";
				if (missingCommand(x)) {
					const reason = await this.mutate((d) => {
						if (d.tasks[id].candidate !== revId || d.tasks[id].phase !== "open" || d.project.state !== "OPEN") return;
						const ex = ops.execution(d, { ...x, task: id, revision: revId });
						return ops.block(d, id, `check environment ${ex.id}: ${x.tail.trim().slice(-240)}. Fix PATH and unblock, or amend the check.`);
					}, "check environment");
					if (!reason) return "drift";
					this.emit(reason, { task: id, attention: true });
					return "blocked"; // Keep pendingChecks until a real check runs.
				}
				const pass = x.exitCode === 0 && !x.timedOut;
				const report = await this.mutate((d) => {
					if (d.tasks[id].candidate !== revId || d.tasks[id].phase !== "open" || d.project.state !== "OPEN") throw new LedgerError("candidate changed during checks");
					const ex = ops.execution(d, { ...x, task: id, revision: revId });
					if (probe && !probe.decides && pass) return probe.id + ":" + crit + "=ok";
					const method = probe ? `probe ${probe.id} (${probe.source} by ${probe.by}): ${x.command.slice(0, 300)}` : "check: " + x.command;
					const ev = ops.evidence(d, { task: id, criterion: crit, result: pass ? "PASS" : "FAIL", method, by: "runtime", kind: "observed", source: { exec: ex.id }, ptr: x.ptr });
					return (probe ? probe.id + ":" : "") + crit + "=" + ev.result + (pass ? "" : `(exit ${x.exitCode}${x.timedOut ? " timeout" : ""})`);
				}, "evidence");
				if (!pass) result = "fail";
				reports.push(report);
			}
			completed = true;
			this.emit(`${id} checks @${revId}: ${reports.join(" ")}`, { task: id });
			return result;
		} finally {
			await this.mutate((d) => {
				ops.endChecks(d, d.revisions[revId], completed ? criteria : []);
				return `${id} checks done`;
			});
		}
	}

	private checks = new Map<() => void, string | undefined>();

	private stopChecks(tasks?: string[]): void {
		for (const [stop, task] of this.checks) {
			if (!tasks || (task && tasks.includes(task))) stop();
		}
	}

	/** Run a command as machine-observed evidence; full output to L3, tail kept. */
	exec(command: string, cwd: string, label: string, task?: string, stdin?: string, signal?: AbortSignal): Promise<{ command: string; cwd: string; exitCode: number; timedOut: boolean; ms: number; ptr: string; tail: string }> {
		return (async () => {
			const dir = join(this.stateDir, "checks");
			await mkdir(dir, { recursive: true });
			if (this.stopping || (task && (this.snapshot!.tasks[task]?.phase !== "open" || this.snapshot!.project.state !== "OPEN"))) {
				throw new LedgerError("check cancelled");
			}
			const ptr = join(dir, `${label.replace(/[^\w.-]/g, "_")}-${Date.now().toString(36)}.log`);
			const out = createWriteStream(ptr, { mode: 0o600 });
			let logError: Error | undefined;
			out.on("error", (err) => { logError = err; });
			const started = Date.now();
			let tail = "";
			let timedOut = false;
			const exitCode = await new Promise<number>((resolve) => {
				const p = spawn("/bin/sh", ["-c", command], { cwd, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], env: { PYTHONDONTWRITEBYTECODE: "1", ...process.env } });
				p.stdin.on("error", () => { /* a command may exit without reading its input */ });
				p.stdin.end(stdin);
				const onData = (c: Buffer) => {
					out.write(c);
					tail = (tail + c.toString()).slice(-1500);
				};
				p.stdout.on("data", onData);
				p.stderr.on("data", onData);
				const limit = this.config.checkTimeoutSeconds * 1000;
				let cancelled = false;
				const stop = () => {
					cancelled = true;
					stopProcessGroup(p, "SIGKILL");
					// Grandchildren may have inherited descriptors before detaching.
					p.stdout.destroy();
					p.stderr.destroy();
				};
				this.checks.set(stop, task);
				if (signal?.aborted) stop();
				else signal?.addEventListener("abort", stop, { once: true });
				const timer = limit > 0 ? setTimeout(() => {
					timedOut = true;
					stop();
				}, limit) : undefined;
				p.on("error", (err) => {
					tail += String(err);
				});
				p.on("close", (code) => {
					if (timer) clearTimeout(timer);
					this.checks.delete(stop);
				signal?.removeEventListener("abort", stop);
					resolve(cancelled ? 1 : (code ?? 1));
				});
			});
			await new Promise<void>((r) => out.end(r));
			if (logError) throw logError;
			return { command, cwd, exitCode, timedOut, ms: Date.now() - started, ptr, tail };
		})();
	}

	/** Policy evaluation for a submitted candidate: rework, verify, accept, or ask root. */
	private async evaluate(id: string): Promise<void> {
		const d = this.snapshot!;
		const t = d.tasks[id];
		if (d.project.state !== "OPEN" || t.phase !== "open" || !t.candidate || this.checkRuns.has(id)) return;
		const rev = d.revisions[t.candidate];
		const statuses = t.criteria.map((c) => ({ c, s: criterionStatus(d, t, rev, c) }));
		const failed = statuses.filter((x) => x.s.failures.length);
		if (failed.length) {
			const detail = failed
				.map(({ c, s }) => {
					const e = d.evidence[s.failures.at(-1)!];
					const x = e.source.exec ? d.executions[e.source.exec] : undefined;
					const hint = e.method.startsWith("probe ") ? "\n(independent probe from the spec or a reproduced counterexample; if you are certain the probe contradicts the spec, finish blocked and explain why in escalation)" : "";
					return `${c.id} FAIL by ${e.by}${x ? ` (\`${x.command.slice(0, 600)}\` exit ${x.exitCode}):\n${(x.tail ?? "").slice(-800)}` : `: ${e.method}`}${hint}`;
				})
				.join("\n");
			const last = t.attempts.map((x) => d.attempts[x]).filter((x) => x.purpose === "implement").at(-1);
			return this.rework(id, last, `${detail}${this.reviewReport(id, rev.id)}`);
		}
		if (activeAttempts(d, t, "design").length) {
			// Probes are on the way: running them is cheaper than a model review that they may make unnecessary.
			this.emit(`${id} ${rev.id} waits for probe design`, { task: id });
			return;
		}
		const gaps = acceptanceGaps(d, t);
		if (!gaps.length) {
			await this.tryAccept(id);
			return;
		}
		// Need independent assessment: queue a verifier once per candidate.
		const verified = t.attempts.some((x) => d.attempts[x]?.purpose === "verify" && d.attempts[x].revision === rev.id && ["QUEUED", "RUNNING", "SUCCEEDED"].includes(d.attempts[x].status));
		const needsVerify = gaps.some((g) => /no (independent )?PASS|independent verification/.test(g));
		if (needsVerify && !verified) {
			const v = await this.enqueueVerify(id).catch((err) => {
				this.emit(`${id}: cannot verify: ${err.message}`, { task: id, attention: true });
				return undefined;
			});
			if (v) this.emit(`${id} verify queued ${v.id} (${v.worker}) for ${rev.id}`, { task: id });
			return;
		}
		if (t.publish.length && gaps.every((g) => !/FAIL/.test(g))) {
			await this.mutate((L) => ops.publish(L, id)).then((e) => this.emit(e, { task: id }), () => undefined);
		}
		this.emit(`${id} needs root: ${gaps.join("; ")}`, { task: id, attention: true });
	}

	/** Verifier findings on a revision beyond per-criterion verdicts (defects, coverage gaps). */
	private reviewNotes(id: string, revId: string): string[] {
		const d = this.snapshot!;
		return d.tasks[id].attempts
			.map((x) => d.attempts[x])
			.filter((a) => a?.purpose === "verify" && a.status === "SUCCEEDED" && a.revision === revId && a.completion)
			.flatMap((a) => a.completion!.unresolved ?? []);
	}

	/** One consolidated report of every finding on a revision, for the rework brief. */
	private reviewReport(id: string, revId: string): string {
		const d = this.snapshot!;
		const vs = d.tasks[id].attempts.map((x) => d.attempts[x]).filter((a) => a?.purpose === "verify" && a.revision === revId && a.completion);
		if (!vs.length) return "";
		const lines: string[] = [];
		for (const a of vs) for (const c of a.completion!.criteria ?? []) if (c.result === "FAIL") {
			lines.push(`- ${c.id} (${a.worker})${c.location ? " " + c.location : ""}: ${c.note || a.completion!.summary}`);
			for (const p of a.completion!.probes ?? []) if (p.criterion === c.id) lines.push(`  Repro (${a.id}): ${p.command}`);
		}
		const notes = vs.flatMap((a) => a.completion!.unresolved ?? []);
		const defects = notes.filter((n) => !/^\s*coverage:/i.test(n));
		const coverage = notes.filter((n) => /^\s*coverage:/i.test(n));
		let out = "";
		if (lines.length) out += `\nIndependent review findings:\n${lines.join("\n")}`;
		if (defects.length) out += `\nDefects:\n${defects.map((n) => `- ${n.slice(0, 500)}`).join("\n")}`;
		if (coverage.length) out += `\nMissing regression tests (add them in this attempt too):\n${coverage.map((n) => `- ${n.slice(0, 300)}`).join("\n")}`;
		return out;
	}

	private policyAllows(t: Task): boolean {
		const p = this.config.autoAccept;
		if (p === "none" || t.risk === "high") return false;
		if (p === "routine") return t.risk === "routine";
		return true;
	}

	private async tryAccept(id: string, byRoot = false): Promise<string> {
		const t = this.snapshot!.tasks[id];
		if (!byRoot && !this.policyAllows(t)) {
			const msg = `${id} acceptable @${t.candidate}; awaiting root finalize (${t.risk} risk)`;
			this.emit(msg, { task: id, attention: true });
			return msg;
		}
		// Detect authorized changes since the candidate: create a root-authored revision.
		const drift = await this.detectDrift(id);
		if (drift) return drift;
		try {
			this.ledger.assertOwner();
			const r = await this.mutate((d) => {
				if (d.project.state !== "OPEN" || d.tasks[id].candidate !== t.candidate) throw new LedgerError("candidate changed during acceptance");
				return ops.accept(d, id);
			}, "accept");
			this.emit(r.event, { task: id });
			const notes = this.reviewNotes(id, this.snapshot!.tasks[id].accepted!.revision);
			if (notes.length) this.emit(`${id} accepted with review notes (advisory, not blocking): ${notes.join(" | ").slice(0, 800)}`, { task: id });
			this.releaseStaged();
			const d2 = this.snapshot!;
			const acc = d2.tasks[id].accepted?.revision;
			const by = acc ? d2.revisions[acc]?.attempt : undefined;
			if (by) this.outcome(d2.attempts[by], true);
			if (r.restart.length) await this.restart(r.restart, `${id} accepted with new outputs`);
			return r.event;
		} catch (err) {
			const msg = `${id}: ${(err as Error).message}`;
			this.emit(msg, { task: id, attention: true });
			return msg;
		}
	}

	/** If the scoped outputs moved since the candidate, resubmit as a root-authored revision and recheck. */
	private async detectDrift(id: string): Promise<string | undefined> {
		const d = this.snapshot!;
		const t = d.tasks[id];
		const rev = d.revisions[t.candidate!];
		let cur: Manifest;
		try {
			cur = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit });
		} catch (err) {
			const msg = `${id}: cannot verify workspace before acceptance: ${(err as Error).message}`;
			this.emit(msg, { task: id, attention: true });
			return msg;
		}
		if (await this.inputDigest(t) !== rev.inputs) return this.reopenForInputs(t, rev.id);
		if (cur.digest === rev.outputs) return undefined;
		// Who changed it? Another running writer's lock would make this an ownership violation.
		const writer = d.locks.find((l) => l.mode === "write" && (t.write.length ? t.write : [""]).some((w) => overlaps(w, l.key)));
		if (writer) {
			const msg = `${id}: outputs changed while ${writer.attempt} holds ${writer.key}; acceptance deferred`;
			this.emit(msg, { task: id, attention: true });
			return msg;
		}
		const nr = await this.mutate(
			(L) => {
				const r = ops.submit(L, { task: id, outputs: cur.digest, outputCount: cur.entries.length, outputPaths: this.outputPaths(cur), inputs: rev.inputs, changed: [], cwd: rev.cwd || this.cwd, author: "root", reason: `workspace changed after ${rev.id}` });
				this.handled.add(r.id);
				return r;
			},
			"submit",
		);
		const msg = `${id}: outputs changed after ${rev.id}; resubmitted as ${nr.id} (root-authored), rechecking`;
		this.emit(msg, { task: id });
		this.track(this.afterSubmit(id));
		return msg;
	}

	private outcome(a: Attempt | undefined, ok: boolean): void {
		if (!a || a.purpose !== "implement") return;
		const k = this.workerKey(a);
		this.profiles.observeOutcome(k.key, k.thinking, (a.n ?? 1) <= 1 ? "first" : "rework", ok);
	}

	private async rework(id: string, last: Attempt | undefined, reason: string): Promise<void> {
		const d = this.snapshot!;
		const t = d.tasks[id];
		if (t.phase !== "open") return;
		this.outcome(last, false);
		if (t.retries < this.config.retries) {
			// Forward-looking economics: is another attempt worth more than handing the task to root?
			const failures = t.attempts.filter((x) => d.attempts[x]?.purpose === "implement" && ["FAILED", "SUCCEEDED"].includes(d.attempts[x].status)).length;
			const k = last ? this.workerKey(last) : undefined;
			const all = candidates(this.config, this.roles, (r) => this.modelOf(r), this.profiles, t.role);
			const same = k ? (all.find((c) => c.key === k.key) ?? (last ? { role: last.role, thinking: k.thinking, model: "", key: k.key, profile: this.profiles.worker(k.key, k.thinking) } : undefined)) : undefined;
			const stronger = all.filter((c) => c.key !== k?.key);
			const dec = decideRetry(this.econ, t, same, stronger, this.profiles.root(this.rootModel), failures);
			if (dec.action === "root") {
				await this.mutate((L) => ops.fail(L, id, `retry not economical: ${reason.split("\n")[0].slice(0, 200)}`));
				this.emit(`${id} FAILED: further worker attempts are not worth their expected cost (${dec.why}); take it over or resolve retry: ${reason.slice(0, 1000)}`, { task: id, attention: true });
				return;
			}
			await this.adviseOnRepeat(id, reason).catch((err) => this.emit(`${id}: advisor consult failed: ${(err as Error).message}`, { task: id }));
			const opts = dec.action === "escalate-effort" && dec.worker ? { worker: last?.worker, role: dec.worker.role, thinking: dec.worker.thinking } : { worker: last?.worker, thinking: last?.thinking };
			await this.mutate((L) => {
				if (L.tasks[id].candidate !== t.candidate || L.tasks[id].specVersion !== t.specVersion) return;
				ops.deferRework(L, id, { rework: reason.slice(0, 5000), ...opts });
			}, "rework");
			this.emit(id + " rework requested (" + dec.why + "): " + reason.split("\n")[0].slice(0, 160), { task: id });
			void this.pump();
			return;
		}
		await this.mutate((L) => ops.fail(L, id, reason.split("\n")[0].slice(0, 300)));
		this.emit(`${id} FAILED after ${t.retries} reworks: ${reason.slice(0, 1200)}`, { task: id, attention: true });
	}

	private async escalate(id: string, reason: string): Promise<void> {
		await this.mutate((L) => ops.block(L, id, reason));
		this.emit(`${id} BLOCKED: ${reason}`, { task: id, attention: true });
	}

	private async restart(attempts: string[], reason: string): Promise<void> {
		const d = this.snapshot!;
		for (const id of attempts) {
			const a = d.attempts[id];
			await this.mutate((L) => ops.cancelAttempt(L, id, `stale: ${reason}`, "SUPERSEDED"));
			this.abortWorkers([id]);
			this.emit(`${id} superseded (${reason}); restarting ${a.task}`, { task: a.task });
			if (a.task && a.purpose === "implement") await this.enqueueImplement(a.task, { worker: a.worker }).catch(() => undefined);
		}
	}

	// ------------------------------------------------------------------ root operations

	private abortWorkers(ids: string[]): void {
		for (const id of ids) {
			const ctl = this.controllers.get(id);
			if (!ctl) continue;
			this.draining.add(id);
			ctl.abort();
		}
	}

	async cancelAttempts(ids: string[], reason: string): Promise<string[]> {
		const out: string[] = [];
		for (const id of ids) {
			out.push(await this.mutate((d) => ops.cancelAttempt(d, id, reason)));
			this.abortWorkers([id]);
		}
		return out;
	}

	async cancel(o: { tasks?: string[]; all?: boolean; reason: string }): Promise<string> {
		await this.init();
		const d = this.snapshot!;
		const ids = o.all ? Object.keys(d.tasks).filter((id) => !["done", "cancelled"].includes(d.tasks[id].phase)) : (o.tasks ?? []);
		const events: string[] = [];
		const abort: string[] = [];
		await this.mutate((L) => {
			for (const id of ids) {
				const r = ops.cancel(L, id, o.reason);
				events.push(...r.events);
				abort.push(...r.abort);
			}
			if (o.all) {
				for (const a of Object.values(L.attempts)) if (!a.task && (a.status === "QUEUED" || a.status === "RUNNING")) (abort.push(a.id), ops.cancelAttempt(L, a.id, o.reason));
				events.push(ops.finish(L, "CANCELLED", o.reason));
			}
			return events.join("; ");
		}, "cancel");
		this.abortWorkers(abort);
		this.stopChecks(o.all ? undefined : ids);
		if (o.all) {
			this.auto = false;
			clearTimeout(this.pumpTimer);
		}
		for (const e of events) this.emit(e);
		return events.join("\n");
	}

	/** Root decisions on exceptions. */
	async resolve(p: ResolveParams): Promise<string> {
		await this.init();
		this.unenqueueable.clear();
		const need = <T>(v: T | undefined, n: string): T => {
			if (v === undefined || v === null || v === "") throw new LedgerError(`${p.action} needs ${n}`);
			return v;
		};
		const id = p.task;
		switch (p.action) {
			case "takeover": {
				const tid = need(id, "task");
				const reason = need(p.note, "note (reason)");
				return this.mutate((d) => {
					const t = d.tasks[tid];
					if (!t?.candidate || d.revisions[t.candidate].status !== "submitted" || d.project.state !== "OPEN")
						throw new LedgerError(`${tid}: takeover requires a submitted candidate`);
					if (t.checking || activeAttempts(d, t).length) throw new LedgerError(`${tid}: wait for work to finish`);
					ops.block(d, tid, "root repair: " + reason);
					t.takeover = t.candidate;
					return `${tid} root repair reserved for ${t.candidate}. Edit the scoped files then resolve recheck.`;
				}, "takeover");
			}
			case "retry": {
				const t = this.snapshot!.tasks[need(id, "task")];
				if (!t) throw new LedgerError(`unknown task ${id}`);
				let guidance = p.note;
				let role = p.role;
				// Escalation to a reasoning role: consult it, then hand its answer to the implementer.
				const r = role ? this.roles.get(role) : undefined;
				if (role && !r) throw new LedgerError(`unknown role ${role}`);
				if (r && isSol(this.modelOf(r))) throw new LedgerError("Submit a Sol consultation packet via delegate first, then retry with its decision in note.");
				let consulted = "";
				if (r?.readOnly) {
					const d = this.snapshot!;
					const last = t.attempts.map((x) => d.attempts[x]).filter((a) => a.purpose === "implement").at(-1);
					const question = [
						`Task ${t.id}: ${t.goal}`,
						t.brief ? `Details: ${t.brief}` : "",
						`Criteria: ${t.criteria.map((c) => `${c.id}: ${c.text}${c.check ? ` [${c.check}]` : ""}`).join("; ")}`,
						t.blocker ? `Blocker: ${t.blocker}` : t.note ? `Last failure: ${t.note}` : "",
						last?.completion ? `Last attempt (${last.worker}): ${last.completion.summary} ${last.completion.unresolved?.join("; ") ?? ""}` : "",
						t.candidate ? this.reviewReport(t.id, t.candidate) : "",
						p.note ? `Root's question: ${p.note}` : "",
						"Give the implementer a precise, actionable resolution.",
					]
						.filter(Boolean)
						.join("\n");
					consulted = await this.consult({ role: role!, task: question }, undefined, "retry");
					guidance = `${p.note ? `${p.note}\n` : ""}Advice from ${role}: ${consulted.split("\n").slice(1).join("\n").slice(0, 2000)}`;
					role = undefined;
				}
				if (t.phase === "blocked" || t.phase === "failed") await this.mutate((d) => ops.resume(d, id!, p.note));
				else if (t.phase === "done") await this.mutate((d) => ops.reopen(d, id!, need(p.note, "note (reason)")).event);
				else if (t.candidate) {
					await this.mutate((d) => {
						const ev = ops.rejectCandidate(d, id!, p.note ?? "root requested retry");
						d.tasks[id!].retries = 0;
						return ev;
					});
				}
				if (guidance) {
					await this.mutate((d) => {
						d.tasks[id!].guidance = guidance;
						return `${id} guidance set`;
					});
				}
				const worker = p.fresh ? undefined : t.attempts.map((x) => this.snapshot!.attempts[x]).filter((a) => a.purpose === "implement").at(-1)?.worker;
				const a = await this.enqueueImplement(id!, { worker, role, fresh: p.fresh });
				await this.execute({ tasks: this.focus ? [...this.focus, id!] : undefined });
				return `${consulted ? `${consulted.split("\n")[0]}\n` : ""}${id} retry queued ${a.id} (${a.worker})`;
			}
			case "verify": {
				const a = await this.enqueueVerify(need(id, "task"));
				void this.pump();
				return a ? `${id} verify queued ${a.id} (${a.worker})` : `${id}: nothing to verify`;
			}
			case "recheck": {
				const tid = need(id, "task");
				const t = this.snapshot!.tasks[tid];
				if (!t?.candidate) throw new LedgerError(`${tid}: no candidate`);
				if (t.phase === "blocked" && t.takeover === t.candidate) {
					await this.mutate((d) => {
						if (d.tasks[tid].takeover !== t.candidate || d.tasks[tid].candidate !== t.candidate)
							throw new LedgerError("takeover candidate changed");
						return ops.resume(d, tid, "root repair complete");
					});
				}
				const drift = await this.detectDrift(tid);
				if (drift) return drift;
				const r = await this.runChecks(tid);
				if (r !== "drift") await this.evaluate(tid);
				return `${tid} recheck: ${r}`;
			}
			case "reopen": {
				const r = await this.mutate((d) => ops.reopen(d, need(id, "task"), need(p.note, "note (reason)")));
				if (r.restart.length) await this.restart(r.restart, `${id} reopened`);
				void this.pump();
				return r.event;
			}
			case "block": {
				const tid = need(id, "task");
				const reason = need(p.note, "note");
				const abort: string[] = [];
				const event = await this.mutate((d) => {
					const t = d.tasks[tid];
					if (t) {
						for (const a of activeAttempts(d, t)) {
							if (t.isolate && d.locks.some((l) => l.attempt === a.id && l.mode === "write")) {
								throw new LedgerError(tid + ": integration already started, wait for completion", "busy");
							}
							abort.push(a.id);
						}
					}
					return ops.block(d, tid, reason);
				});
				this.abortWorkers(abort);
				this.stopChecks([tid]);
				void this.pump();
				return event;
			}
			case "unblock": {
				const r = await this.mutate((d) => ops.resume(d, need(id, "task"), p.note));
				const candidate = this.snapshot!.tasks[id!].candidate;
				if (candidate) this.handled.delete(candidate);
				void this.pump();
				return r;
			}
			case "evidence": {
				// Root assessment: bound only after establishing the candidate still matches the workspace.
				const tid = need(id, "task");
				const t = this.snapshot!.tasks[tid];
				if (!t?.candidate) throw new LedgerError(`${tid}: no candidate`);
				const drift = await this.detectDrift(tid);
				if (drift) return `${drift}; record evidence after recheck`;
				const rev = this.snapshot!.tasks[tid].candidate!;
				const ev = await this.mutate((d) =>
					ops.evidence(d, { task: tid, criterion: need(p.criterion, "criterion"), result: need(p.result, "result"), method: need(p.note, "note (method)"), by: "root", kind: "assessment", source: { root: true }, revision: rev }),
				);
				await this.evaluate(tid);
				return `${ev.id} ${ev.criterion}=${ev.result} @${ev.revision} by root`;
			}
			case "dismiss": {
				const r = await this.mutate((d) => ops.resolveEvidence(d, need(p.evidence, "evidence"), need(p.note, "note (reason)")));
				const e = this.snapshot!.evidence[p.evidence!];
				await this.evaluate(e.task);
				return r;
			}
			case "publish": {
				const tid = need(id, "task");
				const rev = this.snapshot!.tasks[tid]?.candidate;
				if (!rev) throw new LedgerError(tid + ": no candidate");
				const drift = await this.detectDrift(tid);
				if (drift) return drift;
				const event = await this.mutate((d) => {
					if (d.tasks[tid].candidate !== rev) throw new LedgerError("candidate changed before publication");
					return ops.publish(d, tid, p.paths?.map(this.normalize));
				});
				void this.pump();
				return event;
			}
			case "rollback": {
				const tid = need(id, "task");
				const rev = need(p.revision, "revision");
				const t = this.snapshot!.tasks[tid];
				const cur = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit });
				if (await this.inputDigest(t) !== this.snapshot!.revisions[rev]?.inputs) throw new LedgerError("rollback: read inputs differ");
				const r = await this.mutate((d) => ops.rollback(d, tid, rev, cur.digest));
				await this.evaluate(tid);
				return r;
			}
			case "priority":
				return this.mutate((d) => {
					d.tasks[need(id, "task")].priority = need(p.priority, "priority");
					return `${id} priority ${p.priority}`;
				});
			case "accept":
				return this.finalizeTasks([need(id, "task")]);
		}
		throw new LedgerError(`unknown action ${p.action}`);
	}

	private async reopenForInputs(t: Task, revision: string): Promise<string> {
		const reason = `read inputs changed since ${revision}`;
		const r = await this.mutate((d) => {
			const current = d.tasks[t.id];
			if ((current.accepted?.revision ?? current.candidate) !== revision) throw new LedgerError("revision changed during input check");
			const count = current.inputRestarts ?? 0;
			const previousRetries = current.retries;
			const result = ops.reopen(d, t.id, reason);
			current.retries = previousRetries;
			current.probes = [];
			current.designSpec = undefined;
			current.inputRestarts = count + 1;
			if (count >= MAX_INPUT_RESTARTS) {
				result.event = ops.block(d, t.id, `${reason}; input restart limit reached, stabilize inputs before retrying`);
			}
			return result;
		}, "input drift");
		if (r.restart.length) await this.restart(r.restart, reason);
		this.emit(r.event, { task: t.id, attention: true });
		void this.pump();
		return r.event;
	}

	/** Root adjudication of specific tasks (accepts acceptable candidates regardless of auto policy). */
	private async finalizeTasks(ids: string[]): Promise<string> {
		const out: string[] = [];
		for (const id of ids) {
			const t = this.snapshot!.tasks[id];
			if (!t) {
				out.push(`${id}: unknown`);
				continue;
			}
			if (t.phase === "done") {
				out.push(`${id} DONE @${t.accepted?.revision}`);
				continue;
			}
			const gaps = acceptanceGaps(this.snapshot!, t);
			if (gaps.length) {
				out.push(`${id} ${taskState(this.snapshot!, t)}: ${gaps.join("; ")}`);
				continue;
			}
			out.push(await this.tryAccept(id, true));
		}
		void this.pump();
		return out.join("\n");
	}

	/**
	 * Accepted tasks whose scoped outputs no longer match the accepted revision
	 * (root or a later task edited them) lose that acceptance: the current files
	 * become a new candidate, attributed to whoever changed them, and go through
	 * checks and verification again. Returns one line per amended task.
	 */
	async reverifyAccepted(): Promise<string[]> {
		const out: string[] = [];
		for (const id of Object.keys(this.snapshot!.tasks)) {
			const t = this.snapshot!.tasks[id];
			if (t.phase !== "done" || !t.accepted) continue;
			const acc = this.snapshot!.revisions[t.accepted.revision];
			const acceptedAt = Date.parse(t.accepted.at);
			let cur: Manifest;
			try {
				cur = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit });
			} catch (err) {
				throw new LedgerError(`${t.id}: cannot confirm accepted outputs: ${(err as Error).message}`);
			}
			if (await this.inputDigest(t) !== acc.inputs) {
				out.push(await this.reopenForInputs(t, acc.id));
				continue;
			}
			if (cur.digest === acc.outputs) continue;
			const d = this.snapshot!;
			const scope = t.write.length ? t.write : [""];
			const writer = d.locks.find((l) => l.mode === "write" && scope.some((w) => overlaps(w, l.key)));
			if (writer) {
				throw new LedgerError(`${t.id}: accepted outputs changing under ${writer.attempt}; finalize again when it settles`);
			}
			// Attribution: later revisions of other tasks that changed files in this scope, else root.
			const by = Object.values(d.revisions)
				.filter((r) => r.task !== t.id && Date.parse(r.createdAt) >= acceptedAt && r.changed.some((p) => !t.write.length || inScope(p, t.write)))
				.flatMap((r) => r.authors);
			const author = by.length ? [...new Set(by)].join("+") : "root";
			const r = await this.mutate(
				(L) => ops.amendAccepted(L, t.id, { outputs: cur.digest, outputCount: cur.entries.length, outputPaths: this.outputPaths(cur), changed: [], author, reason: `outputs changed after acceptance of ${acc.id} (by ${author})` }),
				"amend",
			);
			this.handled.add(r.revision.id);
			const msg = `${t.id}: outputs changed after acceptance of ${acc.id} (by ${author}); acceptance withdrawn, re-verifying as ${r.revision.id}`;
			this.emit(msg, { task: t.id });
			out.push(msg);
			if (r.restart.length) await this.restart(r.restart, `${t.id} changed after acceptance`);
			this.track(this.afterSubmit(t.id));
		}
		return out;
	}

	/** Adjudicate: accept acceptable tasks, run final integration checks, decide the project outcome. */
	async finalize(o: { tasks?: string[]; outcome?: "COMPLETED" | "FAILED" | "CANCELLED"; reason?: string; detail?: Detail } = {}): Promise<string> {
		await this.init();
		const lines: string[] = [];
		const project = this.snapshot!.project;
		if (project.state === "FAILED" || project.state === "CANCELLED") {
			return "project " + project.state + ": " + project.reason + " (submit a plan to reopen)";
		}
		if (!o.outcome || o.outcome === "COMPLETED") {
			// Acceptance must describe the code being shipped: re-verify anything edited after acceptance.
			if (this.snapshot!.project.state === "COMPLETED" || this.snapshot!.project.final) {
				await this.mutate((d) => {
					ops.invalidateFinal(d);
					return "rechecking project";
				}, "recheck");
			}
			if (this.busyForFinalization()) return "not complete: work still queued or running; wait or cancel before finalizing";
			let amended: string[];
			try {
				amended = await this.reverifyAccepted();
			} catch (err) {
				return `not complete: ${(err as Error).message}`;
			}
			if (amended.length) {
				lines.push(...amended);
				await this.wait("all");
			}
		}
		const d0 = this.snapshot!;
		const targets = o.tasks ?? Object.values(d0.tasks).filter((t) => t.phase === "open" && t.candidate).map((t) => t.id);
		if (targets.length && (!o.outcome || o.outcome === "COMPLETED")) lines.push(await this.finalizeTasks(targets));
		if (o.outcome && o.outcome !== "COMPLETED") {
			const dd = this.snapshot!;
			const open = Object.values(dd.tasks).filter((t) => t.phase !== "done" && t.phase !== "cancelled");
			if (open.length) lines.push(`incomplete:\n${open.map((t) => `  ${t.id} ${taskState(dd, t)}${t.required ? "" : " (optional)"}: ${t.blocker ?? t.note ?? (explainBlocked(dd, t).join("; ") || "not finished")}`).join("\n")}`);
			lines.push(await this.mutate((d) => ops.finish(d, o.outcome!, o.reason), "finish"));
			this.auto = false;
			clearTimeout(this.pumpTimer);
			this.abortWorkers([...this.controllers.keys()]);
			this.stopChecks();
			await Promise.allSettled([...this.running.values()]);
			const ec = this.recordOutcome(this.snapshot!, o.outcome);
			if (ec && o.detail !== "minimal") lines.push(ec);
			return lines.join("\n");
		}
		const d = this.snapshot!;
		const pending = Object.values(d.tasks).filter((t) => t.required && t.phase !== "done");
		if (pending.length) {
			lines.push(`not complete:\n${pending.map((t) => o.detail === "minimal" ? taskReport(d, t) : `  ${formatTask(d, t)}${explainBlocked(d, t).length ? ` [${explainBlocked(d, t).join("; ")}]` : ""}`).join("\n")}`);
			return lines.join("\n");
		}
		if (this.busyForFinalization()) return [...lines, "not complete: work still queued or running"].join("\n");
		this.finalizing = true;
		try {
			return await this.finishStable(d, lines, o.detail === "minimal");
		} catch (err) {
			return [...lines, `not complete: ${(err as Error).message}`].join("\n");
		} finally {
			this.finalizing = false;
			if (this.auto || Object.values(this.snapshot!.attempts).some((a) => a.status === "QUEUED")) void this.pump();
		}
	}

	private busyForFinalization(): boolean {
		const d = this.snapshot!;
		return this.finalizing || !!this.running.size || !!this.checkRuns.size || Object.values(d.tasks).some((t) => t.checking) ||
			Object.values(d.attempts).some((a) => a.status === "RUNNING" || a.status === "QUEUED");
	}

	private async finishStable(d: LedgerData, lines: string[], minimal: boolean): Promise<string> {
		// Bind the final checks and all task acceptances to the same stable workspace.
		const ws = await capture(this.root, undefined, { git: this.isGit });
		const xs: { c: (typeof d.project.checks)[number]; x: Awaited<ReturnType<Runtime["exec"]>> }[] = [];
		// Include explicit ignored scopes and early publications used by accepted consumers.
		const bound = new Set<string>();
		const bind = (rid: string) => {
			if (bound.has(rid)) return;
			bound.add(rid);
			const rev = d.revisions[rid];
			const t = d.tasks[rev.task];
			for (const dep of [...t.hard, ...after(t)]) {
				const revision = depRevision(d, dep);
				if (!revision || !pinValid(d, dep, rev.dependencies[dep])) throw new LedgerError(dep + " changed; rerun finalize");
				bind(revision);
			}
		};
		for (const t of Object.values(d.tasks)) if (t.accepted) bind(t.accepted.revision);
		const assertStable = async () => {
			for (const rid of bound) {
				const rev = d.revisions[rid];
				const t = d.tasks[rev.task];
				const cur = await capture(this.root, t.write.length ? t.write : undefined, { git: this.isGit });
				if (cur.digest !== rev.outputs || await this.inputDigest(t) !== rev.inputs) throw new LedgerError(t.id + " changed; rerun finalize");
			}
			const ws2 = await capture(this.root, undefined, { git: this.isGit });
			if (ws.digest !== ws2.digest) throw new LedgerError("workspace changed during final checks; rerun finalize");
			if (this.stopping || this.snapshot!.seq !== d.seq) throw new LedgerError("ledger changed during final checks; rerun finalize");
		};
		await assertStable();
		for (const c of d.project.checks) {
			xs.push({ c, x: await this.exec(c.check ?? c.text, this.cwd, "final-" + c.id) });
			await assertStable();
		}
		this.ledger.assertOwner();
		const result = await this.mutate((L) => {
			if (this.stopping || L.seq !== d.seq) throw new LedgerError("ledger changed during final checks; rerun finalize");
			const ids = xs.map(({ x }) => ops.execution(L, { command: x.command, cwd: x.cwd, exitCode: x.exitCode, timedOut: x.timedOut, ms: x.ms, ptr: x.ptr, tail: x.tail }).id);
			L.project.final = { workspace: ws.digest, executions: ids, at: new Date().toISOString() };
			const gaps = projectGaps(L);
			return gaps.length ? (minimal ? "project incomplete" : `project incomplete: ${gaps.join("; ")}`) : ops.finish(L, "COMPLETED");
		}, "final");
		for (const [i, { c, x }] of xs.entries()) {
			const ref = this.snapshot!.project.final?.executions[i];
			const verdict = x.exitCode === 0 && !x.timedOut ? "PASS" :
				`FAIL (${x.timedOut ? "timeout" : "exit " + x.exitCode}) ${ref}\n${x.tail.slice(minimal ? -320 : -800)}`;
			lines.push(`final ${c.id} ${verdict}` + (minimal ? "" : ` \`${x.command}\``));
		}
		lines.push(result);
		if (this.snapshot!.project.state === "COMPLETED") {
			this.auto = false;
			const ec = this.recordOutcome(this.snapshot!, "COMPLETED");
			if (ec && !minimal) lines.push(ec);
		}
		return lines.join("\n");
	}

	// ------------------------------------------------------------------ status

	/** Spend, forward estimate of remaining work, and budget headroom (only when there is a project). */
	econLine(d: LedgerData): string {
		if (!Object.keys(d.tasks).length) return "";
		const rem = remaining(this.econ, d, (x) => this.profileFor(x), this.profiles.root(this.rootModel));
		const u = this.spent(d);
		const b = this.config.budget;
		const lim = [b.cost ? `$${b.cost} ${b.mode ?? "cash"}` : "", b.tokens ? `${b.tokens}tok` : "", b.seconds ? `${b.seconds}s` : ""].filter(Boolean).join("/");
		const r = this.reserved(d);
		const reserved = r.tokens ? ` | reserved est. $${r.cost.toFixed(4)} / ${r.tokens}tok` : "";
		const left = rem.required.C + rem.optional.C > 0 || rem.required.T > 0 ? ` | remaining est. required $${rem.required.C.toFixed(3)} ~${Math.round(rem.required.T)}s${rem.optional.C ? `, optional $${rem.optional.C.toFixed(3)}` : ""}` : "";
		return `econ: spent ${formatCost(u)} (root ${formatCost(this.rootUsage)}) in ${Math.round(this.elapsed(d))}s${reserved}${left}${lim ? ` | budget ${lim}` : ""} | lambda $${this.config.lambda}/min ${this.config.mode}`;
	}

	/** Account a root turn (from the host session) toward coordination cost and the root profile. */
	async observeRoot(model: string | undefined, u: Usage, turnMs: number, effort = "unknown", status = "SUCCEEDED"): Promise<void> {
		if (model) this.rootModel = model;
		const priced = priceUsage(u, model, this.config);
		this.trial.root(this.rootModel, effort, priced, turnMs, status);
		// Equivalent budgets cover direct work and consultation-only sessions too.
		const d = this.snapshot;
		if (d && (this.config.budget.mode === "api-equivalent" || (d.project.state === "OPEN" && Object.keys(d.tasks).length))) {
			// Charge immediately so an overlapping scheduling pass sees the spend.
			this.rootUsage = addUsage(this.rootUsage, priced);
			await this.mutate((L) => {
				L.project.rootUsage = addUsage(L.project.rootUsage ?? emptyUsage(), priced);
				return "root turn accounted";
			}, "usage");
		}
		if (d) this.trial.save(this.snapshot!);
		this.profiles.observeRoot(this.rootModel, turnMs / 1000, equivalent(priced), u.input + u.cacheRead);
	}

	/** Estimated vs actual for the routing decision, appended to the routing log at project end. */
	private recordOutcome(d: LedgerData, outcome: string): string {
		const r = d.project.route;
		const u = this.spent(d);
		const actual = { C: u.cost + (u.subscription ?? 0), T: this.elapsed(d) };
		const Jact = actual.C + (this.config.lambda / 60) * actual.T;
		this.profiles.record({ kind: "outcome", outcome, strategy: r?.strategy, by: r?.by, estimate: r?.est, direct: r?.direct, actual: { ...actual, J: Jact, unpriced: !!u.unpriced }, tasks: Object.keys(d.tasks).length });
		this.profiles.flush();
		return r?.est ? `economics: estimated J $${r.est.J.toFixed(4)} (${Math.round(r.est.T)}s), actual J $${Jact.toFixed(4)} (${Math.round(actual.T)}s${u.unpriced ? ", cost partly unknown" : ""})` : "";
	}

	usage(d: LedgerData): Usage {
		return Object.values(d.attempts).reduce((u, a) => addUsage(u, a.usage), emptyUsage());
	}

	status(o: { verbose?: boolean; since?: number } = {}): string {
		const d = this.snapshot!;
		const running = Object.values(d.attempts).filter((a) => a.status === "RUNNING");
		const queued = Object.values(d.attempts).filter((a) => a.status === "QUEUED");
		const head = `project ${d.project.state} plan v${d.project.planVersion} | ${summary(d)} | running ${running.length} queued ${queued.length}${this.auto ? " auto" : ""} | workers ${formatUsage(this.usage(d))}`;
		const lines = [d.objective ? `objective: ${d.objective}` : "", head, this.econLine(d)].filter(Boolean);
		for (const t of Object.values(d.tasks)) {
			let l = formatTask(d, t, o.verbose);
			const s = taskState(d, t);
			if (!inFocus(d, t.id) && activeAttempts(d, t).some((a) => a.status === "QUEUED")) l += " [paused outside focus]";
			if (!o.verbose && (s === "SUBMITTED" || s === "VERIFYING")) {
				const g = acceptanceGaps(d, t);
				if (g.length) l += ` [gaps: ${g.slice(0, 3).join("; ")}]`;
			}
			if (!o.verbose && s === "WAITING") l += ` [${explainBlocked(d, t).join("; ")}]`;
			const act = activeAttempts(d, t).find((a) => a.status === "RUNNING");
			if (act && this.progress.get(act.id)) l += ` <${this.progress.get(act.id)}>`;
			lines.push(l);
		}
		const consults = Object.values(d.attempts).filter((a) => !a.task && (a.status === "RUNNING" || a.status === "QUEUED"));
		for (const a of consults) lines.push(`${a.id} consult ${a.worker} ${a.status}`);
		const g = projectGaps(d);
		if (d.project.state === "OPEN" && Object.keys(d.tasks).length) lines.push(g.length ? `to complete: ${g.slice(0, 6).join("; ")}` : "all required tasks DONE: call finalize");
		return lines.join("\n");
	}

	/** Inspect a task, attempt, revision, evidence or execution; compare two revisions. */
	async inspect(id: string, compare?: string, detail: Detail = "minimal"): Promise<string> {
		const d = this.snapshot!;
		if (compare) {
			const a = d.revisions[id];
			const b = d.revisions[compare];
			if (!a || !b) throw new LedgerError("compare needs two revision ids");
			return [
				`${a.id} ${a.status} by ${a.authors.join("+")} (${a.attempt ?? "root"}) out:${short(a.outputs)} deps:${JSON.stringify(a.dependencies)} spec v${a.specVersion}`,
				`${b.id} ${b.status} by ${b.authors.join("+")} (${b.attempt ?? "root"}) out:${short(b.outputs)} deps:${JSON.stringify(b.dependencies)} spec v${b.specVersion}`,
				a.outputs === b.outputs ? "outputs identical" : `outputs differ; changed in ${b.id}: ${b.changed.join(",") || "?"}`,
			].join("\n");
		}
		if (d.tasks[id]) {
			const t = d.tasks[id];
			if (detail !== "full") return taskReport(d, t, detail === "diagnostic");
			return `${formatTask(d, t, true)}\n  history: ${t.history.slice(-6).map((h) => h.event).join(" | ")}`;
		}
		if (d.attempts[id]) {
			const a = d.attempts[id];
			if (detail !== "full") return attemptReport(a, detail === "diagnostic");
			return JSON.stringify({ ptr: a.ptr, completion: a.completion, ...a }, null, 1);
		}
		if (detail !== "full") {
			const r = d.revisions[id];
			const e = d.evidence[id];
			const x = d.executions[id];
			const record = r ? { id, status: r.status, authors: r.authors, changed: r.changed, outOfScope: r.outOfScope,
				evidence: Object.values(d.evidence).filter((v) => v.revision === id).map((v) => [v.id, v.criterion, v.result, v.status]) }
				: e ? { ...e, ptr: undefined } : x ? { ...x, ptr: undefined } : undefined;
			if (record) return bounded(JSON.stringify(record), detail === "diagnostic" ? 6000 : 1000, `status id=${id} detail=full`);
		}
		if (d.revisions[id]) {
			const r = d.revisions[id];
			const ev = Object.values(d.evidence).filter((e) => e.revision === id);
			return `${JSON.stringify(r, null, 1)}\nevidence:\n${ev.map((e) => `  ${e.id} ${e.criterion}v${e.criterionVersion} ${e.result} ${e.kind} by ${e.by} ${e.status}${e.resolution ? ` (${e.resolution})` : ""} — ${e.method}`).join("\n")}`;
		}
		if (d.evidence[id]) return JSON.stringify(d.evidence[id], null, 1);
		if (d.executions[id]) return JSON.stringify(d.executions[id], null, 1);
		throw new LedgerError(`nothing named ${id}`);
	}

	/** Sync guard for root edits: path inside an active writer's lock? */
	guard(path: string): string | undefined {
		const d = this.snapshot;
		if (!d) return undefined;
		if (this.finalizing || this.draining.size) return "Wait for final checks or cancelled workers to finish";
		let key: string;
		try {
			key = this.normalize(path);
		} catch {
			return undefined;
		}
		const checking = checkingTask(d, key);
		if (checking) return path + " is locked by checks on " + checking.id;
		const l = d.locks.find((x) => (x.mode === "write" || x.mode === "guard" || this.config.strictReads) && overlaps(x.key, key));
		if (!l) {
			for (const t of Object.values(d.tasks)) {
				if (!t.candidate || t.takeover === t.candidate || d.project.state !== "OPEN") continue;
				const r = d.revisions[t.candidate];
				if (r.status === "submitted" && r.attempt && t.write.some((w) => overlaps(w, key)))
					return `${path} belongs to ${t.candidate}. Resolve retry with guidance, or takeover with a reason before editing.`;
			}
			return undefined;
		}
		const a = d.attempts[l.attempt];
		return `${path} is locked by ${a?.worker ?? l.attempt} (${a?.task ?? "?"} ${l.mode}); wait or cancel it`;
	}

	/** Stop: no new launches; running attempts are left RUNNING so the next process expires and redoes them. */
	async shutdown(): Promise<void> {
		this.stopping = true;
		for (const job of this.pending.values()) job.controller.abort();
		for (const w of this.waiters.splice(0)) w.resolve();
		clearTimeout(this.pumpTimer);
		clearTimeout(this.notifyTimer);
		this.stopChecks();
		for (const c of this.controllers.values()) c.abort();
		await this.ready?.catch(() => undefined);
		while (this.pumping || this.running.size || this.finalizing || this.checks.size || this.checkRuns.size) {
			if (this.running.size) await Promise.allSettled([...this.running.values()]);
			else await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await Promise.allSettled([...this.pending.values()].map((job) => job.result));
		if (this.snapshot) this.trial.save(this.snapshot, true);
		await this.ledger.releaseOwner();
	}

	private stopping = false;
}

export interface ResolveParams {
	action: "takeover" | "retry" | "verify" | "recheck" | "reopen" | "block" | "unblock" | "evidence" | "dismiss" | "publish" | "rollback" | "priority" | "accept";
	task?: string;
	note?: string;
	role?: string;
	fresh?: boolean;
	criterion?: string;
	result?: Evidence["result"];
	evidence?: string;
	revision?: string;
	paths?: string[];
	priority?: number;
}

type Evidence = import("./ledger.ts").Evidence;

// ---------------------------------------------------------------------- planning helpers

/** Longest remaining path (ms) from each task through its hard/soft consumers. */
export function criticalPaths(d: LedgerData, est: Map<string, number>): Map<string, number> {
	const idx = reverseIndex(d);
	for (const t of Object.values(d.tasks)) for (const s of t.soft) idx.set(s, [...(idx.get(s) ?? []), t.id]);
	const memo = new Map<string, number>();
	const visiting = new Set<string>();
	const L = (id: string): number => {
		const m = memo.get(id);
		if (m !== undefined) return m;
		if (visiting.has(id)) return 0;
		visiting.add(id);
		const t = d.tasks[id];
		const own = t && t.phase !== "done" && t.phase !== "cancelled" ? (est.get(id) ?? EST_DEFAULT_MS) : 0;
		const v = own + Math.max(0, ...(idx.get(id) ?? []).map(L));
		visiting.delete(id);
		memo.set(id, v);
		return v;
	};
	for (const id of Object.keys(d.tasks)) L(id);
	return memo;
}

export function criticalOrder(d: LedgerData, est: Map<string, number>): string[] {
	const cp = criticalPaths(d, est);
	return Object.values(d.tasks)
		.filter((t) => t.phase === "open")
		.sort((a, b) => (cp.get(b.id) ?? 0) - (cp.get(a.id) ?? 0))
		.map((t) => t.id);
}

/** Non-fatal plan issues worth surfacing once. */
export function planWarnings(d: LedgerData): string[] {
	const w: string[] = [];
	const open = Object.values(d.tasks).filter((t) => t.phase === "open");
	for (let i = 0; i < open.length; i++) {
		for (let j = i + 1; j < open.length; j++) {
			const a = open[i];
			const b = open[j];
			const ordered = closure(d, [a.id]).has(b.id) || closure(d, [b.id]).has(a.id);
			if (ordered || (a.isolate && b.isolate)) continue;
			const aw = a.write.length ? a.write : [""];
			const bw = b.write.length ? b.write : [""];
			if (aw.some((x) => bw.some((y) => overlaps(x, y)))) w.push(`${a.id} and ${b.id} write overlapping scopes; they will run one at a time`);
		}
	}
	for (const t of open) {
		if (!t.criteria.some((c) => c.check)) w.push(`${t.id} has no check commands; acceptance relies on model assessment${t.risk === "routine" && !t.criteria.some((c) => c.independent) ? " (implementor self-report)" : " (verifier dispatch)"}`);
		if (!t.write.length) w.push(`${t.id} has no write scope: it locks the whole workspace`);
	}
	return w.slice(0, 12);
}
