/**
 * Durable task ledger (L2), schema v2, with mechanically enforced invariants.
 *
 * Model:
 *  - Task: the logical unit with criteria, dependencies and scopes. Its displayed
 *    state is *derived* from dependency satisfaction, attempts and revisions; only
 *    the coarse `phase` (open/blocked/failed/done/cancelled) is stored.
 *  - Attempt: one execution (dispatch) of a worker for a task (implement/verify)
 *    or for no task (consult). Attempts own resource locks, never tasks.
 *  - Revision: an immutable candidate identity H(outputs, inputs, deps, contract, spec).
 *  - Evidence: a result for one criterion version of one revision, with provenance
 *    (a recorded command execution, a registered dispatch, or root assessment).
 *  - Execution: a command the runtime itself ran (machine-observed).
 *
 * Pure operations live in `ops`; they take/return plain data and never do IO.
 * Persistence (class Ledger) is a JSON state file + structured JSONL journal with
 * write-ahead ordering, an interprocess lock, schema validation, v1 migration and
 * quarantine of corrupt state.
 */
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { appendFile, mkdir, open, readFile, rename, stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { identity, inScope, overlaps, short } from "./manifest.ts";

export const SCHEMA_VERSION = 2;

export const TASK_STATES = [
	"WAITING",
	"READY",
	"QUEUED",
	"RUNNING",
	"CHECKING",
	"SUBMITTED",
	"VERIFYING",
	"BLOCKED",
	"FAILED",
	"DONE",
	"CANCELLED",
] as const;
export type TaskState = (typeof TASK_STATES)[number];
/** Back-compat alias. */
export type State = TaskState;
export const STATES = TASK_STATES;

export const PHASES = ["open", "blocked", "failed", "done", "cancelled"] as const;
export type Phase = (typeof PHASES)[number];

export const RISKS = ["routine", "substantial", "high"] as const;
export type Risk = (typeof RISKS)[number];

export const RESULTS = ["PASS", "FAIL", "NOT_RUN", "PARTIAL"] as const;
export type Result = (typeof RESULTS)[number];

export const ATTEMPT_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "SUPERSEDED"] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];
const ACTIVE_ATTEMPT: readonly AttemptStatus[] = ["QUEUED", "RUNNING"];

/** design: an independent worker writes spec-derived probes for a task before/while it is implemented. */
export type Purpose = "implement" | "verify" | "consult" | "design";
export type RevisionStatus = "submitted" | "accepted" | "rejected" | "superseded" | "stale";
export type ProjectState = "OPEN" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface Criterion {
	/** Stable id, unique within the task (e.g. "c1" or a slug). */
	id: string;
	text: string;
	/** Bumped whenever text/check changes; evidence binds to a version. */
	version: number;
	/** Shell command the runtime runs itself; exit 0 = PASS (machine-observed). */
	check?: string;
	/** Requires evidence from a non-author (always true for high-risk tasks). */
	independent?: boolean;
	/**
	 * coverage: a test-suite requirement (regression tests exist), not product
	 * behavior. Self-assessment or a check satisfies it below high risk, so a
	 * missing assertion never costs an independent re-verification round.
	 */
	kind?: "coverage";
}

export interface Task {
	id: string;
	goal: string;
	/** Extra assignment detail for the worker (contract, inputs, hints). */
	brief?: string;
	/** Preferred implementing role (default from policy). */
	role?: string;
	/** Tools required of the implementer, including on rework. */
	requiredTools?: string[];
	/** Preferred verifying role (default from policy). */
	verifier?: string;
	required: boolean;
	risk: Risk;
	priority: number;
	criteria: Criterion[];
	/** Bumped on any criteria change; revisions bind to it. */
	specVersion: number;
	contractVersion: string;
	/** Hard deps: "T" (task DONE) or "T:path" (artifact published or T DONE). */
	hard: string[];
	/** Advisory ordering; never block start. */
	soft: string[];
	/**
	 * Staged deps: the task may be built against these producers' contracts
	 * before they are accepted (they never block start), but its checks,
	 * verification and acceptance wait until each is DONE, pinned like hard deps.
	 */
	after?: string[];
	/** Normalized workspace-relative scope keys ("" = whole workspace). */
	write: string[];
	read: string[];
	/** Artifacts this task publishes early once its observed checks pass. */
	publish: string[];
	/** Run attempts in an isolated worktree; changes merge back after validation. */
	isolate?: boolean;
	/** Estimated effort (xs..xl) for routing and cost estimates; inferred when absent. */
	size?: "xs" | "s" | "m" | "l" | "xl";
	phase: Phase;
	blocker?: string;
	/** Candidate reserved for an explicit root repair while blocked. */
	takeover?: string;
	note?: string;
	/** Root guidance carried into every later assignment (not part of the spec). */
	guidance?: string;
	attempts: string[];
	revisions: string[];
	/** Current submitted revision id. */
	candidate?: string;
	accepted?: { revision: string; evidence: string[]; at: string };
	/** Everyone who authored any implementation (workers and "root"). */
	implementors: string[];
	/** Rework attempts consumed since the last root intervention. */
	retries: number;
	/** Deferred until queue admission, including across a restart. */
	pendingRework?: { rework: string; worker?: string; role?: string; thinking?: string };
	/** Consecutive automatic input-drift restarts since the last root intervention. */
	inputRestarts?: number;
	/** Runtime-run checks in flight for this candidate. */
	checking?: number;
	history: { at: string; event: string }[];
	/** Executable probes the runtime runs like checks (spec-derived, or reproduced counterexamples). */
	probes?: Probe[];
	/** Spec version for which probe design was dispatched. */
	designSpec?: number;
	createdAt: string;
}

/**
 * A shell command the runtime runs against each candidate, exit 0 = holds.
 * decides: written from the spec to decide the criterion on its own, so PASS
 * counts as runtime-observed evidence; otherwise a regression probe whose FAIL
 * blocks but whose PASS proves nothing beyond that counterexample.
 */
export interface Probe {
	id: string;
	specVersion: number;
	inputs: string;
	criterion: string;
	criterionVersion: number;
	command: string;
	decides: boolean;
	by: string;
	source: "design" | "counterexample";
	at: string;
}

export interface Completion {
	status: "success" | "partial" | "blocked" | "failed";
	summary: string;
	checks?: { command: string; result: Result }[];
	criteria?: { id: string; result: Result; note?: string; location?: string }[];
	unresolved?: string[];
	escalation?: { to?: string; question: string };
	/** Proposed probes (design and verify dispatches). */
	probes?: { criterion: string; command: string; decides?: boolean }[];
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Billed spend in $ (known part only; see unpriced). */
	cost: number;
	turns: number;
	/** Reasoning tokens (subset of output) when the provider reports them. */
	reasoning?: number;
	toolErrors?: number;
	missingUsage?: number;
	/** Turns whose price is unknown: cost is then a lower bound, never a silent zero. */
	unpriced?: number;
	/** API-equivalent $ of subscription-billed usage (not counted as spend). */
	subscription?: number;
	/** Wall ms (attempt duration) and process startup ms (spawn to first event). */
	ms?: number;
	startupMs?: number;
}

export interface Attempt {
	/** Private consultation metadata. Only counts and origin are exported. */
	origin?: "delegate" | "advisor" | "classifier" | "retry" | "evidence" | "packet" | "followup";
	packet?: { key: string; pins: Record<string, string>; evidenceCount: number; bytes: number; result?: "decision" | "needs_evidence" };
	sessionMode?: "fresh" | "resumed" | "missing" | "incompatible" | "reset";
	assignment?: { goal: string; details: string; criteria: Record<string, string>; inputs: string; guidance: string };
	repair?: string;
	/** Consultations have no task record to carry their requirements. */
	requiredTools?: string[];
	specVersion?: number;
	/** Unique dispatch id ("d12"). */
	id: string;
	task?: string;
	/** Attempt number within the task (implement/verify). */
	n?: number;
	purpose: Purpose;
	worker: string;
	role: string;
	status: AttemptStatus;
	/** Runtime instance that owns this attempt (rejects foreign/stale completions). */
	runtime: string;
	priority: number;
	brief: string;
	cwd: string;
	queuedAt: string;
	startedAt?: string;
	endedAt?: string;
	error?: string;
	failure?: "infra" | "task" | "stale" | "cancelled" | "orphaned" | "malformed";
	/** implement: produced revision; verify: revision under verification. */
	revision?: string;
	/** Dependency task -> pinned producer revision, captured at start. */
	inputs: Record<string, string>;
	/** Set when an input changed while running. */
	stale?: string;
	usage?: Usage;
	completion?: Completion;
	/** Commands the worker actually ran (from its transcript), with tool exit status. */
	observed?: { command: string; ok: boolean }[];
	ptr?: string;
	model?: string;
	/** Thinking effort chosen for this attempt (overrides the role default). */
	thinking?: string;
	/** Estimate at dispatch, for estimated-vs-actual calibration. */
	est?: { ms: number; cost: number };
}

export interface Revision {
	id: string;
	task: string;
	n: number;
	attempt?: string;
	authors: string[];
	/** Full sha256 of the output manifest (task write scope). */
	outputs: string;
	outputCount: number;
	/** Normalized manifest paths. Older revisions without them cannot satisfy artifact gates. */
	outputPaths?: string[];
	/** Criteria whose latest check suite did not finish on this revision. */
	pendingChecks?: string[];
	/** Full sha256 of the read-scope manifest (or "" when undeclared). */
	inputs: string;
	dependencies: Record<string, string>;
	contractVersion: string;
	specVersion: number;
	identity: string;
	status: RevisionStatus;
	cwd: string;
	changed: string[];
	outOfScope: string[];
	reason?: string;
	createdAt: string;
}

export interface Evidence {
	id: string;
	task: string;
	criterion: string;
	criterionVersion: number;
	revision: string;
	result: Result;
	method: string;
	/** Producer identity: worker id, "runtime" (executed check) or "root". */
	by: string;
	/** observed = the runtime executed it; assessment = a model's judgment. */
	kind: "observed" | "assessment";
	source: { exec?: string; attempt?: string; root?: boolean };
	status: "active" | "superseded" | "resolved";
	supersededBy?: string;
	resolution?: string;
	ptr?: string;
	at: string;
}

export interface Execution {
	id: string;
	command: string;
	cwd: string;
	exitCode: number;
	timedOut?: boolean;
	ms: number;
	task?: string;
	revision?: string;
	ptr?: string;
	tail?: string;
	at: string;
}

export interface Lock {
	key: string;
	mode: "write" | "read" | "guard";
	attempt: string;
}

export interface WorkerRecord {
	role: string;
	session?: string;
	busy: boolean;
	dispatches: number;
	/** Attempt currently owning the worker. */
	attempt?: string;
}

export interface LedgerData {
	version: 2;
	/** Process identity plus a unique runtime generation. Held across transactions. */
	owner?: { pid: number; runtime: string };
	objective?: string;
	project: {
		state: ProjectState;
		/** Automatic scheduling intent. An empty focus runs the whole plan. */
		execution?: { focus: string[]; targets?: string[] };
		reason?: string;
		at?: string;
		planVersion: number;
		rootUsage?: Usage;
		/** Final integration checks run against the whole workspace at finalize. */
		checks: Criterion[];
		final?: { workspace: string; executions: string[]; at: string };
		/** Routing decision for this project (estimate kept for estimated-vs-actual evaluation). */
		route?: { strategy: string; by: string; reason?: string; at: string; est?: { C: number; T: number; J: number }; direct?: { C: number; T: number; J: number } };
	};
	tasks: Record<string, Task>;
	attempts: Record<string, Attempt>;
	revisions: Record<string, Revision>;
	evidence: Record<string, Evidence>;
	executions: Record<string, Execution>;
	locks: Lock[];
	workers: Record<string, WorkerRecord>;
	/** "task:path" -> publication. */
	published: Record<string, { revision: string; at: string }>;
	counters: { d: number; e: number; x: number };
	seq: number;
	notices: string[];
}

export class LedgerError extends Error {
	readonly code: string;
	constructor(message: string, code = "invalid") {
		super(message);
		this.code = code;
	}
}

const now = () => new Date().toISOString();
const ID_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const CRIT_RE = /^[A-Za-z0-9_.-]{1,40}$/;

export function emptyLedger(): LedgerData {
	return {
		version: 2,
		project: { state: "OPEN", planVersion: 0, checks: [] },
		tasks: {},
		attempts: {},
		revisions: {},
		evidence: {},
		executions: {},
		locks: [],
		workers: {},
		published: {},
		counters: { d: 0, e: 0, x: 0 },
		seq: 0,
		notices: [],
	};
}

// ======================================================================== helpers

function get(d: LedgerData, id: string): Task {
	const t = d.tasks[id];
	if (!t) throw new LedgerError(`unknown task ${id}`, "unknown");
	return t;
}

