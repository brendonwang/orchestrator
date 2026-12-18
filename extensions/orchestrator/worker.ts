/**
 * Worker execution: one isolated `pi` subprocess per dispatch.
 *
 * Token discipline:
 *  - workers load no extensions/skills/prompt templates and, unless the role opts
 *    in, no context files;
 *  - workers end with a structured COMPLETION line; root receives the parsed
 *    record plus a capped prose answer, never the transcript;
 *  - the full event stream is written to an L3 transcript (pointer only).
 *
 * Mechanically captured (not claimed): the commands the worker actually ran and
 * whether each tool call errored, from pi's own event stream.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Completion, digest, RESULTS, type Usage } from "./ledger.ts";
import type { Role } from "./roles.ts";

export { STATE_EXCLUDE } from "./manifest.ts";
export type { Usage } from "./ledger.ts";

/** Spawn with detached on POSIX so the shell and its children share a
 * private process group. The leader may exit before its pipe holders. */
export function stopProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
	if (!child.pid) return;
	try {
		if (process.platform === "win32") child.kill(signal);
		else process.kill(-child.pid, signal);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ESRCH") child.kill(signal);
	}
}

export interface WorkerResult {
	worker: string;
	role: string;
	/** Process ran to completion without infrastructure error. */
	ok: boolean;
	exitCode: number;
	/** Prose answer (COMPLETION line removed), capped at role.maxChars. */
	output: string;
	truncated: boolean;
	error?: string;
	/** infra = could not run / provider error / timeout / abort; task = the worker ran but failed. */
	failure?: "infra" | "task" | "malformed";
	completion?: Completion;
	/** Completion missing or invalid even after the bounded repair turn. */
	malformed?: string;
	observed: { command: string; ok: boolean }[];
	usage: Usage;
	model?: string;
	transcript: string;
	session?: string;
	ms: number;
}

export interface Dispatch {
	worker: string;
	role: Role;
	task: string;
	cwd: string;
	/** Directory for transcripts, prompts and resumable sessions. */
	stateDir: string;
	/** Fallback model when the role sets none (normally the root's current model). */
	defaultModel?: string;
	timeoutMs: number;
	signal?: AbortSignal;
	onProgress?: (line: string) => void;
	/** Packet exchanges have their own JSON contract. Never truncate JSON or request COMPLETION repair. */
	packetJson?: boolean;
	/** Require a COMPLETION line (default true); one repair turn if missing. */
	structured?: boolean;
	/** Tool override for the repair turn. */
	noTools?: boolean;
}

export function emptyUsage(): Usage {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
}

export function addUsage(a: Usage, b?: Usage): Usage {
	if (!b) return a;
	return {
		input: a.input + b.input,
		output: a.output + b.output,
		cacheRead: a.cacheRead + b.cacheRead,
		cacheWrite: a.cacheWrite + b.cacheWrite,
		cost: a.cost + b.cost,
		turns: a.turns + b.turns,
		toolErrors: (a.toolErrors ?? 0) + (b.toolErrors ?? 0) || undefined,
		missingUsage: (a.missingUsage ?? 0) + (b.missingUsage ?? 0) || undefined,
		reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0) || undefined,
		unpriced: (a.unpriced ?? 0) + (b.unpriced ?? 0) || undefined,
		subscription: (a.subscription ?? 0) + (b.subscription ?? 0) || undefined,
		ms: (a.ms ?? 0) + (b.ms ?? 0) || undefined,
		startupMs: a.startupMs ?? b.startupMs,
	};
}

export const COMPLETION_PROTOCOL = `
## Completion protocol
End every final answer with one line, exactly:
COMPLETION {"status":"success|partial|blocked|failed","summary":"<one sentence>","checks":[{"command":"...","result":"PASS|FAIL"}],"criteria":[{"id":"c1","result":"PASS|FAIL|NOT_RUN","note":"..."}],"unresolved":["..."],"escalation":{"question":"..."}}
Add "probes":[{"criterion":"c1","command":"<shell, run from the workspace root, exit 0 = holds>","decides":false}] only when your assignment asks for probes. Omit empty fields. "checks": only commands you actually ran. "criteria": one entry per acceptance criterion id you were asked to evaluate. "blocked" + "escalation" when you need a decision, access or a stronger reasoner. Never claim unrun checks.`;

