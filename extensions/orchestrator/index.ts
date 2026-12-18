/**
 * pi-orchestrator: plan-driven role orchestration for pi.
 *
 * The root pi session is Root. It submits a structured plan; the runtime then
 * dispatches, tracks, checks, verifies, reworks and accepts automatically and
 * wakes Root only for decisions. Model-facing tools:
 *
 *   plan      submit/amend a plan (and by default execute it and wait)
 *   execute   start or continue automatic execution; wait any|all|none
 *   status    compact project state, or inspect a task/attempt/revision/evidence
 *   resolve   root decisions on exceptions (retry, reopen, evidence, dismiss, ...)
 *   finalize  adjudicate submitted work, run final checks, close the project
 *   cancel    stop tasks or the whole project
 *   delegate  consults (no ledger effect), or one bounded assignment to one worker
 *   route     economic routing advice before planning (direct/single/consult/orchestrate)
 *
 * Workers run without extensions, so they cannot delegate or touch the ledger.
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { attemptReport, bounded, projectReport, type Detail } from "./report.ts";
import type { LedgerData } from "./ledger.ts";
import { consultationSchema, evidencePrompt, extractEvidence, solPrompt, validatePacket } from "./consultation.ts";
import { routeAdvice, SIZES } from "./economics.ts";
import { LedgerError, RESULTS, RISKS, type Usage } from "./ledger.ts";
import { STATE_EXCLUDE } from "./manifest.ts";
import { isSol, loadConfig, loadRoles, PRESET_ROOT, roleCapabilities } from "./roles.ts";
import { type ResolveParams, Runtime, type RuntimeEvent } from "./runtime.ts";

const MAX_BATCH = 8;
type Mode = "all" | "any" | "none";

const CriterionSchema = Type.Union([
	Type.String(),
	Type.Object({
		id: Type.Optional(Type.String({ description: "Stable id (default c1, c2, ...)" })),
		text: Type.String(),
		check: Type.Optional(Type.String({ description: "Shell command the runtime runs itself; exit 0 = PASS" })),
		independent: Type.Optional(Type.Boolean({ description: "Require evidence from a non-author" })),
		kind: Type.Optional(
			Type.Union([Type.Literal("behavior"), Type.Literal("coverage")], {
				description: "behavior (default): what the code does. coverage: regression tests exist; self-assessed or checked, never costs an independent re-verification below high risk. Split 'implemented and tested' into one of each.",
			}),
		),
	}),
]);

const TaskSchema = Type.Object({
	id: Type.String(),
	goal: Type.String(),
	brief: Type.Optional(Type.String({ description: "Contract, inputs, constraints for the worker" })),
	criteria: Type.Array(CriterionSchema, { description: "Observable acceptance; prefer criteria with a check command" }),
	write: Type.Optional(Type.Array(Type.String(), { description: "Paths the task may modify (locks; one writer each)" })),
	read: Type.Optional(Type.Array(Type.String(), { description: "Relevant inputs (part of revision identity)" })),
	hard: Type.Optional(Type.Array(Type.String(), { description: "Task ids (or task:path artifacts) that must be accepted first" })),
	soft: Type.Optional(Type.Array(Type.String(), { description: "Advisory ordering; never blocks" })),
	after: Type.Optional(
		Type.Array(Type.String(), {
			description: "Staged deps: start now against the producers' contracts (e.g. integration against interfaces in a spec); checks, verification and acceptance wait until they are accepted",
		}),
	),
	risk: Type.Optional(StringEnum(RISKS)),
	required: Type.Optional(Type.Boolean()),
	priority: Type.Optional(Type.Number()),
	role: Type.Optional(Type.String({ description: "Implementing role (default small)" })),
	verifier: Type.Optional(Type.String({ description: "Verifying role (default small-scout)" })),
	contract: Type.Optional(Type.String({ description: "Contract version label; changing it invalidates evidence" })),
	publish: Type.Optional(Type.Array(Type.String(), { description: "Artifacts to publish early for task:path consumers" })),
	isolate: Type.Optional(Type.Boolean({ description: "Run in a private git worktree; changes merge back only if in scope and conflict-free (lets overlapping scopes run in parallel)" })),
	size: Type.Optional(StringEnum(SIZES, { description: "Estimated effort xs|s|m|l|xl (turns you would need yourself ~1/2/4/8/16); drives routing and cost estimates" })),
});

const WaitSchema = StringEnum(["all", "any", "none"] as const, {
	description: "all: return when everything settles or root is needed (default); any: at the first completion/attention; none: return now and get notified",
});

const detail = Type.Optional(Type.Union([Type.Literal("minimal"), Type.Literal("diagnostic"), Type.Literal("full")]));
const PlanParams = Type.Object({
	detail,
	objective: Type.Optional(Type.String()),
	tasks: Type.Optional(Type.Array(TaskSchema, { description: "New tasks, or amendments of existing ids" })),
	remove: Type.Optional(Type.Array(Type.String(), { description: "Task ids to cancel" })),
	retire: Type.Optional(Type.Array(Type.Object({ task: Type.String(), reason: Type.String() }), { description: "Release cancelled requirements with a reason. Can accompany remove." })),
	checks: Type.Optional(Type.Array(CriterionSchema, { description: "Final integration commands run at finalize" })),
	run: Type.Optional(StringEnum(["all", "any", "none", "no"] as const, { description: "Execute after planning and wait (default all); no = preview only" })),
	version: Type.Optional(Type.Number({ description: "Plan schema version (1)" })),
	route: Type.Optional(
		Type.Object(
			{ strategy: StringEnum(["orchestrate", "direct"] as const), reason: Type.Optional(Type.String()) },
			{ description: "Override the economic route gate (recorded). orchestrate needs a reason the estimate misses" },
		),
	),
});

const RouteParams = Type.Object({
	parts: Type.Number({ description: "Independently testable parts" }),
	size: StringEnum(SIZES, { description: "Effort per part" }),
	coupling: StringEnum(["low", "high"] as const),
	risk: Type.Optional(StringEnum(RISKS)),
	checks: Type.Boolean({ description: "Commands can decide acceptance" }),
	hard: Type.Optional(Type.Boolean({ description: "Needs reasoning beyond your own" })),
	observation: Type.Optional(StringEnum(["low", "high"] as const, { description: "high: large logs/exploration that would bloat your context" })),
});

const ExecuteParams = Type.Object({
	detail,
	tasks: Type.Optional(Type.Array(Type.String(), { description: "Limit to these tasks and their prerequisites" })),
	wait: Type.Optional(WaitSchema),
	timeout: Type.Optional(Type.Number({ description: "Max seconds to wait before returning progress" })),
});

const StatusParams = Type.Object({
	detail,
	id: Type.Optional(Type.String({ description: "Inspect a task, attempt (d3), revision (T1@r2), evidence (T1.e4) or execution (x2)" })),
	compare: Type.Optional(Type.String({ description: "Second revision id to compare with id" })),
	verbose: Type.Optional(Type.Boolean()),
	events: Type.Optional(Type.Boolean({ description: "Include runtime events since the last status" })),
});

const ResolveSchema = Type.Object({
	detail,
	action: StringEnum(["retry", "takeover", "verify", "recheck", "reopen", "block", "unblock", "evidence", "dismiss", "publish", "rollback", "priority", "accept"] as const),
	task: Type.Optional(Type.String()),
	note: Type.Optional(Type.String({ description: "Guidance (retry), reason (reopen/block/dismiss) or method (evidence)" })),
	role: Type.Optional(Type.String({ description: "Retry with another role. For Sol submit a delegate consultation first and pass its decision as note." })),
	fresh: Type.Optional(Type.Boolean({ description: "retry with a fresh worker instead of reusing context" })),
	criterion: Type.Optional(Type.String()),
	result: Type.Optional(StringEnum(RESULTS)),
	evidence: Type.Optional(Type.String({ description: "Evidence id (dismiss)" })),
	revision: Type.Optional(Type.String({ description: "Revision id (rollback)" })),
	paths: Type.Optional(Type.Array(Type.String())),
	priority: Type.Optional(Type.Number()),
	wait: Type.Optional(WaitSchema),
});

const FinalizeParams = Type.Object({
	detail,
	tasks: Type.Optional(Type.Array(Type.String(), { description: "Adjudicate only these (default: every submitted task)" })),
	outcome: Type.Optional(StringEnum(["COMPLETED", "FAILED", "CANCELLED"] as const, { description: "Default COMPLETED (refused while required work is unresolved)" })),
	reason: Type.Optional(Type.String()),
});

const CancelParams = Type.Object({
	tasks: Type.Optional(Type.Array(Type.String())),
	all: Type.Optional(Type.Boolean({ description: "Cancel every open task and the project" })),
	reason: Type.String(),
});

const delegateParams = () => Type.Object({
	wait: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("first")], { description: "first returns one consultation and IDs to collect or cancel via consultations. Default all." })),
	size: Type.Optional(Type.Union(SIZES.map((size) => Type.Literal(size)), { description: "Estimated work size. Small questions may be routed back to you." })),
	coupling: Type.Optional(Type.Union([Type.Literal("low"), Type.Literal("high")])),
	hard: Type.Optional(Type.Boolean({ description: "Coupled hard question. Include a strong reasoner." })),
	distinct: Type.Optional(Type.String({ description: "Explain the distinct scopes that justify parallel investigations of the same input." })),
	independentReview: Type.Optional(Type.Boolean({ description: "The user explicitly requested independent reviews. Preserve them all." })),
	dispatches: Type.Array(
		Type.Object({
			candidateCheck: Type.Optional(Type.String({ description: "Consult only. Authorized shell check reading candidate text on stdin. Exit 0 passes. A failure returns to Root without automatic correction." })),
			role: Type.String({ description: roleCapabilities(loadRoles(process.cwd(), loadConfig(process.cwd()))) }),
			requiredTools: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
				description: 'Tools the worker must have. Include "bash" to run commands, tests or computations. Otherwise run them yourself and send observations to a consultant. This never grants tools.',
			})),
			task: Type.Optional(Type.String({ description: "Required for assignments and ordinary questions. Omit for Sol." })),
			consultation: Type.Optional(consultationSchema),
			prepareEvidence: Type.Optional(Type.Boolean({ description: "Use small-scout to extract verified excerpts for the question in task." })),
			worker: Type.Optional(Type.String({ description: "Reuse an idle worker id (same role) to continue its context" })),
			cwd: Type.Optional(Type.String()),
			write: Type.Optional(Type.Array(Type.String(), { description: "Single-worker implementation: paths it may change (runs as one locked, checked task)" })),
			check: Type.Optional(Type.String({ description: "With write: acceptance command the runtime runs (exit 0 = PASS)" })),
		}),
		{ minItems: 1, maxItems: MAX_BATCH },
	),
});

const LedgerParams = Type.Object({
	action: StringEnum(["dump", "task", "journal"] as const),
	id: Type.Optional(Type.String()),
});

function text(t: string, details: Record<string, unknown> = {}) {
	return { content: [{ type: "text" as const, text: t }], details };
}

const NOISE = /^(d\d+ RUNNING|d\d+ waits|.* checking |.* checks done|recovered)/;

function report(events: RuntimeEvent[]): string {
	const kept = events.filter((e) => e.attention || !NOISE.test(e.text));
	const lines = kept.slice(-40).map((e) => `${e.attention ? "! " : "  "}${e.text}`);
	if (kept.length > 40) lines.unshift(`  …${kept.length - 40} earlier events (status events:true)`);
	return lines.join("\n");
}

export default function orchestrator(pi: ExtensionAPI) {
	let rt: Runtime | null = null;
	let statusCursor = 0;
	let delivered = 0;
	// Keep registration and the host's tool allowlist intact. Defer only
	// controls that were active at the start of an empty session.
	const controls = ["execute", "resolve", "status", "finalize", "cancel"];
	let deferred: string[] | undefined;
	pi.on("before_agent_start", () => {
		if (deferred || !rt?.snapshot || Object.keys(rt.snapshot.tasks).length) return;
		const active = pi.getActiveTools();
		if (!active.includes("plan") && !active.includes("delegate")) return;
		deferred = active.filter((n) => controls.includes(n) || n === "consultations");
		if (deferred.length) pi.setActiveTools(active.filter((n) => !deferred!.includes(n)));
	});
	const expose = (names: string[]) => {
		const add = deferred?.filter((n) => names.includes(n));
		if (!add?.length) return;
		pi.setActiveTools([...new Set([...pi.getActiveTools(), ...add])]);
		deferred = deferred!.filter((n) => !add.includes(n));
	};
	const params = delegateParams();
	const sessionRoles = (cwd: string, config: ReturnType<typeof loadConfig>) => {
		const roles = loadRoles(cwd, config);
		params.properties.dispatches.items.properties.role = Type.String({ description: roleCapabilities(roles) });
		return roles;
	};

	const bind = (ctx: ExtensionContext): Runtime => {
		const config = loadConfig(ctx.cwd);
		const stateDir = join(ctx.cwd, STATE_EXCLUDE, ctx.sessionManager.getSessionId());
		if (rt && rt.stateDir === stateDir) {
			rt.config = config;
			rt.roles = sessionRoles(ctx.cwd, config);
			return rt;
		}
		rt = new Runtime({
			usageFile: process.env.ORCHESTRATOR_USAGE_FILE,
			cwd: ctx.cwd,
			stateDir,
			config,
			roles: sessionRoles(ctx.cwd, config),
			defaultModel: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
			onAttention: (evs) => {
				if (rt?.stateDir !== stateDir || !rt.snapshot) return;
				const pending = evs.filter((e) => e.seq > delivered && e.attention);
				if (!pending.length) return;
				const body = projectReport(rt.snapshot, rt.snapshot, pending);
				delivered = rt.cursor;
				pi.sendMessage(
					{ customType: "orchestrator", content: `[orchestrator]\n${body}`, display: true },
					{ triggerTurn: true, deliverAs: "followUp" },
				);
			},
		});
		return rt;
	};
	const getRt = async (ctx: ExtensionContext): Promise<Runtime> => {
		const r = rt ?? bind(ctx);
		// Config changes (concurrency, limits, retries, budget) apply at the next scheduling event.
		const cfg = loadConfig(ctx.cwd);
		if (JSON.stringify(cfg) !== JSON.stringify(r.config)) {
			r.config = cfg;
			r.roles = sessionRoles(ctx.cwd, cfg);
			void r.pump();
		}
		if (ctx.model) r.defaultModel ??= `${ctx.model.provider}/${ctx.model.id}`;
		await r.init();
		return r;
	};

	const refreshStatus = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || !rt?.snapshot) return;
		const d = rt.snapshot;
		const n = Object.keys(d.tasks).length;
		ctx.ui.setStatus("orchestrator", n ? `orch ${rt.status().split("\n").find((l) => l.startsWith("project"))?.split(" | ")[1] ?? ""}` : undefined);
	};

	pi.on("session_start", async (_e, ctx) => {
		const r = bind(ctx);
		await r.init();
		refreshStatus(ctx);
	});

	pi.on("session_shutdown", async () => {
		const previous = rt;
		rt = null;
		statusCursor = 0;
		delivered = 0;
		deferred = undefined;
		await previous?.shutdown();
		previous?.profiles.flush();
	});

	// Root's own turns are part of the cost model (coordination and direct-execution profiles).
	let turnStart = Date.now();
	pi.on("turn_start", async () => {
		turnStart = Date.now();
	});
	pi.on("message_end", async (event) => {
		if (event.message.role === "toolResult") {
			const m = event.message;
			rt?.trial.toolResult(m.toolName, m.content.reduce((n, c) => n + (c.type === "text" ? c.text.length : 0), 0), !m.isError);
			return;
		}
		const m = event.message as { role?: string; usage?: any; provider?: string; model?: string; stopReason?: string };
		if (!rt || m?.role !== "assistant" ) return;
		const missing = !m.usage;
		const usage = m.usage ?? {};
		const u: Usage = {
			input: usage.input || 0,
			output: usage.output || 0,
			cacheRead: usage.cacheRead || 0,
			cacheWrite: usage.cacheWrite || 0,
			cost: usage.cost?.total || 0,
			turns: 1,
			missingUsage: missing ? 1 : undefined,
			reasoning: typeof usage.reasoning === "number" ? usage.reasoning : undefined,
			unpriced: !usage.cost?.total && (usage.input || usage.output || usage.cacheRead || usage.cacheWrite) ? 1 : undefined,
		};
		await rt.observeRoot(m.provider && m.model ? `${m.provider}/${m.model}` : undefined, u, Date.now() - turnStart,
			pi.getThinkingLevel(), m.stopReason === "aborted" ? "CANCELLED" : m.stopReason === "error" ? "FAILED" : "SUCCEEDED");
		turnStart = Date.now();
	});

	pi.on("tool_execution_end", (event) => {
		if (event.isError) rt?.trial.toolError();
		// Count the union of tool waits, including plan execution and overlapping calls.
		if (event.durationMs && ["plan", "execute", "resolve", "delegate", "consultations", "finalize"].includes(event.toolName))
			rt?.trial.waited(Date.now() - Math.round(event.durationMs));
	});

	// Root is subject to the same ownership rules: no edits inside a running worker's locked scope.
	pi.on("tool_call", async (event) => {
		if (!rt || (event.toolName !== "edit" && event.toolName !== "write")) return;
		const path = (event.input as { path?: string }).path;
		if (!path) return;
		const why = rt.guard(path);
		if (why) return { block: true, reason: why };
	});

	// Redirect accidental transcript reads. Explicit line windows are still available for debugging.
	pi.on("tool_result", (event, ctx) => {
		if (!rt?.snapshot || event.toolName !== "read" || event.isError || typeof event.input.path !== "string") return;
		let path: string;
		try {
			path = realpathSync(resolve(ctx.cwd, event.input.path.replace(/^@/, "")));
			if (!path.endsWith(".jsonl") || !["runs", "sessions"].some((dir) => path.startsWith(join(realpathSync(rt!.stateDir), dir) + "/"))) return;
		} catch { return; }
		rt.trial.transcriptRead();
		if (Number(event.input.limit) > 0 && Number(event.input.limit) <= 20)
			return text(bounded(event.content.map((c) => c.type === "text" ? c.text : "").join(""), 4000, "narrow the line window"));
		const a = Object.values(rt.snapshot.attempts).find((a) => {
			try { return a.ptr && realpathSync(a.ptr) === path; } catch { return false; }
		});
		return text((a ? attemptReport(a, true) + "\n" : "") + "Worker transcript omitted. Use status by attempt id or read up to 20 lines for debugging.");
	});

	const settle = async (r: Runtime, mode: Mode, from: number, before: LedgerData, level: Detail = "minimal", signal?: AbortSignal, onUpdate?: any, timeoutS?: number) => {
		if (mode !== "none") {
			r.onProgress = () => onUpdate?.({ content: [{ type: "text", text: r.status() }], details: {} });
			const limit = (timeoutS ?? 0) * 1000;
			for (;;) {
				// all: until every runnable item settles (attention items are batched, not interrupting).
				const res = await r.wait(mode, signal, limit);
				onUpdate?.({ content: [{ type: "text", text: report(r.eventsSince(from)) }], details: {} });
				if (res !== "event" || mode === "any") break;
			}
			r.onProgress = undefined;
		}
		const evs = r.eventsSince(from);
		delivered = r.cursor;
		const body = level === "full" ? [report(evs), r.status()].filter(Boolean).join("\n")
			: projectReport(r.snapshot!, before, evs, level === "diagnostic");
		return body + (mode === "none" ? "\nRunning in background." : "");
	};

	const guidelines = [
		"Handle small coupled tasks directly. For separable work plan once with scoped writes and executable checks. Workers own repairs. Use status by id for failures, resolve for decisions, then finalize. Never claim unrun checks.",
	];

	pi.registerTool({
		name: "plan",
		label: "Plan",
		description:
			"Submit or amend tasks atomically, then run, verify and wait. Reusing an id amends that task. Changed criteria invalidate evidence. Controls appear after planning.",
		promptSnippet: "Plan and run orchestrated tasks (dispatch, checks, verification, acceptance are automatic)",
		promptGuidelines: guidelines,
		parameters: PlanParams,
		async execute(_id, p, signal, onUpdate, ctx) {
			const r = await getRt(ctx);
			const before = r.snapshot!;
			const from = r.cursor;
			let out: string;
			try {
				out = await r.plan(p as never, { preview: p.run === "no" });
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
			const run = (p.run ?? "all") as "all" | "any" | "none" | "no";
			expose(controls);
			if (run === "no") return text(out);
			await r.execute();
			const res = await settle(r, run, from, before, p.detail, signal, onUpdate);
			refreshStatus(ctx);
			const head = p.detail && p.detail !== "minimal" ? out : out.split("\n")[0] + " | route " + (r.snapshot!.project.route?.strategy ?? "orchestrate");
			return text(`${head}\n${res}`);
		},
	});

	pi.registerTool({
		name: "execute",
		label: "Execute",
		description: "Start or continue automatic execution of the plan (optionally only some tasks and their prerequisites). wait: all (default) | any | none. Returns a compact event report and status.",
		promptSnippet: "Continue automatic plan execution and wait for results",
		parameters: ExecuteParams,
		async execute(_id, p, signal, onUpdate, ctx) {
			const r = await getRt(ctx);
			const before = r.snapshot!;
			const from = r.cursor;
			try {
				await r.execute({ tasks: p.tasks });
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
			const res = await settle(r, (p.wait ?? "all") as Mode, from, before, p.detail, signal, onUpdate, p.timeout);
			refreshStatus(ctx);
			return text(res);
		},
	});

	pi.registerTool({
		name: "status",
		label: "Status",
		description: "Current state or one record. Use attempt id and diagnostic for failures, locations and reproduction commands. Full includes debug log pointers.",
		promptSnippet: "Show orchestrator state or inspect a record",
		parameters: StatusParams,
		async execute(_id, p, _s, _u, ctx) {
			const r = await getRt(ctx);
			try {
				const level = p.detail ?? (p.verbose ? "diagnostic" : "minimal");
				if (p.id) return text(await r.inspect(p.id, p.compare, level));
				const evs = p.events ? report(r.eventsSince(statusCursor)) : "";
				statusCursor = r.cursor;
				const body = level === "full" ? r.status({ verbose: true }) : projectReport(r.snapshot!, undefined, [], level === "diagnostic");
				return text([evs, body].filter(Boolean).join("\n"));
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
		},
	});

	pi.registerTool({
		name: "resolve",
		label: "Resolve",
		description:
			"Prefer retry with guidance. For root repair of a worker candidate use takeover with reason then recheck. Evidence binds to the current candidate. Optional wait continues execution.",
		promptSnippet: "Resolve orchestrator exceptions (retry, reopen, evidence, dismiss, accept)",
		parameters: ResolveSchema,
		async execute(_id, p, signal, onUpdate, ctx) {
			const r = await getRt(ctx);
			const before = r.snapshot!;
			const from = r.cursor;
			let out: string;
			try {
				out = await r.resolve(p as ResolveParams);
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
			if (!p.wait) return text(out);
			await r.execute({ tasks: r.focus ? [...r.focus] : undefined });
			const res = await settle(r, p.wait as Mode, from, before, p.detail, signal, onUpdate);
			refreshStatus(ctx);
			return text(p.detail === "full" || p.action === "evidence" || res === "No state change." ? `${out}\n${res}` : res);
		},
	});

	pi.registerTool({
		name: "finalize",
		label: "Finalize",
		description: "Adjudicate submitted tasks (accepts every task whose gaps are closed, including high risk), run final integration checks on the whole workspace, and close the project as COMPLETED (refused while required tasks are unresolved) or explicitly FAILED/CANCELLED with a reason.",
		promptSnippet: "Accept completed work and close the project",
		parameters: FinalizeParams,
		async execute(_id, p, _s, _u, ctx) {
			const r = await getRt(ctx);
			try {
				const out = await r.finalize({ ...p, detail: p.detail ?? "minimal" } as Parameters<Runtime["finalize"]>[0]);
				refreshStatus(ctx);
				if (p.detail === "full") return text(`${out}\n${r.status()}`);
				return text(out);
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
		},
	});

	pi.registerTool({
		name: "cancel",
		label: "Cancel",
		description: "Atomically cancel tasks and their queued/running attempts (all=true cancels the project). Cancelled required tasks keep the project from completing until re-planned.",
		promptSnippet: "Cancel orchestrator tasks",
		parameters: CancelParams,
		async execute(_id, p, _s, _u, ctx) {
			const r = await getRt(ctx);
			try {
				const out = await r.cancel({ tasks: p.tasks, all: p.all, reason: p.reason });
				refreshStatus(ctx);
				return text(out);
			} catch (err) {
				if (err instanceof LedgerError) throw new Error(err.message);
				throw err;
			}
		},
	});

	pi.registerTool({
		name: "route",
		label: "Route",
		description:
			"Economic routing advice when the route is not obvious: direct (do it yourself), single (one worker via delegate write), consult (ask a stronger reasoner), or orchestrate (plan). Deterministic estimate of E[C + lambda*T] from empirical profiles; recorded for evaluation. Skip it for obvious cases.",
		promptSnippet: "Decide whether delegation pays before planning",
		parameters: RouteParams,
		async execute(_id, p, _s, _u, ctx) {
			const r = await getRt(ctx);
			const forced = r.forceRoute && r.forceRoute !== "auto" ? r.forceRoute : r.config.route !== "auto" ? r.config.route : undefined;
			const t = { role: undefined, risk: p.risk ?? "routine", criteria: [], write: [], brief: "", size: p.size } as never;
			const a = routeAdvice(r.econ, { ...p, risk: p.risk ?? "routine" } as never, r.profileFor(t), r.profiles.root(r.rootModel));
			const strategy = forced ?? a.strategy;
			r.profiles.record({ kind: "advice", features: p, strategy, advised: a.strategy, forced: forced ?? undefined, deterministic: a.deterministic, direct: a.direct, delegate: a.delegate });
			const next: Record<string, string> = {
				direct: "Do it yourself now.",
				single: "Use delegate with role small, write scope and a check.",
				consult: "Gather missing evidence with small-scout. For Sol submit a bounded consultation packet via delegate, then give the decision to the implementer.",
				orchestrate: "Submit a plan (few cohesive tasks, disjoint write scopes, check commands).",
			};
			return text(`route: ${strategy}${forced ? " (forced by user)" : ""}${a.deterministic ? " (rule)" : ""}\n- ${a.why.join("\n- ")}\n${next[strategy]}`);
		},
	});

	pi.registerTool({
		name: "delegate",
		label: "Delegate",
		description:
			"Ask role workers questions in isolated pi processes (concurrently, sharing the scheduler's slots): discovery, design consults, hard reasoning. No ledger effect. With write (and optional check), hands one bounded assignment to one worker instead: a one-task plan with locks, runtime-run check and acceptance, returned when settled.",
		promptSnippet: "Consult role workers (small-scout for checks and discovery, medium for design, Sol requires a consultation packet instead of task)",
		parameters: params,
		async execute(_id, p, signal, _u, ctx) {
			const r = await getRt(ctx);
			const writes = p.dispatches.filter((d) => d.write?.length);
			if (writes.some((d) => !d.task?.trim() || d.consultation || d.prepareEvidence)) return text("Write assignments require task and cannot include a consultation or evidence request.");
			if (writes.some((d) => !d.task?.trim() || d.consultation || d.prepareEvidence)) return text("Write assignments require task and cannot include a consultation or evidence request.");
			if (writes.length && p.wait === "first") return text("First-result mode only supports consultations. Submit write assignments separately.");
			if (writes.some((d) => d.candidateCheck)) return text("Use check for write assignments. candidateCheck is for consultations.");
			const questions = p.dispatches.filter((d) => !d.write?.length).map((d) => {
				const cwd = d.cwd ? resolve(ctx.cwd, d.cwd.replace(/^@/, "")) : ctx.cwd;
				if (d.consultation) {
					if (d.task || d.prepareEvidence) throw new LedgerError("Supply only the consultation packet for this dispatch.");
					validatePacket(d.consultation);
					const { items } = extractEvidence(d.consultation.evidence, r.root, cwd, r.snapshot!);
					return { ...d, cwd, task: solPrompt + "\n" + JSON.stringify({ ...d.consultation, evidence: items }) };
				}
				if (!d.task?.trim()) throw new LedgerError("Each dispatch needs a task or consultation.");
				return { ...d, cwd, task: d.prepareEvidence ? evidencePrompt + "\n" + d.task : d.task };
			});
			const batch = await r.delegate(questions, p, signal);
			expose(writes.length ? controls : batch.outstanding.length ? ["status", "consultations"] : ["status"]);
			const results = [batch.text];
			for (const d of writes) results.push(await r.single({ ...d, task: d.task! }, signal).catch((err) => `[${d.role}] ${(err as Error).message}`));
			return text(results.filter(Boolean).join("\n\n"), { count: batch.count + writes.length, outstanding: batch.outstanding });
		},
	});

	pi.registerTool({
		name: "consultations",
		label: "Consultations",
		description: "Collect remaining delegate results once or cancel redundant consultations after validation. Only outstanding consultation IDs are accepted.",
		parameters: Type.Object({
			ids: Type.Array(Type.String(), { minItems: 1 }),
			action: Type.Union([Type.Literal("all"), Type.Literal("first"), Type.Literal("cancel")]),
		}),
		async execute(_id, p, signal, _u, ctx) {
			const result = await (await getRt(ctx)).collect(p.ids, p.action, signal);
			return text(result.text, { count: result.count, outstanding: result.outstanding });
		},
	});

	const config0 = { debug: false };
	pi.on("session_start", async (_e, ctx) => {
		if (config0.debug || !loadConfig(ctx.cwd).debugTools) return;
		config0.debug = true;
		pi.registerTool({
			name: "ledger",
			label: "Ledger (debug)",
			description: "Debug only: raw ledger records. dump | task id | journal (tail).",
			parameters: LedgerParams,
			async execute(_id, p, _s, _u, c) {
				const r = await getRt(c);
				if (p.action === "task") return text(JSON.stringify(r.snapshot!.tasks[p.id ?? ""] ?? null, null, 1));
				if (p.action === "journal") {
					const { readFile } = await import("node:fs/promises");
					const j = await readFile(r.ledger.journal, "utf8").catch(() => "");
					return text(j.trim().split("\n").slice(-40).join("\n"));
				}
				return text(JSON.stringify(r.snapshot, null, 1).slice(0, 20000));
			},
		});
	});

	pi.registerCommand("orchestrate", {
		description: "Run a goal through the orchestrator workflow",
		handler: async (args, ctx) => {
			const goal = args.trim();
			if (!goal) {
				ctx.ui.notify("usage: /orchestrate <goal>", "warning");
				return;
			}
			const r = await getRt(ctx);
			r.forceRoute = "orchestrate";
			pi.sendUserMessage(`Use the orchestrator skill as Root for this goal (the user forced orchestration):\n\n${goal}`);
		},
	});

	pi.registerCommand("route", {
		description: "Force the route for this session: auto | direct | orchestrate",
		handler: async (args, ctx) => {
			const v = args.trim();
			if (!["auto", "direct", "orchestrate"].includes(v)) {
				ctx.ui.notify("usage: /route auto|direct|orchestrate", "warning");
				return;
			}
			const r = await getRt(ctx);
			r.forceRoute = v as "auto" | "direct" | "orchestrate";
			ctx.ui.notify(`orchestrator route: ${v}`, "info");
		},
	});

	pi.registerCommand("ledger", {
		description: "Show the orchestrator task ledger",
		handler: async (_args, ctx) => {
			const r = await getRt(ctx);
			ctx.ui.notify(r.status({ verbose: true }), "info");
		},
	});

	pi.registerCommand("roles", {
		description: "List orchestrator roles and their model/thinking/tools",
		handler: async (_args, ctx) => {
			const config = loadConfig(ctx.cwd);
			const roles = loadRoles(ctx.cwd, config);
			const lines = [...roles.values()].map(
				(r) => `${r.name} [${r.source}] model=${r.model ?? "(root)"} thinking=${r.thinking ?? "-"} tools=${isSol(r.model ?? ctx.model?.id) ? "none for consultations (packet required)" : r.tools.join(",") || "none"}`,
			);
			if (config.preset) lines.unshift(`preset ${config.preset}; recommended root: ${PRESET_ROOT[config.preset].model} (thinking ${PRESET_ROOT[config.preset].thinking}), set with pi --model`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