function getAttempt(d: LedgerData, id: string): Attempt {
	const a = d.attempts[id];
	if (!a) throw new LedgerError(`unknown attempt ${id}`, "unknown");
	return a;
}

function log(t: Task, event: string): void {
	t.history.push({ at: now(), event });
	if (t.history.length > 50) t.history.splice(0, t.history.length - 50);
}

export function depTask(dep: string): string {
	const i = dep.indexOf(":");
	return i < 0 ? dep : dep.slice(0, i);
}

export function depPath(dep: string): string | undefined {
	const i = dep.indexOf(":");
	return i < 0 ? undefined : dep.slice(i + 1);
}

/** Probes bound to the current criterion versions. */
export function activeProbes(t: Task): Probe[] {
	return (t.probes ?? []).filter((p) => p.specVersion === t.specVersion && t.criteria.some((c) => c.id === p.criterion && c.version === p.criterionVersion && !c.check));
}

/** Staged dependencies (absent on older ledgers). */
export function after(t: Task): string[] {
	return t.after ?? [];
}

/** Deps whose producer revision a revision pins and acceptance revalidates. */
function pinnedDeps(t: Task): string[] {
	return [...t.hard, ...after(t)];
}

/** Staged deps whose producer is not yet DONE (or published, for artifact deps). */
export function pendingAfter(d: LedgerData, t: Task): string[] {
	return after(t).filter((h) => depRevision(d, h) === undefined);
}

/** Staged deps the revision is not pinned to (pending, or the producer changed since). */
export function unpinnedAfter(d: LedgerData, t: Task, rev: Revision): string[] {
	return after(t).filter((h) => !pinValid(d, h, rev.dependencies[h]));
}

/** Execution focus includes hard and staged prerequisites. For budget admission,
 * stop at gates already satisfied (including early-published artifacts). */
export function closure(d: LedgerData, ids: string[], pendingOnly = false): Set<string> {
	const out = new Set<string>();
	const visit = (id: string) => {
		const t = d.tasks[id];
		if (!t || out.has(id)) return;
		out.add(id);
		for (const h of [...t.hard, ...after(t)]) {
			if (!pendingOnly || !depRevision(d, h)) visit(depTask(h));
		}
	};
	ids.forEach(visit);
	return out;
}

export function requiredWork(d: LedgerData): Set<string> {
	const roots = Object.values(d.tasks).filter((t) => t.required && t.phase !== "done" && t.phase !== "cancelled");
	return closure(d, roots.map((t) => t.id), true);
}

export function inFocus(d: LedgerData, task?: string): boolean {
	const focus = d.project.execution?.focus;
	return !task || !focus?.length || focus.includes(task);
}

export function activeAttempts(d: LedgerData, t: Task, purpose?: Purpose): Attempt[] {
	return t.attempts
		.map((id) => d.attempts[id])
		.filter((a) => a && ACTIVE_ATTEMPT.includes(a.status) && (!purpose || a.purpose === purpose));
}

function hasArtifact(t: Task, rev: Revision, path: string): boolean {
	return !!path && (!t.write.length || inScope(path, t.write)) &&
		!!rev.outputPaths?.some((p) => p === path || p.startsWith(path + "/"));
}

/** Resolve only current artifacts with a file or directory in the producer's manifest. */
export function depRevision(d: LedgerData, dep: string): string | undefined {
	const p = d.tasks[depTask(dep)];
	if (!p) return undefined;
	const path = depPath(dep);
	if (p.phase === "done" && p.accepted) {
		const rev = d.revisions[p.accepted.revision];
		return rev?.status === "accepted" && (path === undefined || hasArtifact(p, rev, path)) ? rev.id : undefined;
	}
	if (path === undefined || p.phase !== "open" || !p.candidate || d.published[dep]?.revision !== p.candidate) return undefined;
	const rev = d.revisions[p.candidate];
	return rev?.status === "submitted" && !rev.pendingChecks?.length && hasArtifact(p, rev, path) ? rev.id : undefined;
}

/**
 * A pin to `pinned` is still valid if the dependency resolves to that revision, or
 * to a revision with identical outputs (compatible: unaffected work is reused).
 */
export function pinValid(d: LedgerData, dep: string, pinned: string | undefined): boolean {
	const cur = depRevision(d, dep);
	if (!cur || !pinned) return false;
	if (cur === pinned) return true;
	const a = d.revisions[cur];
	const b = d.revisions[pinned];
	return !!a && !!b && a.outputs === b.outputs && !a.outputs.startsWith("legacy:");
}

export function hardSatisfied(d: LedgerData, t: Task): boolean {
	return t.hard.every((h) => depRevision(d, h) !== undefined);
}

export function pendingHard(d: LedgerData, t: Task): string[] {
	return t.hard.filter((h) => depRevision(d, h) === undefined);
}

/** Derived logical state. */
export function taskState(d: LedgerData, t: Task): TaskState {
	switch (t.phase) {
		case "cancelled":
			return "CANCELLED";
		case "done":
			return "DONE";
		case "failed":
			return "FAILED";
		case "blocked":
			return "BLOCKED";
	}
	const active = activeAttempts(d, t);
	const impl = active.find((a) => a.purpose === "implement");
	if (impl) return impl.status === "RUNNING" ? "RUNNING" : "QUEUED";
	if (t.checking) return "CHECKING";
	if (active.some((a) => a.purpose === "verify")) return "VERIFYING";
	if (t.candidate && d.revisions[t.candidate]?.status === "submitted") return "SUBMITTED";
	return hardSatisfied(d, t) ? "READY" : "WAITING";
}

/** Why a task cannot proceed; empty when it can. Marks permanently unsatisfiable chains. */
export function explainBlocked(d: LedgerData, t: Task, seen = new Set<string>()): string[] {
	const out: string[] = [];
	if (t.phase === "blocked") out.push(`blocked: ${t.blocker ?? "unspecified"}`);
	if (t.phase === "failed") out.push(`failed: ${t.note ?? "needs resolve"}`);
	if (seen.has(t.id)) return out;
	seen.add(t.id);
	for (const h of pendingHard(d, t)) {
		const p = d.tasks[depTask(h)];
		if (!p) {
			out.push(`${h}: missing`);
			continue;
		}
		const s = taskState(d, p);
		if (s === "CANCELLED") out.push(`${h}: CANCELLED (unsatisfiable)`);
		else if (s === "DONE" && depPath(h) !== undefined) out.push(h + ": artifact missing from accepted outputs");
		else if (s === "FAILED" || s === "BLOCKED") out.push(`${h}: ${s} (needs resolve)`);
		else out.push(`${h}: ${s}`);
	}
	return out;
}

/** True if t can never start without plan changes (a hard dep chain reaches a cancelled task). */
export function unsatisfiable(d: LedgerData, t: Task, seen = new Set<string>()): boolean {
	if (seen.has(t.id)) return false;
	seen.add(t.id);
	for (const h of pendingHard(d, t)) {
		const p = d.tasks[depTask(h)];
		if (!p || p.phase === "cancelled" || (p.phase === "done" && depPath(h) !== undefined)) return true;
		if (unsatisfiable(d, p, seen)) return true;
	}
	return false;
}

function consumers(d: LedgerData, id: string): Task[] {
	return Object.values(d.tasks).filter((t) => t.hard.some((h) => depTask(h) === id) || t.soft.includes(id) || after(t).some((h) => depTask(h) === id));
}

/** Reverse dependency index (producer -> hard consumers). */
export function reverseIndex(d: LedgerData): Map<string, string[]> {
	const idx = new Map<string, string[]>();
	for (const t of Object.values(d.tasks)) {
		for (const h of t.hard) {
			const p = depTask(h);
			idx.set(p, [...(idx.get(p) ?? []), t.id]);
		}
	}
	return idx;
}

/** Cycle check restricted to the subgraph reachable from `from` (hard + soft edges). */
function cycleFrom(d: LedgerData, from: string[]): string[] | null {
	const color = new Map<string, 1 | 2>();
	const stack: string[] = [];
	const visit = (id: string): string[] | null => {
		const c = color.get(id);
		if (c === 1) return [...stack.slice(stack.indexOf(id)), id];
		if (c === 2) return null;
		color.set(id, 1);
		stack.push(id);
		const t = d.tasks[id];
		for (const dep of t ? [...t.hard.map(depTask), ...t.soft, ...after(t).map(depTask)] : []) {
			const cyc = visit(dep);
			if (cyc) return cyc;
		}
		stack.pop();
		color.set(id, 2);
		return null;
	};
	for (const id of from) {
		const cyc = visit(id);
		if (cyc) return cyc;
	}
	return null;
}

// ======================================================================== invalidation

/**
 * Transitive invalidation after producer `id` changed (reopened, or a new revision
 * accepted/published with different outputs). Consumers pinned to a now-invalid
 * producer revision lose acceptance/candidacy; running consumers are marked stale.
 * Returns ids of running attempts that must be cancelled/restarted.
 */
function invalidateConsumers(d: LedgerData, id: string, reason: string, out: string[] = [], seen = new Set<string>()): string[] {
	if (seen.has(id)) return out;
	seen.add(id);
	for (const c of consumers(d, id)) {
		const hard = c.hard.some((h) => depTask(h) === id);
		// Pins valid if the producer still resolves to the pinned revision.
		const validPin = (pins: Record<string, string>) =>
			c.hard.filter((h) => depTask(h) === id).every((h) => pins[h] === undefined || pinValid(d, h, pins[h]));
		for (const a of activeAttempts(d, c)) {
			if (hard && !validPin(a.inputs) && a.status === "RUNNING") {
				a.stale = reason;
				out.push(a.id);
			}
		}
		// Staged-only consumers were built to the producer's contract: their code is
		// not discarded. A submitted candidate simply waits (acceptance re-pins it);
		// an accepted one goes back to candidacy as an unchanged, re-pinned revision.
		const staged = !hard && after(c).some((h) => depTask(h) === id);
		if (staged && c.phase === "done" && c.accepted) {
			const acc = d.revisions[c.accepted.revision];
			const stalePin = acc && after(c).filter((h) => depTask(h) === id).some((h) => acc.dependencies[h] !== undefined && !pinValid(d, h, acc.dependencies[h]));
			if (acc && stalePin) {
				acc.status = "superseded";
				acc.reason = reason;
				unpublish(d, c.id, acc.id);
				c.accepted = undefined;
				c.phase = "open";
				repinRevision(d, c, acc, `staged input changed: ${reason}`);
				log(c, `back to candidacy: ${reason}`);
				invalidateConsumers(d, c.id, `${c.id} reopened (${reason})`, out, seen);
			}
		}
		if (!hard) continue;
		const cand = c.candidate ? d.revisions[c.candidate] : undefined;
		if (cand && cand.status === "submitted" && !validPin(cand.dependencies)) {
			cand.status = "stale";
			cand.reason = reason;
			c.candidate = undefined;
			unpublish(d, c.id, cand.id);
			invalidateConsumers(d, c.id, reason, out, seen);
			log(c, `candidate ${cand.id} stale: ${reason}`);
		}
		if (c.phase === "done" && c.accepted) {
			const acc = d.revisions[c.accepted.revision];
			if (acc && !validPin(acc.dependencies)) {
				acc.status = "stale";
				acc.reason = reason;
				unpublish(d, c.id, acc.id);
				c.accepted = undefined;
				c.phase = "open";
				log(c, `reopened: ${reason}`);
				invalidateConsumers(d, c.id, `${c.id} reopened (${reason})`, out, seen);
			}
		}
	}
	return out;
}

/**
 * New candidate with the same outputs and authors as `from`, pinned to the
 * dependency revisions that resolve now. Carries the authors' self-assessments
 * (they describe the unchanged code); runtime checks and independent verdicts
 * are not carried, because they ran against other inputs.
 */
function repinRevision(d: LedgerData, t: Task, from: Revision, reason: string): Revision {
	const deps = Object.fromEntries([...t.hard, ...t.soft, ...after(t)].flatMap((h) => (depRevision(d, h) ? [[h, depRevision(d, h)!]] : [])));
	const n = t.revisions.length + 1;
	const rev: Revision = {
		...from,
		id: `${t.id}@r${n}`,
		n,
		attempt: undefined,
		dependencies: deps,
		contractVersion: t.contractVersion,
		specVersion: t.specVersion,
		identity: identity({ outputs: from.outputs, inputs: from.inputs, deps, contract: t.contractVersion, spec: t.specVersion }),
		status: "submitted",
		changed: [],
		outOfScope: [],
		reason,
		createdAt: now(),
	};
	if (t.candidate) rejectCandidate(d, t, "replacement revision", "superseded");
	d.revisions[rev.id] = rev;
	t.revisions.push(rev.id);
	t.candidate = rev.id;
	for (const e of Object.values(d.evidence)) {
		if (e.status !== "active" || e.revision !== from.id || e.kind !== "assessment" || !from.authors.includes(e.by)) continue;
		const ne: Evidence = { ...e, id: `${t.id}.e${++d.counters.e}`, revision: rev.id, method: `${e.method} (carried from ${from.id})`, at: now() };
		d.evidence[ne.id] = ne;
	}
	log(t, `re-pinned ${from.id} as ${rev.id}: ${reason}`);
	return rev;
}