/** Resolve how to launch pi: reuse the running binary/script when possible. */
export function piInvocation(args: string[]): { command: string; args: string[] } {
	if (process.env.PI_ORCHESTRATOR_PI) return { command: process.env.PI_ORCHESTRATOR_PI, args };
	const script = process.argv[1];
	const virtual = !!script && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
	if (script && !virtual && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
	if (!/^(node|bun)(\.exe)?$/i.test(basename(process.execPath))) return { command: process.execPath, args };
	return { command: "pi", args };
}

export function buildArgs(d: Dispatch, promptFile: string, sessionDir: string): string[] {
	const r = d.role;
	const args = ["--mode", "json", "-p", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates"];
	if (!r.context) args.push("--no-context-files");
	const model = r.model ?? d.defaultModel;
	if (model) args.push("--model", model);
	if (r.thinking) args.push("--thinking", r.thinking);
	if (r.tools.length && !d.noTools) args.push("--tools", r.tools.join(","));
	else args.push("--no-tools");
	// Create-or-open by worker id: reusing a worker id continues its context.
	args.push("--session-dir", sessionDir, "--session-id", d.worker);
	args.push("--append-system-prompt", promptFile);
	args.push(d.task);
	return args;
}

/** Keep head and tail: answers usually lead with the result and end with gaps/next. */
export function compact(text: string, max: number): { text: string; truncated: boolean } {
	const t = text.trim();
	if (t.length <= max) return { text: t, truncated: false };
	const head = Math.floor(max * 0.7);
	const tail = max - head;
	return { text: `${t.slice(0, head)}\n…[${t.length - max} chars elided]…\n${t.slice(-tail)}`, truncated: true };
}

const STATUSES = ["success", "partial", "blocked", "failed"] as const;

/** Extract and validate the final COMPLETION line. */
export function parseCompletion(text: string): { completion?: Completion; prose: string; error?: string } {
	const lines = text.trimEnd().split("\n");
	let idx = -1;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (/^\s*`*COMPLETION\b/.test(lines[i])) {
			idx = i;
			break;
		}
	}
	if (idx < 0) return { prose: text.trim(), error: "no COMPLETION line" };
	const prose = lines.slice(0, idx).join("\n").trim();
	const raw = lines
		.slice(idx)
		.join("\n")
		.replace(/^\s*`*COMPLETION\s*:?\s*(?:```(?:json)?\s*)?/, "")
		.replace(/`+\s*$/, "")
		.trim();
	let j: any;
	try {
		j = JSON.parse(raw);
	} catch {
		return { prose, error: "COMPLETION is not valid JSON" };
	}
	if (!j || typeof j !== "object") return { prose, error: "COMPLETION is not an object" };
	if (!STATUSES.includes(j.status)) return { prose, error: `COMPLETION.status must be one of ${STATUSES.join("|")}` };
	const c: Completion = { status: j.status, summary: typeof j.summary === "string" ? j.summary.slice(0, 500) : "" };
	if (Array.isArray(j.checks)) {
		c.checks = j.checks
			.filter((x: any) => x && typeof x.command === "string")
			.map((x: any) => ({ command: x.command.slice(0, 300), result: RESULTS.includes(x.result) ? x.result : "NOT_RUN" }));
	}
	if (Array.isArray(j.criteria)) {
		c.criteria = j.criteria
			.filter((x: any) => x && typeof x.id === "string")
			.map((x: any) => ({ id: x.id, result: RESULTS.includes(x.result) ? x.result : "NOT_RUN", note: typeof x.note === "string" ? x.note.slice(0, 500) : undefined,
				...(typeof x.location === "string" ? { location: x.location.slice(0, 200) } : {}) }));
	}
	if (Array.isArray(j.unresolved)) c.unresolved = j.unresolved.filter((x: any) => typeof x === "string").map((x: string) => x.slice(0, 300));
	if (Array.isArray(j.probes)) {
		c.probes = j.probes
			.filter((x: any) => x && typeof x.criterion === "string" && typeof x.command === "string" && x.command.trim())
			.slice(0, 24)
			.map((x: any) => ({ criterion: x.criterion, command: x.command.slice(0, 4000), decides: x.decides === true }));
	}
	if (j.escalation && typeof j.escalation.question === "string") c.escalation = { to: typeof j.escalation.to === "string" ? j.escalation.to : undefined, question: j.escalation.question.slice(0, 1000) };
	return { completion: c, prose };
}

interface StreamState {
	final: string;
	error?: string;
	model?: string;
	provider?: string;
	/** ms from spawn to the first parsed event (process startup). */
	startupMs?: number;
	usage: Usage;
	calls: Map<string, { name: string; command?: string }>;
	observed: { command: string; ok: boolean }[];
}

export function newStream(): StreamState {
	return { final: "", usage: emptyUsage(), calls: new Map(), observed: [] };
}

/** Fold one pi JSON-mode event into the running state. */
export function foldEvent(s: StreamState, ev: any, onProgress?: (line: string) => void): void {
	if (ev?.type === "tool_execution_end" && s.calls) {
		if (ev.isError) s.usage.toolErrors = (s.usage.toolErrors ?? 0) + 1;
		const call = s.calls.get(ev.toolCallId);
		if (call?.command !== undefined) s.observed.push({ command: call.command.slice(0, 300), ok: !ev.isError });
		return;
	}
	if (ev?.type !== "message_end" || !ev.message) return;
	const msg = ev.message;
	if (msg.role !== "assistant") return;
	s.usage.turns++;
	const u = msg.usage;
	if (!u) s.usage.missingUsage = (s.usage.missingUsage ?? 0) + 1;
	if (u) {
		s.usage.input += u.input || 0;
		s.usage.output += u.output || 0;
		s.usage.cacheRead += u.cacheRead || 0;
		s.usage.cacheWrite += u.cacheWrite || 0;
		s.usage.cost += u.cost?.total || 0;
		if (typeof u.reasoning === "number") s.usage.reasoning = (s.usage.reasoning ?? 0) + u.reasoning;
		// Tokens with no catalog price: the cost is unknown, not zero.
		if (!u.cost?.total && (u.input || u.output || u.cacheRead || u.cacheWrite)) s.usage.unpriced = (s.usage.unpriced ?? 0) + 1;
	}
	if (msg.model) s.model = msg.model;
	if (msg.provider) s.provider = msg.provider;
	if (msg.errorMessage) s.error = msg.errorMessage;
	const texts: string[] = [];
	for (const part of msg.content ?? []) {
		if (part.type === "text" && part.text) texts.push(part.text);
		else if (part.type === "toolCall") {
			s.calls?.set(part.id, { name: part.name, command: part.name === "bash" && typeof part.arguments?.command === "string" ? part.arguments.command : undefined });
			onProgress?.(`${part.name} ${summarizeArgs(part.arguments)}`);
		}
	}
	if (texts.length) s.final = texts.join("\n");
}

function summarizeArgs(a: Record<string, unknown> | undefined): string {
	if (!a) return "";
	const v = a.command ?? a.path ?? a.pattern ?? Object.values(a)[0];
	const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
	return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

const INFRA_RE = /rate.?limit|\b429\b|overloaded|\b5\d\d\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up|network|unauthori[sz]ed|\b401\b|\b403\b|quota|No API key|model .* not found/i;

export function isRateLimit(error?: string): boolean {
	return !!error && /rate.?limit|\b429\b|overloaded|quota/i.test(error);
}

interface RawRun {
	exitCode: number;
	state: StreamState;
	stderr: string;
	aborted: boolean;
	timedOut: boolean;
}

async function runOnce(d: Dispatch, promptFile: string, sessions: string, transcript: string): Promise<RawRun> {
	const state = newStream();
	const inv = piInvocation(buildArgs(d, promptFile, sessions));
	const out = createWriteStream(transcript, { mode: 0o600, flags: "a" });
	let stderr = "";
	let aborted = false;
	let timedOut = false;
	const exitCode = await new Promise<number>((resolve) => {
		const spawned = Date.now();
		const proc = spawn(inv.command, inv.args, { cwd: d.cwd, env: { PYTHONDONTWRITEBYTECODE: "1", ...process.env },
			detached: process.platform !== "win32", shell: false, stdio: ["ignore", "pipe", "pipe"] });
		let buf = "";
		proc.stdout.setEncoding("utf8");
		const line = (l: string) => {
			if (!l.trim()) return;
			try {
				const ev = JSON.parse(l);
				state.startupMs ??= Date.now() - spawned;
				foldEvent(state, ev, d.onProgress);
			} catch {
				/* non-JSON noise */
			}
		};
		proc.stdout.on("data", (chunk: string) => {
			out.write(chunk);
			buf += chunk;
			const lines = buf.split("\n");
			buf = lines.pop() ?? "";
			for (const l of lines) line(l);
		});
		proc.stderr.on("data", (chunk: Buffer) => {
			stderr = (stderr + chunk.toString()).slice(-4000);
		});
		let force: NodeJS.Timeout | undefined;
		const kill = () => {
			if (force) return;
			stopProcessGroup(proc, "SIGTERM");
			force = setTimeout(() => stopProcessGroup(proc, "SIGKILL"), 5000).unref();
		};
		const timer =
			d.timeoutMs > 0
				? setTimeout(() => {
						timedOut = true;
						kill();
					}, d.timeoutMs)
				: undefined;
		const onAbort = () => {
			aborted = true;
			kill();
		};
		if (d.signal?.aborted) onAbort();
		else d.signal?.addEventListener("abort", onAbort, { once: true });
		proc.on("close", (code) => {
			if (buf.trim()) line(buf);
			if (force) {
				clearTimeout(force);
				stopProcessGroup(proc, "SIGKILL");
			}
			if (timer) clearTimeout(timer);
			d.signal?.removeEventListener("abort", onAbort);
			resolve(code ?? 1);
		});
		proc.on("error", (err) => {
			stderr += String(err);
			resolve(127);
		});
	});
	await new Promise<void>((r) => out.end(r));
	return { exitCode, state, stderr, aborted, timedOut };
}

export async function runWorker(d: Dispatch): Promise<WorkerResult> {
	const started = Date.now();
	const dirs = { runs: join(d.stateDir, "runs"), sessions: join(d.stateDir, "sessions"), prompts: join(d.stateDir, "prompts") };
	await Promise.all(Object.values(dirs).map((p) => mkdir(p, { recursive: true })));
	const structured = d.structured !== false;
	const prompt = structured ? `${d.role.prompt}\n${COMPLETION_PROTOCOL}` : d.role.prompt;
	const transcript = join(dirs.runs, `${d.worker}-${started.toString(36)}.jsonl`);
	const promptFile = join(dirs.prompts, `${d.role.name}.${digest(prompt)}.md`);
	if (!existsSync(promptFile)) await writeFile(promptFile, prompt, { encoding: "utf8", mode: 0o600 });

	let run = await runOnce(d, promptFile, dirs.sessions, transcript);
	let usage = run.state.usage;
	const observed = [...run.state.observed];
	const infraError = (r: RawRun): string | undefined =>
		r.aborted
			? "aborted"
			: r.timedOut
				? `timeout after ${Math.round(d.timeoutMs / 1000)}s`
				: r.exitCode === 127
					? `cannot launch pi: ${r.stderr.trim().slice(-200)}`
					: r.state.error && (INFRA_RE.test(r.state.error) || r.state.usage.turns === 0)
						? r.state.error
						: r.exitCode !== 0 && r.state.usage.turns === 0
							? r.stderr.trim().split("\n").slice(-3).join(" ") || `exit ${r.exitCode}`
							: undefined;

	let error = infraError(run);
	let failure: WorkerResult["failure"] = error ? "infra" : undefined;
	if (!error && (run.exitCode !== 0 || run.state.error)) {
		error = run.state.error ?? (run.stderr.trim().split("\n").slice(-3).join(" ") || `exit ${run.exitCode}`);
		failure = "task";
	}

	let parsed = parseCompletion(run.state.final);
	let malformed: string | undefined;
	if (structured && !error && !parsed.completion) {
		// Bounded structured-output repair: one tool-less turn in the same session.
		const repair = await runOnce(
			{ ...d, noTools: true, task: `Your final answer lacked a valid COMPLETION line (${parsed.error}). Reply with only that line for the work you just did.` },
			promptFile,
			dirs.sessions,
			transcript,
		);
		usage = addUsage(usage, repair.state.usage);
		const fixed = parseCompletion(repair.state.final);
		if (fixed.completion && !infraError(repair) && repair.exitCode === 0 && !repair.state.error)
			parsed = { completion: fixed.completion, prose: parsed.prose };
		else malformed = parsed.error;
		run = { ...run, state: { ...run.state, model: repair.state.model ?? run.state.model } };
	}

	const c = d.packetJson ? { text: run.state.final.trim(), truncated: false } : compact(parsed.prose, d.role.maxChars);
	return {
		worker: d.worker,
		role: d.role.name,
		ok: !error,
		exitCode: run.exitCode,
		output: c.text,
		truncated: c.truncated,
		error,
		failure: failure ?? (malformed ? "malformed" : undefined),
		completion: parsed.completion,
		malformed,
		observed,
		usage: { ...usage, ms: Date.now() - started, startupMs: run.state.startupMs },
		model: run.state.model ? (run.state.provider && !run.state.model.includes("/") ? `${run.state.provider}/${run.state.model}` : run.state.model) : undefined,
		transcript,
		session: d.worker,
		ms: Date.now() - started,
	};
}

export function formatUsage(u: Usage): string {
	const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
	const cost = u.cost ? ` $${u.cost.toFixed(4)}` : "";
	return `${u.turns}t in${k(u.input)} out${k(u.output)}${u.cacheRead ? ` cr${k(u.cacheRead)}` : ""}${cost}`;
}