/** Reject (or stale) the submitted candidate, withdraw its publications and invalidate pinned consumers. */
function rejectCandidate(d: LedgerData, t: Task, reason: string, status: RevisionStatus = "rejected"): void {
	const c = t.candidate;
	if (!c) return;
	const rev = d.revisions[c];
	if (rev && rev.status === "submitted") {
		rev.status = status;
		rev.reason = reason;
	}
	t.candidate = undefined;
	unpublish(d, t.id, c);
	invalidateConsumers(d, t.id, `${t.id} candidate ${c} ${status}`);
}

function unpublish(d: LedgerData, task: string, revision: string): void {
	for (const [k, v] of Object.entries(d.published)) if (depTask(k) === task && v.revision === revision) delete d.published[k];
}

// ======================================================================== locks

export interface LockPolicy {
	/** Readers conflict with overlapping writers. */
	strictReads: boolean;
}

export function artifactPaths(deps: string[]): string[] {
	return deps.map(depPath).filter((p): p is string => !!p);
}

export function checkScopes(t: Task): string[] {
	return t.write.length ? [...t.write, ...t.read, ...artifactPaths([...t.hard, ...after(t)])] : [""];
}

export function checkingTask(d: LedgerData, path: string): Task | undefined {
	return Object.values(d.tasks).find((t) => t.checking && checkScopes(t).some((key) => overlaps(path, key)));
}

function lockConflict(d: LedgerData, want: Lock, policy: LockPolicy): Lock | undefined {
	return d.locks.find((l) => {
		if (l.attempt === want.attempt || !overlaps(l.key, want.key)) return false;
		if (l.mode === "write" || want.mode === "write") {
			const other = l.mode === "write" ? want : l;
			if (other.mode === "write") return true; // write/write
			if (other.mode === "guard") return true; // verification guard vs writer
			return policy.strictReads;
		}
		return false;
	});
}

function releaseLocks(d: LedgerData, attempt: string): number {
	const before = d.locks.length;
	d.locks = d.locks.filter((l) => l.attempt !== attempt);
	return before - d.locks.length;
}

// ======================================================================== plan

export interface PlanCriterion {
	id?: string;
	text: string;
	check?: string;
	independent?: boolean;
	kind?: "behavior" | "coverage";
}

export interface PlanTask {
	id: string;
	goal: string;
	brief?: string;
	role?: string;
	requiredTools?: string[];
	verifier?: string;
	required?: boolean;
	risk?: Risk;
	priority?: number;
	criteria?: (string | PlanCriterion)[];
	/** Back-compat alias for criteria. */
	acceptance?: (string | PlanCriterion)[];
	contract?: string;
	hard?: string[];
	soft?: string[];
	after?: string[];
	write?: string[];
	read?: string[];
	publish?: string[];
	isolate?: boolean;
	size?: "xs" | "s" | "m" | "l" | "xl";
}

export interface Plan {
	version?: number;
	objective?: string;
	tasks?: PlanTask[];
	/** Task ids to cancel as part of the amendment. */
	remove?: string[];
	/** Explicitly release a cancelled requirement, preserving its audit history. */
	retire?: { task: string; reason: string }[];
	/** Final integration checks (commands) run on the whole workspace at finalize. */
	checks?: (string | PlanCriterion)[];
}

export interface PlanContext {
	/** Normalizes a scope path; throws on invalid. */
	normalize: (p: string) => string;
	roles?: Set<string>;
	reason?: string;
}

function slugCriteria(list: (string | PlanCriterion)[], prefix = "c"): PlanCriterion[] {
	return list.map((c, i) => (typeof c === "string" ? { id: `${prefix}${i + 1}`, text: c } : { ...c, id: c.id ?? `${prefix}${i + 1}` }));
}

/** Explicit kind, else coverage when the text is only about tests existing (never for checked criteria). */
const COVERAGE_RE = /^\s*(?:(?:unit|regression|integration)\s+)?tests?\s+(?:cover|exist|for|exercise|assert)|\btest coverage\b|\bcovered by (?:unit |regression )?tests\b/i;
export function criterionKind(c: PlanCriterion): "coverage" | undefined {
	if (c.kind) return c.kind === "coverage" ? "coverage" : undefined;
	return !c.check && COVERAGE_RE.test(c.text) ? "coverage" : undefined;
}

function mergeCriteria(old: Criterion[], next: PlanCriterion[]): { list: Criterion[]; changed: boolean } {
	let changed = old.length !== next.length;
	const list = next.map((c) => {
		const prev = old.find((o) => o.id === c.id);
		const kind = criterionKind(c);
		const same = prev && prev.text === c.text && (prev.check ?? "") === (c.check ?? "") && !!prev.independent === !!c.independent && prev.kind === kind;
		if (!same) changed = true;
		return { id: c.id!, text: c.text, check: c.check, independent: c.independent || undefined, kind, version: same ? prev.version : (prev?.version ?? 0) + 1 };
	});
	return { list, changed };
}

/**
 * Validate and apply a whole plan (or amendment) transactionally on `d`.
 * Collects every validation error and throws them together.
 */
function applyPlan(d: LedgerData, plan: Plan, ctx: PlanContext): string[] {
	const errors: string[] = [];
	const events: string[] = [];
	if (plan.version !== undefined && plan.version !== 1) errors.push(`plan.version ${plan.version} unsupported (1)`);
	if (d.project.state !== "OPEN") {
		d.project.at = undefined;
		events.push(`project reopened from ${d.project.state}`);
		d.project.state = "OPEN";
		d.project.reason = undefined;
		d.project.final = undefined;
	}
	const incoming = plan.tasks ?? [];
	const ids = new Set<string>();
	for (const pt of incoming) {
		const where = `task ${pt.id ?? "?"}`;
		if (!pt.id || !ID_RE.test(pt.id)) errors.push(`${where}: bad id (A-Za-z0-9_.- up to 40)`);
		if (ids.has(pt.id)) errors.push(`${where}: duplicate in plan`);
		ids.add(pt.id);
		if (!pt.goal?.trim()) errors.push(`${where}: goal required`);
		if (pt.risk && !RISKS.includes(pt.risk)) errors.push(`${where}: bad risk ${pt.risk}`);
		if (ctx.roles && pt.role && !ctx.roles.has(pt.role)) errors.push(`${where}: unknown role ${pt.role}`);
		if (ctx.roles && pt.verifier && !ctx.roles.has(pt.verifier)) errors.push(`${where}: unknown verifier ${pt.verifier}`);
		const crit = slugCriteria(pt.criteria ?? pt.acceptance ?? []);
		if (crit.length === 0) errors.push(`${where}: at least one acceptance criterion required`);
		for (const c of crit) if (c.kind && c.kind !== "behavior" && c.kind !== "coverage") errors.push(`${where}: criterion ${c.id ?? "?"} bad kind ${c.kind}`);
		const cids = new Set<string>();
		for (const c of crit) {
			if (!CRIT_RE.test(c.id!)) errors.push(`${where}: bad criterion id ${c.id}`);
			if (cids.has(c.id!)) errors.push(`${where}: duplicate criterion ${c.id}`);
			cids.add(c.id!);
			if (!c.text?.trim()) errors.push(`${where}: criterion ${c.id} needs text`);
		}
		for (const dep of [...(pt.hard ?? []), ...(pt.soft ?? []), ...(pt.after ?? [])]) {
			const dt = depTask(dep);
			if (dt === pt.id) errors.push(`${where}: depends on itself`);
			else if (!d.tasks[dt] && !incoming.some((o) => o.id === dt)) errors.push(`${where}: unknown dependency ${dep}`);
		}
		for (const p of [...(pt.write ?? []), ...(pt.read ?? []), ...(pt.publish ?? [])]) {
			try {
				ctx.normalize(p);
			} catch (err) {
				errors.push(`${where}: ${(err as Error).message}`);
			}
		}
		const existing = d.tasks[pt.id];
		if (existing) {
			const s = taskState(d, existing);
			if (activeAttempts(d, existing).length || existing.checking) errors.push(`${where}: cannot amend while ${s}; cancel or wait`);
			if (existing.phase === "cancelled") errors.push(`${where}: cancelled; use a new id`);
		}
	}
	for (const r of plan.retire ?? []) {
		if (d.tasks[r.task]?.phase !== "cancelled" && !plan.remove?.includes(r.task)) errors.push(`retire ${r.task}: cancel the task first`);
		if (!r.reason?.trim()) errors.push(`retire ${r.task}: reason required`);
	}
	for (const r of plan.remove ?? []) if (!d.tasks[r]) errors.push(`remove ${r}: unknown task`);
	if (errors.length) throw new LedgerError(`plan rejected (${errors.length}):\n- ${errors.join("\n- ")}`, "plan");

	const changed: string[] = [];
	for (const pt of incoming) {
		const crit = slugCriteria(pt.criteria ?? pt.acceptance ?? []);
		const dependencies = (xs: string[]) => [...new Set(xs.map((dep) => {
			const path = depPath(dep);
			if (path === undefined) return dep;
			if (!path.trim()) throw new LedgerError("empty artifact path in " + dep, "plan");
			return depTask(dep) + ":" + ctx.normalize(path);
		}))];
		const norm = (xs?: string[]) => [...new Set((xs ?? []).map(ctx.normalize))];
		const existing = d.tasks[pt.id];
		if (!existing) {
			const t: Task = {
				id: pt.id,
				goal: pt.goal.trim(),
				brief: pt.brief,
				role: pt.role,
				requiredTools: pt.requiredTools,
				verifier: pt.verifier,
				required: pt.required ?? true,
				risk: pt.risk ?? "routine",
				priority: pt.priority ?? 0,
				criteria: crit.map((c) => ({ id: c.id!, text: c.text, check: c.check, independent: c.independent || undefined, kind: criterionKind(c), version: 1 })),
				specVersion: 1,
				contractVersion: pt.contract ?? "1",
				hard: dependencies(pt.hard ?? []),
				soft: [...new Set(pt.soft ?? [])],
				after: pt.after?.length ? dependencies(pt.after) : undefined,
				write: norm(pt.write),
				read: norm(pt.read),
				publish: norm(pt.publish),
				isolate: pt.isolate || undefined,
				size: pt.size,
				phase: "open",
				attempts: [],
				revisions: [],
				implementors: [],
				retries: 0,
				history: [],
				createdAt: now(),
			};
			d.tasks[t.id] = t;
			log(t, "planned");
			events.push(`+${t.id}`);
			// Only edges among new tasks can close a cycle on insertion.
			if (incoming.some((o) => [...(pt.hard ?? []), ...(pt.soft ?? []), ...(pt.after ?? [])].some((x) => depTask(x) === o.id))) changed.push(t.id);
			continue;
		}
		// Amendment of an existing task.
		const t = existing;
		const m = mergeCriteria(t.criteria, crit);
		const depsChanged =
			JSON.stringify([...(pt.hard ? dependencies(pt.hard) : t.hard)].sort()) !== JSON.stringify([...t.hard].sort()) ||
			JSON.stringify([...(pt.soft ?? t.soft)].sort()) !== JSON.stringify([...t.soft].sort()) ||
			JSON.stringify([...(pt.after ? dependencies(pt.after) : after(t))].sort()) !== JSON.stringify([...after(t)].sort());
		const contract = pt.contract ?? t.contractVersion;
		// Scheduling hints (priority, soft ordering, effort) do not change acceptance.
		const spec = () => identity({
			goal: t.goal, brief: t.brief, risk: t.risk, contract: t.contractVersion, verifier: t.verifier,
			hard: [...t.hard].sort(), after: [...after(t)].sort(), read: [...t.read].sort(),
			write: [...t.write].sort(), publish: [...t.publish].sort(),
		});
		const previousSpec = spec();
		t.goal = pt.goal.trim();
		t.brief = pt.brief ?? t.brief;
		t.role = pt.role ?? t.role;
		t.requiredTools = pt.requiredTools ?? t.requiredTools;
		t.verifier = pt.verifier ?? t.verifier;
		t.required = pt.required ?? t.required;
		t.risk = pt.risk ?? t.risk;
		t.priority = pt.priority ?? t.priority;
		if (pt.write) t.write = norm(pt.write);
		if (pt.read) t.read = norm(pt.read);
		if (pt.publish) t.publish = norm(pt.publish);
		if (pt.isolate !== undefined) t.isolate = pt.isolate || undefined;
		if (pt.size) t.size = pt.size;
		t.criteria = m.list;
		t.contractVersion = contract;
		if (pt.hard) t.hard = dependencies(pt.hard);
		if (pt.soft) t.soft = [...new Set(pt.soft)];
		if (pt.after) t.after = pt.after.length ? dependencies(pt.after) : undefined;
		const specChanged = m.changed || previousSpec !== spec();
		if (specChanged) {
			t.pendingRework = undefined;
			t.retries = 0;
			t.inputRestarts = 0;
			t.specVersion++;
			if (t.phase === "done" && t.accepted) {
				const acc = d.revisions[t.accepted.revision];
				if (acc) acc.status = "rejected";
				unpublish(d, t.id, t.accepted.revision);
				t.accepted = undefined;
				t.phase = "open";
				invalidateConsumers(d, t.id, `${t.id} spec v${t.specVersion}`);
			}
			if (t.candidate && d.revisions[t.candidate]?.status === "submitted") {
				rejectCandidate(d, t, `spec v${t.specVersion}`, "stale");
			}
			log(t, `spec v${t.specVersion}`);
		}
		if (depsChanged) {
			changed.push(t.id);
			log(t, `deps ${t.hard.join(",") || "-"}`);
		}
		events.push(`~${t.id}${specChanged ? ` spec v${t.specVersion}` : ""}${depsChanged ? " deps" : ""}`);
	}
	const cyc = changed.length ? cycleFrom(d, changed) : null;
	if (cyc) throw new LedgerError(`plan rejected (1):\n- dependency cycle ${cyc.join(" -> ")}`, "plan");
	for (const r of plan.remove ?? []) events.push(...ops.cancel(d, r, ctx.reason ?? "removed by plan").events);
	for (const { task, reason } of plan.retire ?? []) {
		const t = d.tasks[task];
		t.required = false;
		log(t, `requirement retired: ${reason}`);
		events.push(`${task} retired: ${reason}`);
	}
	d.project.final = undefined;
	if (plan.checks) {
		const m = mergeCriteria(d.project.checks, slugCriteria(plan.checks, "final"));
		d.project.checks = m.list;
	}
	if (plan.objective) d.objective = plan.objective;
	const execution = d.project.execution;
	if (execution?.focus.length) execution.focus = [...closure(d, execution.targets ?? execution.focus)];
	d.project.planVersion++;
	return events;
}

// ======================================================================== evidence & acceptance

function criterion(t: Task, id: string): Criterion {
	const c = t.criteria.find((x) => x.id === id);
	if (!c) throw new LedgerError(`${t.id}: unknown criterion ${id} (have ${t.criteria.map((x) => x.id).join(",")})`);
	return c;
}

/** high: every criterion; substantial: model-assessed behavior criteria; or explicitly flagged. */
export function needsIndependence(t: Task, c: Criterion): boolean {
	return t.risk === "high" || !!c.independent || (t.risk === "substantial" && !c.check && c.kind !== "coverage");
}

/** Evidence eligible to satisfy criterion c on revision r (independence-filtered). */
function eligible(d: LedgerData, t: Task, rev: Revision, c: Criterion, e: Evidence): boolean {
	if (e.status !== "active" || e.revision !== rev.id || e.criterion !== c.id || e.criterionVersion !== c.version) return false;
	// A criterion with a declared check is satisfied only by the runtime actually executing it.
	if (c.check) return e.kind === "observed" && e.by === "runtime";
	if (!needsIndependence(t, c)) return true;
	if (e.by === "root") return false;
	// Runtime-executed plan checks are independent of authors; worker evidence must come from a non-author.
	if (e.kind === "observed" && e.by === "runtime") return true;
	return !rev.authors.includes(e.by) && !t.implementors.includes(e.by);
}

/** All active, applicable (version + revision) evidence regardless of eligibility. */
function applicable(d: LedgerData, rev: Revision, c: Criterion): Evidence[] {
	return Object.values(d.evidence).filter(
		(e) => e.status === "active" && e.revision === rev.id && e.criterion === c.id && e.criterionVersion === c.version,
	);
}

export interface CriterionStatus {
	id: string;
	result: Result | "-";
	pass?: string;
	failures: string[];
}

export function criterionStatus(d: LedgerData, t: Task, rev: Revision | undefined, c: Criterion): CriterionStatus {
	if (!rev) return { id: c.id, result: "-", failures: [] };
	const app = applicable(d, rev, c);
	const failures = app.filter((e) => e.result === "FAIL").map((e) => e.id);
	const pass = app.filter((e) => e.result === "PASS" && eligible(d, t, rev, c, e)).at(-1);
	const latest = app.at(-1);
	return { id: c.id, result: failures.length ? "FAIL" : pass ? "PASS" : (latest?.result ?? "-"), pass: pass?.id, failures };
}

/** Everything preventing acceptance of `revision` (default: candidate). Empty = acceptable. */
export function acceptanceGaps(d: LedgerData, t: Task, revision?: string): string[] {
	const gaps: string[] = [];
	const rid = revision ?? t.candidate;
	const rev = rid ? d.revisions[rid] : undefined;
	if (!rev) return ["no candidate revision"];
	if (rev.task !== t.id) return [`${rid} is not a revision of ${t.id}`];
	const accepted = t.phase === "done" && t.accepted?.revision === rid;
	if (rev.status !== (accepted ? "accepted" : "submitted")) gaps.push(`${rev.id} is ${rev.status}`);
	if (rev.specVersion !== t.specVersion) gaps.push(`${rev.id} built for spec v${rev.specVersion}, now v${t.specVersion}`);
	if (rev.contractVersion !== t.contractVersion) gaps.push(`${rev.id} built for contract ${rev.contractVersion}, now ${t.contractVersion}`);
	for (const h of t.hard) {
		const cur = depRevision(d, h);
		if (!cur) gaps.push(`hard dep ${h} unsatisfied`);
		else if (!pinValid(d, h, rev.dependencies[h])) gaps.push(`hard dep ${h} @${rev.dependencies[h] ?? "?"} superseded by @${cur}`);
	}
	for (const h of after(t)) {
		const cur = depRevision(d, h);
		if (!cur) gaps.push(`staged dep ${h} not accepted yet`);
		else if (!pinValid(d, h, rev.dependencies[h])) gaps.push(`staged dep ${h} @${rev.dependencies[h] ?? "?"} not pinned to @${cur}`);
	}
	if (activeAttempts(d, t, "implement").length) gaps.push("implementation in flight");
	if (t.checking) gaps.push("checks in flight");
	if (rev.pendingChecks?.length) gaps.push("incomplete checks: " + rev.pendingChecks.join(","));
	if (activeAttempts(d, t, "verify").length) gaps.push("verification in flight");
	if (activeAttempts(d, t, "design").length) gaps.push("probe design in flight");
	if (t.criteria.length === 0) gaps.push("no acceptance criteria");
	for (const c of t.criteria) {
		const s = criterionStatus(d, t, rev, c);
		for (const f of s.failures) gaps.push(`${c.id}: unresolved FAIL ${f} (by ${d.evidence[f].by})`);
		if (!s.pass) gaps.push(`${c.id}: no ${needsIndependence(t, c) ? "independent " : ""}PASS @${rev.id}`);
	}
	if (t.risk === "high") {
		const verified = t.attempts.some((id) => {
			const a = d.attempts[id];
			if (a?.purpose !== "verify" || a.status !== "SUCCEEDED" || a.revision !== rev.id ||
				a.completion?.status !== "success" || rev.authors.includes(a.worker) || t.implementors.includes(a.worker)) return false;
			const verdicts = a.completion.criteria ?? [];
			if (new Set(verdicts.map((v) => v.id)).size !== verdicts.length) return false;
			return t.criteria.every((c) => applicable(d, rev, c).some((e) =>
				e.source.attempt === a.id && e.result === "PASS" && e.by === a.worker,
			));
		});
		if (!verified) gaps.push(`high risk: no completed independent verification of ${rev.id}`);
	}
	return gaps;
}

export interface NewEvidence {
	task: string;
	criterion: string;
	result: Result;
	method: string;
	by: string;
	kind: "observed" | "assessment";
	source: Evidence["source"];
	/** Required unless derivable from source (exec/attempt). Never defaults to the candidate. */
	revision?: string;
	supersedes?: string;
	ptr?: string;
}

// ======================================================================== operations

export interface StartResult {
	event: string;
	/** Set when locks were not available; the attempt stays QUEUED. */
	busy?: { key: string; holder: string };
}

/** A prior successful final check is not a certificate for a changed project. */
function invalidateFinal(d: LedgerData): void {
	d.project.final = undefined;
	if (d.project.state === "COMPLETED") {
		d.project.state = "OPEN";
		d.project.at = undefined;
		d.project.reason = undefined;
	}
}

export const ops = {
	invalidateFinal,
	plan(d: LedgerData, plan: Plan, ctx: PlanContext): string {
		return applyPlan(d, plan, ctx).join(" ") || "no changes";
	},

	objective(d: LedgerData, text: string): string {
		d.objective = text;
		return "objective set";
	},

	/** Register an execution attempt (QUEUED). Does not acquire resources. */
	enqueue(
		d: LedgerData,
		a: { task?: string; purpose: Purpose; role: string; requiredTools?: string[]; worker?: string; brief: string; cwd: string; runtime: string; priority?: number; readOnly?: boolean; revision?: string },
	): Attempt {
		if (a.task && d.project.state !== "OPEN") throw new LedgerError("project closed; submit a plan first");
		const id = `d${++d.counters.d}`;
		let n: number | undefined;
		if (a.task) {
			const t = get(d, a.task);
			if (t.phase !== "open") throw new LedgerError(`${t.id}: is ${taskState(d, t)}; resolve first`, "state");
			if (a.purpose === "consult") throw new LedgerError("consult dispatches take no task");
			if (a.purpose === "implement") {
				if (a.readOnly) throw new LedgerError(`${a.role} is read-only; cannot implement`);
				if (activeAttempts(d, t, "implement").length) throw new LedgerError(`${t.id}: implementation already queued/running`, "busy");
				if (!hardSatisfied(d, t)) throw new LedgerError(`${t.id}: hard deps unsatisfied (${pendingHard(d, t).join(",")})`, "deps");
			}
			if (a.purpose === "verify") {
				const rev = a.revision ?? t.candidate;
				if (!rev || d.revisions[rev]?.status !== "submitted") throw new LedgerError(`${t.id}: verify needs a submitted candidate`, "state");
				if (a.worker && (t.implementors.includes(a.worker) || d.revisions[rev].authors.includes(a.worker))) {
					throw new LedgerError(`${a.worker} authored ${t.id}; use a fresh worker`, "independence");
				}
				a.revision = rev;
			}
			n = t.attempts.filter((x) => d.attempts[x]?.purpose === a.purpose).length + 1;
		}
		// Worker allocation: reuse only an idle worker of the same role.
		let worker = a.worker;
		if (worker) {
			const w = d.workers[worker];
			if (!w) throw new LedgerError(`unknown worker ${worker}`, "unknown");
			if (w.role !== a.role) throw new LedgerError(`${worker} is ${w.role}, not ${a.role}`);
			if (w.busy) throw new LedgerError(`${worker} is busy`, "busy");
		} else {
			let k = 1;
			while (d.workers[`${a.role}-${k}`]) k++;
			worker = `${a.role}-${k}`;
			d.workers[worker] = { role: a.role, busy: false, dispatches: 0 };
		}
		d.workers[worker].busy = true;
		d.workers[worker].attempt = id;
		const att: Attempt = {
			specVersion: a.task ? d.tasks[a.task].specVersion : undefined,
			id,
			task: a.task,
			n,
			purpose: a.purpose,
			worker,
			role: a.role,
			requiredTools: a.requiredTools,
			status: "QUEUED",
			runtime: a.runtime,
			priority: a.priority ?? 0,
			brief: a.brief,
			cwd: a.cwd,
			queuedAt: now(),
			revision: a.purpose === "verify" ? a.revision : undefined,
			inputs: {},
		};
		d.attempts[id] = att;
		if (a.task) d.tasks[a.task].attempts.push(id);
		return att;
	},

	/**
	 * QUEUED -> RUNNING. Revalidates readiness, pins dependency revisions and
	 * atomically acquires all locks. If a lock is held, returns `busy` and leaves
	 * the attempt queued.
	 */
	start(d: LedgerData, id: string, runtime: string, policy: LockPolicy = { strictReads: false }): StartResult {
		const a = getAttempt(d, id);
		if (a.task && d.project.state !== "OPEN") throw new LedgerError("project closed");
		if (a.status !== "QUEUED") throw new LedgerError(`${id}: start needs QUEUED, is ${a.status}`, "state");
		if (a.runtime !== runtime) throw new LedgerError(`${id}: owned by another runtime`, "owner");
		if (!inFocus(d, a.task)) return { event: id + " outside execution focus", busy: { key: "focus", holder: "root" } };
		const want: Lock[] = [];
		if (a.task) {
			const t = get(d, a.task);
			if (t.phase !== "open") throw new LedgerError(`${t.id}: is ${taskState(d, t)}`, "state");
			if (a.purpose === "implement") {
				if (!hardSatisfied(d, t)) throw new LedgerError(`${t.id}: hard deps unsatisfied (${pendingHard(d, t).join(",")})`, "deps");
				// Isolated attempts write a private worktree; they lock only at merge time.
				if (!t.isolate) for (const k of t.write.length ? t.write : [""]) want.push({ key: k, mode: "write", attempt: id });
				for (const k of new Set([...t.read, ...artifactPaths(t.hard)])) want.push({ key: k, mode: "read", attempt: id });
			} else if (a.purpose === "design") {
				// Reads the spec only: no locks.
			} else if (a.purpose === "verify") {
				if (!a.revision || d.revisions[a.revision]?.status !== "submitted") throw new LedgerError(`${id}: verified revision no longer submitted`, "stale");
				for (const k of new Set(checkScopes(t))) want.push({ key: k, mode: "guard", attempt: id });
			}
		}
		for (const l of want) {
			const checking = l.mode === "write" && checkingTask(d, l.key);
			if (checking) return { event: id + " waits for checks on " + checking.id, busy: { key: l.key, holder: checking.id } };
			const c = lockConflict(d, l, policy);
			if (c) return { event: `${id} waits for ${c.key || "<workspace>"} (${c.mode} by ${c.attempt})`, busy: { key: c.key, holder: c.attempt } };
		}
		d.locks.push(...want);
		a.status = "RUNNING";
		a.startedAt = now();
		if (a.task) {
			const t = d.tasks[a.task];
			for (const h of [...t.hard, ...t.soft, ...after(t)]) {
				const r = depRevision(d, h);
				if (r) a.inputs[h] = r;
			}
			if (a.purpose === "implement" && !t.implementors.includes(a.worker)) t.implementors.push(a.worker);
		}
		const w = d.workers[a.worker];
		if (w) w.dispatches++;
		return { event: `${id} RUNNING ${a.task ? `${a.task}/${a.purpose[0]}${a.n} ` : ""}${a.worker}` };
	},

	/**
	 * RUNNING -> SUCCEEDED|FAILED. Idempotent: a repeated or late completion (expired,
	 * cancelled, superseded, foreign runtime) is rejected without effect.
	 * Releases only this attempt's locks and worker.
	 */
	complete(
		d: LedgerData,
		id: string,
		runtime: string,
		r: { ok: boolean; error?: string; failure?: Attempt["failure"]; usage?: Usage; completion?: Completion; observed?: Attempt["observed"]; ptr?: string; session?: string; model?: string },
	): { event: string; accepted: boolean } {
		const a = d.attempts[id];
		if (!a) return { event: `${id}: unknown attempt; completion ignored`, accepted: false };
		if (a.runtime !== runtime) return { event: `${id}: completion from foreign runtime ignored`, accepted: false };
		if (a.status !== "RUNNING") return { event: `${id}: already ${a.status}; completion ignored`, accepted: false };
		a.status = r.ok ? "SUCCEEDED" : "FAILED";
		a.endedAt = now();
		a.error = r.error;
		a.failure = r.ok ? undefined : (r.failure ?? "task");
		a.usage = r.usage;
		a.completion = r.completion;
		a.observed = r.observed;
		a.ptr = r.ptr;
		a.model = r.model ?? a.model;
		releaseLocks(d, id);
		const w = d.workers[a.worker];
		if (w && w.attempt === id) {
			w.busy = false;
			w.attempt = undefined;
			if (r.session) w.session = r.session;
		}
		return { event: `${id} ${a.status}${r.error ? ` (${r.error.slice(0, 80)})` : ""}`, accepted: true };
	},

	/** A finished isolated worker no longer reads the shared workspace. */
	prepareMerge(d: LedgerData, id: string): void {
		const a = getAttempt(d, id);
		if (a.task && d.tasks[a.task].isolate && a.purpose === "implement" && a.status === "RUNNING") {
			d.locks = d.locks.filter((l) => l.attempt !== id || l.mode !== "read");
		}
	},

	/** Claim the shared paths atomically just before applying an isolated patch. */
	reserveMerge(d: LedgerData, id: string, strictReads: boolean): string {
		const a = getAttempt(d, id);
		const t = a.task && d.tasks[a.task];
		if (!t || !t.isolate || t.phase !== "open" || a.status !== "RUNNING" || a.stale || d.project.state !== "OPEN") {
			throw new LedgerError("integration cancelled", "stale");
		}
		// Reacquire read locks released when the private worker stopped.
		for (const key of new Set([...t.read, ...artifactPaths(t.hard)])) {
			const read: Lock = { key, mode: "read", attempt: id };
			if (lockConflict(d, read, { strictReads })) throw new LedgerError("input busy", "busy");
			d.locks.push(read);
		}
		for (const key of t.write.length ? t.write : [""]) {
			const lock: Lock = { key, mode: "write", attempt: id };
			if (checkingTask(d, key) || lockConflict(d, lock, { strictReads })) throw new LedgerError("workspace busy", "busy");
			d.locks.push(lock);
		}
		return id + " integrating";
	},

	/** Cancel a queued/running attempt (no subprocess is needed for queued ones). */
	cancelAttempt(d: LedgerData, id: string, reason: string, status: "CANCELLED" | "SUPERSEDED" | "EXPIRED" = "CANCELLED"): string {
		const a = getAttempt(d, id);
		if (!ACTIVE_ATTEMPT.includes(a.status)) return `${id} already ${a.status}`;
		a.status = status;
		a.endedAt = now();
		a.error = reason;
		a.failure = status === "EXPIRED" ? "orphaned" : status === "SUPERSEDED" ? "stale" : "cancelled";
		releaseLocks(d, id);
		const w = d.workers[a.worker];
		if (w && w.attempt === id) {
			w.busy = false;
			w.attempt = undefined;
		}
		return `${id} ${status}: ${reason}`;
	},

	/**
	 * Create an immutable candidate revision. Worker submissions must come from the
	 * attempt that just succeeded and owns the task's implementation; root-authored
	 * resubmissions (attempt undefined) add "root" as an author/implementor.
	 */
	submit(
		d: LedgerData,
		s: { task: string; attempt?: string; outputs: string; outputCount: number; outputPaths?: string[]; inputs: string; changed: string[]; outOfScope?: string[]; cwd: string; author?: string; reason?: string },
	): Revision {
		const t = get(d, s.task);
		if (t.phase !== "open") throw new LedgerError(`${t.id}: is ${taskState(d, t)}; cannot submit`, "state");
		let authors: string[];
		let deps: Record<string, string>;
		if (s.attempt) {
			const a = getAttempt(d, s.attempt);
			if (a.task !== t.id || a.purpose !== "implement") throw new LedgerError(`${s.attempt} is not an implementation of ${t.id}`, "owner");
			if (a.status !== "SUCCEEDED") throw new LedgerError(`${s.attempt} is ${a.status}; cannot submit`, "state");
			if (a.stale) throw new LedgerError(`${s.attempt} is stale (${a.stale}); cannot submit`, "stale");
			if (a.revision) throw new LedgerError(`${s.attempt} already submitted ${a.revision}`, "duplicate");
			const newer = t.attempts.map((x) => d.attempts[x]).find((o) => o.purpose === "implement" && o.n! > a.n!);
			if (newer) throw new LedgerError(`${s.attempt} superseded by ${newer.id}`, "stale");
			authors = [a.worker];
			deps = a.inputs;
		} else {
			const by = s.author ?? "root";
			const prev = t.candidate ? d.revisions[t.candidate] : t.revisions.length ? d.revisions[t.revisions.at(-1)!] : undefined;
			authors = [...new Set([...(prev?.authors ?? []), by])];
			deps = Object.fromEntries([...t.hard, ...t.soft, ...after(t)].flatMap((h) => (depRevision(d, h) ? [[h, depRevision(d, h)!]] : [])));
			if (!t.implementors.includes(by)) t.implementors.push(by);
			if (activeAttempts(d, t, "implement").length) throw new LedgerError(`${t.id}: implementation in flight; cannot resubmit`, "busy");
		}
		const n = t.revisions.length + 1;
		const rev: Revision = {
			id: `${t.id}@r${n}`,
			task: t.id,
			n,
			attempt: s.attempt,
			authors,
			outputs: s.outputs,
			outputCount: s.outputCount,
			outputPaths: s.outputPaths,
			inputs: s.inputs,
			dependencies: deps,
			contractVersion: t.contractVersion,
			specVersion: t.specVersion,
			identity: identity({ outputs: s.outputs, inputs: s.inputs, deps, contract: t.contractVersion, spec: t.specVersion }),
			status: "submitted",
			cwd: s.cwd,
			changed: s.changed,
			outOfScope: s.outOfScope ?? [],
			reason: s.reason,
			createdAt: now(),
		};
		if (t.candidate) rejectCandidate(d, t, "replacement revision", "superseded");
		d.revisions[rev.id] = rev;
		t.revisions.push(rev.id);
		t.candidate = rev.id;
		if (s.attempt) d.attempts[s.attempt].revision = rev.id;
		log(t, `submitted ${rev.id}${s.attempt ? "" : ` by ${authors.at(-1)}`}`);
		return rev;
	},

	execution(d: LedgerData, x: Omit<Execution, "id" | "at">): Execution {
		const ex: Execution = { ...x, id: `x${++d.counters.x}`, at: now() };
		d.executions[ex.id] = ex;
		return ex;
	},

	/** Withdraw prior passes before a rerun, even if the process dies mid-suite. */
	beginChecks(d: LedgerData, rev: Revision, criteria: string[]): void {
		const t = get(d, rev.task);
		t.checking = (t.checking ?? 0) + 1;
		rev.pendingChecks = [...new Set([...(rev.pendingChecks ?? []), ...criteria])];
		for (const e of Object.values(d.evidence)) {
			if (e.revision === rev.id && e.kind === "observed" && e.result === "PASS" && e.status === "active" && criteria.includes(e.criterion)) {
				e.status = "superseded";
				e.resolution = "rechecking";
			}
		}
	},

	/** A successful recheck of identical bytes preserves the original pins.
	 * A failed observation withdraws publication immediately in evidence(). */
	endChecks(d: LedgerData, rev: Revision, completed: string[]): void {
		const t = get(d, rev.task);
		const n = (t.checking ?? 1) - 1;
		t.checking = n > 0 ? n : undefined;
		const pending = rev.pendingChecks?.filter((c) => !completed.includes(c));
		rev.pendingChecks = pending?.length ? pending : undefined;
		if (rev.pendingChecks && Object.values(d.published).some((p) => p.revision === rev.id)) {
			unpublish(d, t.id, rev.id);
			invalidateConsumers(d, t.id, "interrupted checks on " + rev.id);
		}
	},

	/** Record evidence with established provenance and revision applicability. */
	evidence(d: LedgerData, e: NewEvidence): Evidence {
		const t = get(d, e.task);
		const c = criterion(t, e.criterion);
		if (!RESULTS.includes(e.result)) throw new LedgerError(`bad result ${e.result}`);
		let revision = e.revision;
		if (e.kind === "observed") {
			const x = e.source.exec ? d.executions[e.source.exec] : undefined;
			if (!x) throw new LedgerError("observed evidence needs a recorded execution", "provenance");
			if (e.by !== "runtime") throw new LedgerError("observed evidence is produced by the runtime", "provenance");
			if (x.revision === undefined) throw new LedgerError(`${x.id} is not bound to a revision`, "provenance");
			if (revision && revision !== x.revision) throw new LedgerError(`${x.id} ran against ${x.revision}, not ${revision}`, "provenance");
			revision = x.revision;
			const expect: Result = x.exitCode === 0 && !x.timedOut ? "PASS" : "FAIL";
			if (e.result !== expect) throw new LedgerError(`${x.id} exit ${x.exitCode} contradicts ${e.result}`, "provenance");
		} else if (e.by === "root") {
			if (!e.source.root) throw new LedgerError("root evidence needs root source", "provenance");
			if (!revision) throw new LedgerError("root evidence needs an explicit, verified revision", "provenance");
		} else {
			const a = e.source.attempt ? d.attempts[e.source.attempt] : undefined;
			if (!a) throw new LedgerError(`evidence by ${e.by} needs a registered dispatch`, "provenance");
			if (a.worker !== e.by) throw new LedgerError(`${a.id} was run by ${a.worker}, not ${e.by}`, "provenance");
			if (a.task !== t.id) throw new LedgerError(`${a.id} did not serve ${t.id}`, "provenance");
			if (a.status !== "SUCCEEDED") throw new LedgerError(`${a.id} is ${a.status}; its results are not evidence`, "provenance");
			const bound = a.revision;
			if (!bound) throw new LedgerError(`${a.id} has no bound revision`, "provenance");
			if (revision && revision !== bound) throw new LedgerError(`${a.id} examined ${bound}, not ${revision}`, "provenance");
			revision = bound;
		}
		const rev = d.revisions[revision!];
		if (!rev || rev.task !== t.id) throw new LedgerError(`unknown revision ${revision} for ${t.id}`, "unknown");
		const ev: Evidence = {
			id: `${t.id}.e${++d.counters.e}`,
			task: t.id,
			criterion: c.id,
			criterionVersion: c.version,
			revision: rev.id,
			result: e.result,
			method: e.method,
			by: e.by,
			kind: e.kind,
			source: e.source,
			status: "active",
			ptr: e.ptr,
			at: now(),
		};
		// Explicit supersession, or implicit: same producer + same method on the same revision.
		const prior = Object.values(d.evidence).filter(
			(o) => o.status === "active" && o.task === t.id && o.criterion === c.id && o.revision === rev.id && (e.supersedes ? o.id === e.supersedes : o.by === e.by && o.method === e.method),
		);
		if (e.supersedes && prior.length === 0) throw new LedgerError(`${e.supersedes}: not active evidence for ${t.id}/${c.id}@${rev.id}`);
		for (const o of prior) {
			o.status = "superseded";
			o.supersededBy = ev.id;
		}
		d.evidence[ev.id] = ev;
		if (ev.result === "FAIL" && t.candidate === rev.id) {
			unpublish(d, t.id, rev.id);
			invalidateConsumers(d, t.id, "failed evidence on " + rev.id);
		}
		return ev;
	},

	/** Root resolution of contradictory/failing evidence (kept in history). */
	resolveEvidence(d: LedgerData, id: string, reason: string): string {
		const e = d.evidence[id];
		if (!e) throw new LedgerError(`unknown evidence ${id}`, "unknown");
		if (e.status !== "active") throw new LedgerError(`${id} is ${e.status}`);
		if (!reason.trim()) throw new LedgerError("resolution needs a reason");
		if (e.result === "PASS" && d.tasks[e.task]?.accepted?.revision === e.revision) {
			throw new LedgerError(`${e.task}: reopen the accepted task before dismissing a PASS`, "state");
		}
		e.status = "resolved";
		e.resolution = reason;
		return `${id} resolved: ${reason}`;
	},

	/** Acceptance; enforces every gap. Returns running attempts to restart (invalidation). */
	accept(d: LedgerData, id: string, revision?: string): { event: string; restart: string[] } {
		const t = get(d, id);
		if (t.phase !== "open") throw new LedgerError(`${id}: is ${taskState(d, t)}; cannot accept`, "state");
		const gaps = acceptanceGaps(d, t, revision);
		if (gaps.length) throw new LedgerError(`${id}: not acceptable: ${gaps.join("; ")}`, "gaps");
		const rev = d.revisions[revision ?? t.candidate!];
		const used = t.criteria.map((c) => criterionStatus(d, t, rev, c).pass!);
		const prevAccepted = Object.values(d.revisions).find((r) => r.task === id && r.status === "accepted");
		if (prevAccepted) prevAccepted.status = "superseded";
		rev.status = "accepted";
		t.phase = "done";
		t.accepted = { revision: rev.id, evidence: used, at: now() };
		t.candidate = undefined;
		t.retries = 0;
		for (const p of t.publish) if (hasArtifact(t, rev, p)) d.published[`${id}:${p}`] = { revision: rev.id, at: now() };
		log(t, `accepted ${rev.id}`);
		// Consumers pinned to a published (pre-acceptance) revision with identical outputs stay valid.
		const restart = invalidateConsumers(d, id, `${id} accepted ${rev.id}`);
		return { event: `${id} DONE @${rev.id} [${used.join(",")}]`, restart };
	},

	/** Early publication of declared artifacts from the current candidate. */
	publish(d: LedgerData, id: string, paths?: string[]): string {
		const t = get(d, id);
		const rev = t.candidate ? d.revisions[t.candidate] : undefined;
		if (t.phase !== "open" || t.checking || !rev || rev.pendingChecks?.length || rev.status !== "submitted") throw new LedgerError(`${id}: no submitted candidate to publish`, "state");
		const fails = t.criteria.flatMap((c) => criterionStatus(d, t, rev, c).failures);
		if (fails.length) throw new LedgerError(`${id}: candidate has unresolved failures ${fails.join(",")}`, "gaps");
		if (t.criteria.some((c) => c.check && !criterionStatus(d, t, rev, c).pass)) throw new LedgerError(id + ": declared checks have not passed", "gaps");
		const list = paths ?? t.publish;
		if (!list.length) throw new LedgerError(`${id}: nothing to publish`);
		for (const p of list) {
			if (!hasArtifact(t, rev, p)) throw new LedgerError(id + ": missing or out-of-scope artifact " + p);
		}
		for (const p of list) {
			const key = `${id}:${p}`;
			const prev = d.published[key];
			d.published[key] = { revision: rev.id, at: now() };
			if (prev && prev.revision !== rev.id) invalidateConsumers(d, id, `${key} republished @${rev.id}`);
		}
		return `${id} published ${list.join(",")} @${rev.id}`;
	},

	/**
	 * Register probes for the current task spec, inputs and criterion version. Only
	 * model-judged criteria take probes (a declared check already decides its
	 * criterion); authors of the task cannot add them; duplicates are skipped.
	 */
	addProbes(d: LedgerData, id: string, list: { criterion: string; command: string; decides?: boolean }[], s: { by: string; source: Probe["source"]; inputs?: string }): Probe[] {
		const t = get(d, id);
		if (t.implementors.includes(s.by)) throw new LedgerError(`${s.by} implemented ${id}; its probes are not independent`, "independence");
		const out: Probe[] = [];
		t.probes ??= [];
		for (const x of list) {
			const c = t.criteria.find((y) => y.id === x.criterion);
			const command = x.command?.trim();
			if (!c || c.check || !command) continue;
			const existing = activeProbes(t).filter((p) => p.inputs === (s.inputs ?? "") && p.criterion === c.id);
			if (existing.length >= 12 || existing.some((p) => p.command === command)) continue;
			const p: Probe = { specVersion: t.specVersion, inputs: s.inputs ?? "", id: `p${++d.counters.e}`, criterion: c.id, criterionVersion: c.version, command, decides: s.source === "design" && !!x.decides, by: s.by, source: s.source, at: now() };
			t.probes.push(p);
			out.push(p);
		}
		if (out.length) log(t, `+${out.length} ${s.source} probes by ${s.by}`);
		return out;
	},

	/** Re-pin the waiting candidate to staged deps that have since been accepted. */
	repin(d: LedgerData, id: string): Revision | undefined {
		const t = get(d, id);
		const rev = t.candidate ? d.revisions[t.candidate] : undefined;
		if (t.phase !== "open" || !rev || rev.status !== "submitted") return undefined;
		if (pendingAfter(d, t).length || !unpinnedAfter(d, t, rev).length) return undefined;
		if (activeAttempts(d, t, "implement").length) return undefined;
		return repinRevision(d, t, rev, `staged deps accepted: ${after(t).map((h) => `${h}@${depRevision(d, h)}`).join(",")}`);
	},

	/**
	 * An accepted task's outputs no longer match its accepted revision (an edit
	 * after acceptance). Its acceptance no longer describes the code: supersede
	 * it and submit the current files as a new candidate authored by `author`,
	 * so checks and independent verification run again before completion.
	 */
	amendAccepted(d: LedgerData, id: string, s: { outputs: string; outputCount: number; outputPaths?: string[]; changed: string[]; author: string; reason: string }): { revision: Revision; restart: string[] } {
		const t = get(d, id);
		if (t.phase !== "done" || !t.accepted) throw new LedgerError(`${id}: not accepted`, "state");
		invalidateFinal(d);
		const acc = d.revisions[t.accepted.revision];
		acc.status = "superseded";
		acc.reason = s.reason;
		unpublish(d, id, acc.id);
		t.accepted = undefined;
		t.phase = "open";
		t.retries = 0;
		log(t, `acceptance of ${acc.id} withdrawn: ${s.reason}`);
		const restart = invalidateConsumers(d, id, `${id} changed after acceptance`);
		const deps = Object.fromEntries([...t.hard, ...t.soft, ...after(t)].flatMap((h) => (depRevision(d, h) ? [[h, depRevision(d, h)!]] : [])));
		const n = t.revisions.length + 1;
		const rev: Revision = {
			id: `${t.id}@r${n}`,
			task: t.id,
			n,
			authors: [...new Set([...acc.authors, s.author])],
			outputs: s.outputs,
			outputCount: s.outputCount,
			outputPaths: s.outputPaths,
			inputs: acc.inputs,
			dependencies: deps,
			contractVersion: t.contractVersion,
			specVersion: t.specVersion,
			identity: identity({ outputs: s.outputs, inputs: acc.inputs, deps, contract: t.contractVersion, spec: t.specVersion }),
			status: "submitted",
			cwd: acc.cwd,
			changed: s.changed,
			outOfScope: [],
			reason: s.reason,
			createdAt: now(),
		};
		if (!t.implementors.includes(s.author)) t.implementors.push(s.author);
		d.revisions[rev.id] = rev;
		t.revisions.push(rev.id);
		t.candidate = rev.id;
		log(t, `submitted ${rev.id} by ${s.author}`);
		return { revision: rev, restart };
	},

	/** Retain the failure brief until the scheduler can actually admit the retry. */
	deferRework(d: LedgerData, id: string, pending: NonNullable<Task["pendingRework"]>): void {
		const t = get(d, id);
		if (t.phase !== "open" || t.pendingRework || activeAttempts(d, t, "implement").length) return;
		if (t.candidate) rejectCandidate(d, t, "automatic rework");
		t.pendingRework = pending;
		log(t, "rework requested");
	},

	/** Root rejects the current candidate (e.g. before a retry). */
	rejectCandidate(d: LedgerData, id: string, reason: string): string {
		const t = get(d, id);
		const c = t.candidate;
		if (!c) return `${id}: no candidate`;
		rejectCandidate(d, t, reason);
		t.retries = 0;
		return `${id} candidate ${c} rejected`;
	},

	/** Explicit reopen with explanation: invalidates acceptance and transitive consumers. */
	reopen(d: LedgerData, id: string, reason: string): { event: string; restart: string[] } {
		const t = get(d, id);
		if (!reason.trim()) throw new LedgerError("reopen needs a reason");
		if (d.project.state === "FAILED" || d.project.state === "CANCELLED") throw new LedgerError("submit a plan to reopen the project", "state");
		if (t.phase === "cancelled") throw new LedgerError(`${id}: cancelled; plan a new task`, "state");
		invalidateFinal(d);
		const was = taskState(d, t);
		if (t.accepted) {
			const acc = d.revisions[t.accepted.revision];
			if (acc) {
				acc.status = "rejected";
				acc.reason = reason;
			}
			unpublish(d, id, t.accepted.revision);
			t.accepted = undefined;
		}
		if (t.candidate && d.revisions[t.candidate]?.status === "submitted") {
			d.revisions[t.candidate].status = "rejected";
			d.revisions[t.candidate].reason = reason;
			unpublish(d, id, t.candidate);
			t.candidate = undefined;
		}
		t.phase = "open";
		t.blocker = undefined;
		t.inputRestarts = 0;
		t.retries = 0;
		t.pendingRework = undefined;
		t.note = reason;
		log(t, `reopened from ${was}: ${reason}`);
		const restart = invalidateConsumers(d, id, `${id} reopened`);
		return { event: `${id} reopened (${reason})`, restart };
	},

	/** Atomically cancel a task and its active attempts. Returns attempt ids to abort. */
	cancel(d: LedgerData, id: string, reason: string): { events: string[]; abort: string[] } {
		const t = get(d, id);
		if (t.phase === "cancelled") return { events: [`${id} already cancelled`], abort: [] };
		if (t.phase === "done") throw new LedgerError(`${id}: DONE; reopen before cancelling`, "state");
		const abort: string[] = [];
		const events: string[] = [];
		for (const a of activeAttempts(d, t)) {
			if (a.status === "RUNNING") abort.push(a.id);
			events.push(ops.cancelAttempt(d, a.id, `task cancelled: ${reason}`));
		}
		if (t.candidate && d.revisions[t.candidate]?.status === "submitted") rejectCandidate(d, t, `cancelled: ${reason}`);
		t.phase = "cancelled";
		t.pendingRework = undefined;
		t.checking = undefined;
		t.note = reason;
		log(t, `cancelled: ${reason}`);
		// Consumers pinned to anything this task published lose their basis.
		invalidateConsumers(d, id, `${id} cancelled`);
		events.push(`${id} CANCELLED${t.required ? " (required: project cannot complete until re-planned)" : ""}`);
		return { events, abort };
	},

	block(d: LedgerData, id: string, reason: string): string {
		const t = get(d, id);
		if (t.phase === "done" || t.phase === "cancelled") throw new LedgerError(`${id}: is ${taskState(d, t)}`, "state");
		for (const a of activeAttempts(d, t)) ops.cancelAttempt(d, a.id, reason);
		t.phase = "blocked";
		t.takeover = undefined;
		t.blocker = reason;
		if (t.candidate) unpublish(d, id, t.candidate);
		invalidateConsumers(d, id, reason);
		log(t, `blocked: ${reason}`);
		return `${id} BLOCKED: ${reason}`;
	},

	fail(d: LedgerData, id: string, reason: string): string {
		const t = get(d, id);
		if (t.phase !== "open") return `${id} is ${taskState(d, t)}`;
		t.phase = "failed";
		t.note = reason;
		if (t.candidate) unpublish(d, id, t.candidate);
		invalidateConsumers(d, id, reason);
		log(t, `failed: ${reason}`);
		return `${id} FAILED: ${reason}`;
	},

	/** Root decision to resume a blocked/failed task (fresh retry budget). */
	resume(d: LedgerData, id: string, note?: string): string {
		const t = get(d, id);
		if (t.phase !== "blocked" && t.phase !== "failed") throw new LedgerError(`${id}: is ${taskState(d, t)}; nothing to resume`, "state");
		t.phase = "open";
		t.blocker = undefined;
		t.takeover = undefined;
		t.inputRestarts = 0;
		t.retries = 0;
		if (note) t.note = note;
		log(t, `resumed${note ? `: ${note}` : ""}`);
		return `${id} resumed -> ${taskState(d, t)}`;
	},

	/** Restore an earlier revision as candidate after validating current applicability. */
	rollback(d: LedgerData, id: string, revision: string, currentOutputs: string): string {
		const t = get(d, id);
		const rev = d.revisions[revision];
		if (!rev || rev.task !== id) throw new LedgerError(`unknown revision ${revision} for ${id}`, "unknown");
		if (t.phase === "done" || t.phase === "cancelled") throw new LedgerError(`${id}: is ${taskState(d, t)}`, "state");
		if (activeAttempts(d, t, "implement").length) throw new LedgerError(`${id}: implementation in flight`, "busy");
		if (rev.outputs !== currentOutputs) throw new LedgerError(`${revision}: workspace outputs differ (${short(currentOutputs)} vs ${short(rev.outputs)}); restore files first`, "stale");
		if (rev.specVersion !== t.specVersion) throw new LedgerError(`${revision}: built for spec v${rev.specVersion}`, "stale");
		for (const h of pinnedDeps(t)) if (!pinValid(d, h, rev.dependencies[h])) throw new LedgerError(`${revision}: dependency ${h} changed`, "stale");
		if (t.candidate && t.candidate !== revision) rejectCandidate(d, t, "rollback", "superseded");
		rev.status = "submitted";
		t.pendingRework = undefined;
		t.candidate = rev.id;
		log(t, `rolled back to ${rev.id}`);
		return `${id} candidate <- ${rev.id}`;
	},

	/** Mark a stale running attempt's task for re-execution after cancellation. */
	markStale(d: LedgerData, attempt: string, reason: string): string {
		const a = getAttempt(d, attempt);
		a.stale = reason;
		return `${attempt} stale: ${reason}`;
	},

	/**
	 * Recover after restart: attempts RUNNING under another runtime are orphaned
	 * (EXPIRED, locks released, no retry budget consumed); QUEUED attempts are
	 * adopted by this runtime; interrupted checks are cleared.
	 */
	recover(d: LedgerData, runtime: string): string[] {
		const out: string[] = [];
		for (const a of Object.values(d.attempts)) {
			if (a.runtime === runtime) continue;
			if (a.status === "RUNNING") out.push(ops.cancelAttempt(d, a.id, "orphaned by restart", "EXPIRED"));
			else if (a.status === "QUEUED") {
				a.runtime = runtime;
				out.push(`${a.id} adopted`);
			}
		}
		// Locks whose attempt is no longer active.
		const before = d.locks.length;
		d.locks = d.locks.filter((l) => ACTIVE_ATTEMPT.includes(d.attempts[l.attempt]?.status as AttemptStatus));
		if (d.locks.length !== before) out.push(`released ${before - d.locks.length} orphan locks`);
		for (const w of Object.values(d.workers)) {
			if (w.busy && !(w.attempt && ACTIVE_ATTEMPT.includes(d.attempts[w.attempt]?.status as AttemptStatus))) {
				w.busy = false;
				w.attempt = undefined;
			}
		}
		for (const t of Object.values(d.tasks)) {
			if (t.checking) {
				t.checking = undefined;
				out.push(`${t.id} checks interrupted`);
			}
		}
		return out;
	},

	/** Repair references from older ledgers only after restoring manifest paths. */
	reconcileArtifacts(d: LedgerData): void {
		const producers = new Set<string>();
		for (const [dep, pub] of Object.entries(d.published)) {
			if (depRevision(d, dep) !== pub.revision) delete d.published[dep];
			producers.add(depTask(dep));
		}
		for (const t of Object.values(d.tasks)) {
			for (const dep of [...t.hard, ...after(t)]) if (depPath(dep) !== undefined) producers.add(depTask(dep));
		}
		for (const id of producers) invalidateConsumers(d, id, id + " artifact unavailable after recovery");
		if (d.project.state === "COMPLETED" && projectGaps(d).length) invalidateFinal(d);
	},

	/** Project terminal transition. COMPLETED requires every required task DONE and final checks passing. */
	finish(d: LedgerData, outcome: ProjectState, reason?: string): string {
		if (d.project.state === "FAILED" || d.project.state === "CANCELLED") {
			if (outcome === d.project.state) return "project " + outcome + ": " + d.project.reason;
			throw new LedgerError("project " + d.project.state + "; submit a plan to reopen", "state");
		}
		if (outcome === "OPEN") throw new LedgerError("use plan to reopen a project");
		if (outcome === "COMPLETED") {
			const gaps = projectGaps(d);
			if (gaps.length) throw new LedgerError(`project incomplete: ${gaps.join("; ")}`, "gaps");
		} else if (!reason?.trim()) throw new LedgerError(`${outcome} needs a reason`);
		if (outcome === "CANCELLED") for (const t of Object.values(d.tasks)) if (t.phase !== "done" && t.phase !== "cancelled") ops.cancel(d, t.id, reason!);
		if (outcome !== "COMPLETED") {
			for (const a of Object.values(d.attempts)) if (ACTIVE_ATTEMPT.includes(a.status)) ops.cancelAttempt(d, a.id, reason!);
		}
		d.project.execution = undefined;
		d.project.state = outcome;
		d.project.reason = reason;
		d.project.at = now();
		return `project ${outcome}${reason ? `: ${reason}` : ""}`;
	},
};

/** Unresolved requirements for successful project completion. */
export function projectGaps(d: LedgerData): string[] {
	const gaps: string[] = [];
	for (const t of Object.values(d.tasks)) {
		if (t.checking) gaps.push(`${t.id} checks in flight`);
		if (t.phase === "done") {
			if (!t.accepted) gaps.push(`${t.id} missing acceptance`);
			else for (const gap of acceptanceGaps(d, t, t.accepted.revision)) gaps.push(`${t.id} ${gap}`);
			continue;
		}
		if (!t.required) continue;
		gaps.push(`${t.id} ${taskState(d, t)}${t.phase === "cancelled" ? " (required; use plan.retire with a reason)" : ""}`);
	}
	if (Object.values(d.attempts).some((a) => ACTIVE_ATTEMPT.includes(a.status))) gaps.push("attempts queued or running");
	if (d.project.checks.length) {
		const fin = d.project.final;
		if (!fin || fin.executions.length !== d.project.checks.length) gaps.push("final checks not run");
		else {
			for (const [i, check] of d.project.checks.entries()) {
				const x = d.executions[fin.executions[i]];
				const command = check.check ?? check.text;
				if (!x || x.task || x.command !== command || x.exitCode !== 0 || x.timedOut) gaps.push(`final check failed: ${command}`);
			}
		}
	}
	return gaps;
}

// ======================================================================== formatting

export function formatTask(d: LedgerData, t: Task, verbose = false): string {
	const s = taskState(d, t);
	const deps = `${t.hard.length ? ` hard:${t.hard.join(",")}` : ""}${after(t).length ? ` after:${after(t).join(",")}` : ""}`;
	const active = activeAttempts(d, t)[0];
	const owner = active ? ` @${active.worker}` : "";
	const rev = t.accepted?.revision ?? t.candidate;
	const extra = t.blocker ? ` blocker:${t.blocker}` : t.note && (s === "FAILED" || s === "CANCELLED") ? ` note:${t.note}` : "";
	let line = `${t.id} ${s}${rev ? ` ${rev}` : ""} ${t.risk}${t.required ? "" : " opt"}${owner}${deps}${extra} | ${t.goal}`;
	if (!verbose) return line;
	const r = rev ? d.revisions[rev] : undefined;
	for (const c of t.criteria) {
		const cs = criterionStatus(d, t, r, c);
		line += `\n  ${c.id}${c.kind ? `(${c.kind})` : ""} v${c.version} ${cs.result}${cs.pass ? ` ${cs.pass}` : ""}${cs.failures.length ? ` fail:${cs.failures.join(",")}` : ""} ${c.text}${c.check ? ` [check: ${c.check}]` : ""}`;
	}
	if (r) line += `\n  ${r.id} ${r.status} by ${r.authors.join("+")} out:${short(r.outputs)} (${r.outputCount} files) changed:${r.changed.slice(0, 12).join(",") || "-"}${r.outOfScope.length ? ` OUT-OF-SCOPE:${r.outOfScope.join(",")}` : ""}`;
	if (t.write.length) line += `\n  write: ${t.write.map((w) => w || "<workspace>").join(",")}`;
	const why = explainBlocked(d, t);
	if (why.length && s !== "DONE") line += `\n  waiting: ${why.join("; ")}`;
	if (s === "SUBMITTED" || s === "VERIFYING") {
		const gaps = acceptanceGaps(d, t);
		line += `\n  ${gaps.length ? `gaps: ${gaps.join("; ")}` : "acceptable"}`;
	}
	const atts = t.attempts.map((id) => d.attempts[id]).slice(-4);
	for (const a of atts) {
		line += `\n  ${a.id} ${a.purpose[0]}${a.n} ${a.worker} ${a.status}${a.error ? ` (${a.error.slice(0, 100)})` : ""}${a.completion ? ` "${a.completion.summary.slice(0, 120)}"` : ""}${a.ptr ? ` log:${a.ptr}` : ""}`;
	}
	return line;
}

export function summary(d: LedgerData): string {
	const counts = new Map<TaskState, number>();
	for (const t of Object.values(d.tasks)) {
		const s = taskState(d, t);
		counts.set(s, (counts.get(s) ?? 0) + 1);
	}
	return TASK_STATES.filter((s) => counts.get(s)).map((s) => `${s}:${counts.get(s)}`).join(" ") || "empty";
}

// ======================================================================== validation & migration

/** Structural validation; throws a description of the first problems found. */
export function validate(d: unknown): asserts d is LedgerData {
	const errs: string[] = [];
	const o = d as Record<string, any>;
	if (!o || typeof o !== "object") throw new LedgerError("ledger is not an object", "corrupt");
	if (o.owner !== undefined && (!Number.isSafeInteger(o.owner?.pid) || o.owner.pid <= 0 || typeof o.owner.runtime !== "string")) errs.push("invalid runtime owner");
	if (o.version !== SCHEMA_VERSION) errs.push(`version ${o.version}`);
	for (const k of ["tasks", "attempts", "revisions", "evidence", "executions", "workers", "published", "counters", "project"]) {
		if (!o[k] || typeof o[k] !== "object") errs.push(`missing ${k}`);
	}
	if (!Array.isArray(o.locks)) errs.push("locks not array");
	if (typeof o.seq !== "number") errs.push("seq not number");
	if (!errs.length) {
		const execution = o.project.execution;
		if (execution !== undefined && (!Array.isArray(execution?.focus) || execution.focus.some((id: unknown) => typeof id !== "string" || !o.tasks[id]))) {
			errs.push("invalid execution focus");
		}
		for (const [id, t] of Object.entries<any>(o.tasks)) {
			if (t.id !== id || !PHASES.includes(t.phase) || !Array.isArray(t.criteria) || !Array.isArray(t.attempts) || !Array.isArray(t.hard)) errs.push(`task ${id} malformed`);
			for (const a of t.attempts ?? []) if (!o.attempts[a]) errs.push(`task ${id} references missing attempt ${a}`);
			for (const r of t.revisions ?? []) if (!o.revisions[r]) errs.push(`task ${id} references missing revision ${r}`);
			if (t.candidate && !o.revisions[t.candidate]) errs.push(`task ${id} candidate missing`);
		}
		for (const [id, a] of Object.entries<any>(o.attempts)) if (a.id !== id || !ATTEMPT_STATUSES.includes(a.status)) errs.push(`attempt ${id} malformed`);
		for (const [id, e] of Object.entries<any>(o.evidence)) if (e.id !== id || !o.revisions[e.revision]) errs.push(`evidence ${id} malformed`);
	}
	if (errs.length) throw new LedgerError(`invalid ledger: ${errs.slice(0, 5).join("; ")}`, "corrupt");
}

/** Migrate a v1 ledger (mutable candidate, index criteria) to v2. */
export function migrateV1(v1: any): LedgerData {
	const d = emptyLedger();
	d.objective = v1.objective;
	d.seq = v1.seq ?? 0;
	for (const [id, w] of Object.entries<any>(v1.workers ?? {})) d.workers[id] = { role: w.role, session: w.session, busy: false, dispatches: w.dispatches ?? 0 };
	for (const t1 of Object.values<any>(v1.tasks ?? {})) {
		const phase: Phase = t1.state === "DONE" ? "done" : t1.state === "CANCELLED" ? "cancelled" : t1.state === "BLOCKED" ? "blocked" : t1.state === "FAILED" ? "failed" : "open";
		const t: Task = {
			id: t1.id,
			goal: t1.goal,
			required: t1.required ?? true,
			risk: t1.risk ?? "routine",
			priority: 0,
			criteria: (t1.acceptance ?? []).map((text: string, i: number) => ({ id: `c${i + 1}`, text, version: 1 })),
			specVersion: 1,
			contractVersion: "1",
			hard: t1.hard ?? [],
			soft: t1.soft ?? [],
			write: (t1.write ?? []).map((w: string) => w.replace(/^@/, "").replace(/^\.\//, "").replace(/\/+$/, "")),
			read: [],
			publish: [],
			phase,
			blocker: t1.blocker,
			note: t1.next,
			attempts: [],
			revisions: [],
			implementors: t1.implementors ?? [],
			retries: 0,
			history: [{ at: now(), event: `migrated from v1 (${t1.state})` }],
			createdAt: now(),
		};
		d.tasks[t.id] = t;
		const c1 = t1.candidate;
		if (c1) {
			const rev: Revision = {
				id: `${t.id}@r1`,
				task: t.id,
				n: 1,
				authors: [c1.by],
				outputs: `legacy:${c1.snapshot}`,
				outputCount: 0,
				inputs: "",
				dependencies: {},
				contractVersion: "1",
				specVersion: 1,
				identity: identity({ legacy: c1.snapshot }),
				status: phase === "done" ? "accepted" : t1.state === "SUBMITTED" || t1.state === "VERIFYING" ? "submitted" : "superseded",
				cwd: c1.cwd ?? "",
				changed: [],
				outOfScope: [],
				reason: "migrated v1 candidate (legacy snapshot identity; re-verify before acceptance)",
				createdAt: c1.at ?? now(),
			};
			d.revisions[rev.id] = rev;
			t.revisions.push(rev.id);
			if (rev.status === "submitted") t.candidate = rev.id;
			for (const e1 of t1.evidence ?? []) {
				if (e1.snapshot !== c1.snapshot) continue; // stale in v1 too
				const id = `${t.id}.e${++d.counters.e}`;
				d.evidence[id] = {
					id,
					task: t.id,
					criterion: `c${e1.criterion + 1}`,
					criterionVersion: 1,
					revision: rev.id,
					result: e1.result,
					method: e1.method,
					by: e1.by,
					kind: "assessment",
					// v1 provenance cannot be established; kept for history, not counted.
					source: {},
					status: phase === "done" ? "active" : "superseded",
					ptr: e1.ptr,
					at: e1.at ?? now(),
				};
			}
			if (phase === "done") {
				t.accepted = { revision: rev.id, evidence: (t1.accepted?.evidence ?? []).map(() => "legacy"), at: t1.accepted?.at ?? now() };
			}
		}
	}
	d.notices.push(`migrated from schema v1 (${Object.keys(d.tasks).length} tasks); submitted v1 candidates need re-verification`);
	return d;
}

// ======================================================================== persistence

export interface JournalEvent {
	id: string;
	seq: number;
	at: string;
	runtime: string;
	type: string;
	text: string;
}

const JOURNAL_MAX = 4 * 1024 * 1024;
const LOCK_WAIT_MS = 10_000;

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** File-backed ledger: single-writer queue in-process, lockfile across processes. */
export class Ledger {
	readonly dir: string;
	readonly file: string;
	readonly journal: string;
	readonly lockFile: string;
	readonly runtime: string;
	private data: LedgerData | null = null;
	private owned = false;
	private closed = false;
	private readonly exclusive: boolean;
	private loadedMtime = 0;
	private queue: Promise<unknown> = Promise.resolve();
	/** Recovery messages produced on load (quarantine, migration, orphan recovery). */
	readonly notices: string[] = [];

	constructor(dir: string, runtime = `rt-${process.pid}-${randomBytes(8).toString("hex")}`, exclusive = false) {
		this.exclusive = exclusive;
		this.dir = dir;
		this.file = join(dir, "ledger.json");
		this.journal = join(dir, "journal.jsonl");
		this.lockFile = join(dir, "ledger.lock");
		this.runtime = runtime;
	}

	/** Check the durable generation immediately before external effects, including git apply. */
	assertOwner(): void {
		if (!this.exclusive) return;
		if (!this.owned || this.closed) throw new LedgerError("session is not owned by this runtime", "owner");
		const owner = JSON.parse(readFileSync(this.file, "utf8")).owner;
		if (owner?.runtime !== this.runtime || owner.pid !== process.pid) throw new LedgerError("session ownership changed", "owner");
	}

	async releaseOwner(): Promise<void> {
		if (this.closed) return;
		if (this.owned) {
			await this.mutate((d) => {
				delete d.owner;
				return "runtime stopped";
			}, "release");
		}
		this.closed = true;
		this.owned = false;
	}

	private async loadFromDisk(): Promise<LedgerData> {
		let raw: string;
		try {
			raw = await readFile(this.file, "utf8");
			this.loadedMtime = (await stat(this.file)).mtimeMs;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			return emptyLedger();
		}
		let parsed: any;
		try {
			parsed = JSON.parse(raw);
			if (parsed?.version === 1) {
				parsed = migrateV1(parsed);
				this.notices.push("migrated ledger v1 -> v2");
			}
			validate(parsed);
		} catch (err) {
			const q = `${this.file}.corrupt-${Date.now()}`;
			await rename(this.file, q).catch(() => undefined);
			const msg = `ledger quarantined to ${q}: ${(err as Error).message}`;
			this.notices.push(msg);
			const fresh = emptyLedger();
			fresh.notices.push(msg);
			return fresh;
		}
		await this.reconcileJournal(parsed);
		return parsed;
	}

	/** Write-ahead repair: a journal entry beyond the committed seq was never applied. */
	private async reconcileJournal(d: LedgerData): Promise<void> {
		let text: string;
		try {
			text = await readFile(this.journal, "utf8");
		} catch {
			return;
		}
		const lines = text.trimEnd().split("\n").filter(Boolean);
		let last = 0;
		for (let i = lines.length - 1; i >= 0; i--) {
			try {
				const e = JSON.parse(lines[i]);
				if (typeof e.seq === "number") {
					last = e.seq;
					break;
				}
			} catch {
				/* torn tail line */
			}
		}
		if (last > d.seq) {
			const ev: JournalEvent = { id: randomBytes(6).toString("hex"), seq: d.seq, at: now(), runtime: this.runtime, type: "rollback", text: `uncommitted seq ${last} discarded` };
			await appendFile(this.journal, `${JSON.stringify(ev)}\n`, "utf8");
			this.notices.push(ev.text);
		}
	}

	async load(): Promise<LedgerData> {
		if (this.data) return this.data;
		this.data = await this.loadFromDisk();
		return this.data;
	}

	/** Forget the in-memory copy (e.g. after session switch or external edit). */
	reset(): void {
		this.data = null;
	}

	read<T>(fn: (d: LedgerData) => T): Promise<T> {
		return this.enqueue(async () => fn(await this.fresh()));
	}

	/** Reload if another process committed since our last load. */
	private async fresh(): Promise<LedgerData> {
		if (this.data) {
			try {
				const m = (await stat(this.file)).mtimeMs;
				if (m !== this.loadedMtime) {
					const prevSeq = this.data.seq;
					this.data = await this.loadFromDisk();
					if (this.data.seq !== prevSeq) this.notices.push(`reloaded ledger written by another process (seq ${prevSeq} -> ${this.data.seq})`);
				}
			} catch (err) {
				if (this.owned || (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			}
		}
		return this.load();
	}

	/** Apply fn to a draft copy; persist (write-ahead journal, then atomic rename) only on success. */
	mutate<T = string>(fn: (d: LedgerData) => T, type = "op"): Promise<T> {
		return this.enqueue(async () => {
			await mkdir(dirname(this.file), { recursive: true });
			const release = await this.lock();
			try {
				if (this.closed) throw new LedgerError("runtime is shut down", "owner");
				// Claim before orphan recovery, under the same interprocess lock. Reload
				// on acquisition even on filesystems with coarse modification times.
				if (!this.owned) this.reset();
				const current = await this.fresh();
				const owner = current.owner;
				if (this.owned && (owner?.runtime !== this.runtime || owner.pid !== process.pid)) {
					throw new LedgerError("session ownership changed", "owner");
				}
				if (!this.owned && owner && pidAlive(owner.pid)) {
					throw new LedgerError(`session already owned by a live runtime (pid ${owner.pid})`, "owner");
				}
				const draft = structuredClone(current);
				if (this.exclusive) draft.owner = { pid: process.pid, runtime: this.runtime };
				const result = fn(draft);
				draft.seq++;
				const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
				const fh = await open(tmp, "w");
				try {
					await fh.writeFile(JSON.stringify(draft), "utf8");
					await fh.sync();
				} finally {
					await fh.close();
				}
				const text = typeof result === "string" ? result : ((result as any)?.event ?? (result as any)?.id ?? type);
				const ev: JournalEvent = { id: randomBytes(6).toString("hex"), seq: draft.seq, at: now(), runtime: this.runtime, type, text: String(text).slice(0, 2000) };
				await this.rotate();
				await appendFile(this.journal, `${JSON.stringify(ev)}\n`, "utf8");
				await rename(tmp, this.file);
				this.loadedMtime = (await stat(this.file)).mtimeMs;
				this.data = draft;
				this.owned = this.exclusive && !!draft.owner;
				return result;
			} finally {
				release();
			}
		});
	}

	private async rotate(): Promise<void> {
		try {
			const s = await stat(this.journal);
			if (s.size > JOURNAL_MAX) await rename(this.journal, `${this.journal}.${Date.now()}`);
		} catch {
			/* no journal yet */
		}
	}

	/** Interprocess lock via O_EXCL lockfile; never expires a live writer by age. */
	private async lock(): Promise<() => void> {
		const deadline = Date.now() + LOCK_WAIT_MS;
		const body = JSON.stringify({ pid: process.pid, runtime: this.runtime, at: Date.now() });
		for (;;) {
			try {
				const fd = openSync(this.lockFile, "wx");
				writeSync(fd, body);
				closeSync(fd);
				return () => {
					try {
						const cur = JSON.parse(readFileSync(this.lockFile, "utf8"));
						if (cur.runtime === this.runtime) unlinkSync(this.lockFile);
					} catch {
						/* already gone */
					}
				};
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			}
			try {
				const cur = JSON.parse(readFileSync(this.lockFile, "utf8"));
				if (!pidAlive(cur.pid)) {
					unlinkSync(this.lockFile);
					continue;
				}
			} catch {
				// Torn/empty lockfile from a crash mid-write: treat as stale after a short grace.
				try {
					if (Date.now() - statSync(this.lockFile).mtimeMs > 1000) unlinkSync(this.lockFile);
				} catch {
					/* gone */
				}
			}
			if (Date.now() > deadline) throw new LedgerError(`ledger locked by another process (${this.lockFile})`, "locked");
			await new Promise((r) => setTimeout(r, 15));
		}
	}

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => undefined);
		return run;
	}
}

export function digest(text: string): string {
	return identity({ text }).slice(0, 12);
}
