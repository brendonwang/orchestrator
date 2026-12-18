/**
 * Control-loop tests: the real Runtime (ledger, manifests, scheduler, checks,
 * policy) with an injected fake worker that edits files like a model would.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Completion } from "../extensions/orchestrator/ledger.ts";
import { ops, taskState } from "../extensions/orchestrator/ledger.ts";
import { DEFAULT_CONFIG, loadRoles, roleCapabilities } from "../extensions/orchestrator/roles.ts";
import { Runtime } from "../extensions/orchestrator/runtime.ts";
import { type Dispatch, emptyUsage, type WorkerResult } from "../extensions/orchestrator/worker.ts";

type Behavior = (d: Dispatch, n: number) => Promise<Partial<WorkerResult> & { completion?: Completion }> | (Partial<WorkerResult> & { completion?: Completion });

async function setup(behaviors: Record<string, Behavior>, config: Partial<typeof DEFAULT_CONFIG> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "rt-"));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], { cwd: dir });
	// Keep asynchronous profile flushes outside the workspace manifest during final checks.
	const cfg = { ...DEFAULT_CONFIG, gate: "off" as const, profiles: join(dir, ".pi", "orchestrator", "profiles"), ...config };
	const calls: { id: string; purpose: string; worker: string; brief: string; start: number; end: number }[] = [];
	const counts = new Map<string, number>();
	const fake = async (d: Dispatch): Promise<WorkerResult> => {
		const m = /^\[([^\]]+)\] (implement|verify|design)/.exec(d.task);
		const key = m ? `${m[1]}:${m[2]}` : `consult:${d.role.name}`;
		const n = (counts.get(key) ?? 0) + 1;
		counts.set(key, n);
		const start = Date.now();
		const b = behaviors[key] ?? behaviors[m?.[2] ?? "consult"] ?? (() => ({ completion: { status: "success", summary: "ok" } }));
		const r = await b(d, n);
		calls.push({ id: m?.[1] ?? "-", purpose: m?.[2] ?? "consult", worker: d.worker, brief: d.task, start, end: Date.now() });
		return {
			worker: d.worker,
			role: d.role.name,
			ok: true,
			exitCode: 0,
			output: "answer",
			truncated: false,
			observed: [],
			usage: { ...emptyUsage(), turns: 1, input: 100 },
			transcript: join(dir, "t.jsonl"),
			session: d.worker,
			ms: Date.now() - start,
			...r,
		};
	};
	const rt = new Runtime({ cwd: dir, stateDir: join(dir, ".pi", "orchestrator", "s1"), config: cfg, roles: loadRoles(dir, cfg), defaultModel: "p/m", runWorker: fake });
	await rt.init();
	const write = async (rel: string, body: string) => {
		await mkdir(dirname(join(dir, rel)), { recursive: true });
		await writeFile(join(dir, rel), body);
	};
	return { dir, rt, calls, write };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = (summary = "done", criteria?: Completion["criteria"]): { completion: Completion } => ({ completion: { status: "success", summary, criteria } });
const state = (rt: Runtime, id: string) => taskState(rt.snapshot!, rt.snapshot!.tasks[id]);

test("dependency-aware async scheduling: a consumer starts as soon as its producer is accepted", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"A:implement": async () => {
			await w("a/a.txt", "A");
			return ok();
		},
		"B:implement": async () => {
			await sleep(1500);
			await w("b/b.txt", "B");
			return ok();
		},
		"C:implement": async () => {
			await w("c/c.txt", "C");
			return ok();
		},
	});
	w = s.write;
	const out = await s.rt.plan({
		tasks: [
			{ id: "A", goal: "a", write: ["a"], criteria: [{ id: "t", text: "a exists", check: "test -f a/a.txt" }] },
			{ id: "B", goal: "b", write: ["b"], criteria: [{ id: "t", text: "b exists", check: "test -f b/b.txt" }] },
			{ id: "C", goal: "c", write: ["c"], hard: ["A"], criteria: [{ id: "t", text: "c exists", check: "test -f c/c.txt" }] },
		],
	});
	assert.match(out, /ready: A,B/);
	await s.rt.execute();
	assert.equal(await s.rt.wait("all"), "done");
	for (const id of ["A", "B", "C"]) assert.equal(state(s.rt, id), "DONE", s.rt.status());
	const c = s.calls.find((x) => x.id === "C")!;
	const b = s.calls.find((x) => x.id === "B")!;
	assert.ok(c.start < b.end, "C ran while B was still running (no batch barrier)");
	assert.match(c.brief, /Input A: DONE A@r1/, "assignment generated from the record, pinned input shown");
	assert.deepEqual(s.rt.snapshot!.revisions["C@r1"].dependencies, { A: "A@r1" });
	const fin = await s.rt.finalize();
	assert.match(fin, /project COMPLETED/);
});

test("failing checks trigger automatic rework with the failure output; budget exhaustion wakes root", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"F:implement": async (_d, n) => {
			await w("f/v.txt", n >= 2 ? "good" : "bad");
			return ok();
		},
		"G:implement": async () => {
			await w("g/v.txt", "bad");
			return ok();
		},
	}, { retries: 1 });
	w = s.write;
	await s.rt.plan({
		tasks: [
			{ id: "F", goal: "f", write: ["f"], criteria: [{ id: "good", text: "contains good", check: "grep -q good f/v.txt || (echo 'expected good' && exit 1)" }] },
			{ id: "G", goal: "g", write: ["g"], criteria: [{ id: "good", text: "contains good", check: "grep -q good g/v.txt" }] },
		],
	});
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "F"), "DONE");
	const second = s.calls.filter((x) => x.id === "F")[1];
	assert.match(second.brief, /Previous attempt did not pass:[\s\S]*expected good/);
	assert.equal(second.worker, s.calls.filter((x) => x.id === "F")[0].worker, "rework reuses the worker's context");
	assert.equal(state(s.rt, "G"), "FAILED");
	assert.ok(s.rt.events.some((e) => e.attention && /G FAILED after 1 reworks/.test(e.text)));
	assert.match(await s.rt.finalize(), /not complete:[\s\S]*G FAILED/);
	// Root decides: retry with guidance resets the budget.
	await s.rt.resolve({ action: "retry", task: "G", note: "write the word good", fresh: true });
	await s.rt.wait("all");
	const gCalls = s.calls.filter((x) => x.id === "G");
	assert.match(gCalls[2].brief, /Root guidance: write the word good/);
	assert.match(gCalls.at(-1)!.brief, /Root guidance: write the word good/, "guidance persists into later reworks");
});

test("high risk: independent verifier is dispatched automatically and root adjudicates", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"H:implement": async () => {
			await w("auth/check.js", "reject bad");
			return ok("implemented", [{ id: "c2", result: "PASS" }]);
		},
		"H:verify": () => ok("verified", [
			{ id: "tests", result: "PASS" },
			{ id: "c2", result: "PASS" },
		]),
	});
	w = s.write;
	await s.rt.plan({
		tasks: [{ id: "H", goal: "auth", risk: "high", write: ["auth"], criteria: [{ id: "tests", text: "file", check: "test -f auth/check.js" }, "rejects bad tokens"] }],
		checks: ["test -f auth/check.js"],
	});
	await s.rt.execute();
	await s.rt.wait("all");
	const v = s.calls.find((x) => x.purpose === "verify")!;
	assert.ok(v, "verifier dispatched");
	assert.notEqual(v.worker, s.calls.find((x) => x.purpose === "implement")!.worker, "fresh, non-author verifier");
	assert.match(v.brief, /verify H@r1 independently/);
	assert.equal(state(s.rt, "H"), "SUBMITTED");
	assert.ok(s.rt.events.some((e) => e.attention && /awaiting root finalize \(high risk\)/.test(e.text)));
	const fin = await s.rt.finalize();
	assert.match(fin, /H DONE @H@r1/);
	assert.match(fin, /final final1 PASS/);
	assert.match(fin, /project COMPLETED/);
});

test("routine assessment criteria: implementor self-report suffices; missing report dispatches a verifier", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"R:implement": async () => {
			await w("r/x", "1");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
		"Q:implement": async () => {
			await w("q/x", "1");
			return ok("done");
		},
		"Q:verify": () => ok("v", [{ id: "c1", result: "PASS" }]),
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "R", goal: "r", write: ["r"], criteria: ["readable"] }, { id: "Q", goal: "q", write: ["q"], criteria: ["readable"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "R"), "DONE");
	assert.equal(s.calls.filter((c) => c.id === "R" && c.purpose === "verify").length, 0, "no redundant verification");
	assert.equal(state(s.rt, "Q"), "DONE");
	assert.equal(s.calls.filter((c) => c.id === "Q" && c.purpose === "verify").length, 1);
});

test("escalation blocks the task; resolve retry with another role continues", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"E:implement": async (d) => {
			if (!/Advice from large/.test(d.task)) return { completion: { status: "blocked", summary: "stuck", escalation: { question: "which algorithm?" } } };
			await w("e/x", "1");
			return ok();
		},
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "E", goal: "e", write: ["e"], criteria: [{ id: "t", text: "x", check: "test -f e/x" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "E"), "BLOCKED");
	assert.ok(s.rt.events.some((e) => e.attention && /BLOCKED by small-1: which algorithm\?/.test(e.text)));
	const res = await s.rt.resolve({ action: "retry", task: "E", role: "large", note: "which structure?" });
	assert.match(res, /\[large-1 ok/);
	await s.rt.wait("all");
	assert.equal(state(s.rt, "E"), "DONE");
});

test("root edits after submission become a root-authored revision that is rechecked", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			"D:implement": async () => {
				await w("d/x", "worker");
				return ok();
			},
		},
		{ autoAccept: "none" },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "D", goal: "d", write: ["d"], criteria: [{ id: "t", text: "x", check: "test -f d/x" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "D"), "SUBMITTED");
	assert.match(s.rt.guard("d/x")!, /takeover/);
	await s.write("d/x", "root fix");
	const fin = await s.rt.finalize({ tasks: ["D"] });
	assert.match(fin, /resubmitted as D@r2 \(root-authored\)/);
	await s.rt.wait("all");
	const r2 = s.rt.snapshot!.revisions["D@r2"];
	assert.deepEqual(r2.authors, ["small-1", "root"]);
	assert.match(await s.rt.finalize({ tasks: ["D"] }), /D DONE @D@r2/);
});

test("root cannot edit inside a running worker's locked scope", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ "L:implement": async () => (await gate, ok("done", [{ id: "c1", result: "PASS" }])) });
	await s.rt.plan({ tasks: [{ id: "L", goal: "l", write: ["lib"], criteria: ["ok"] }] });
	await s.rt.execute();
	await sleep(50);
	assert.match(s.rt.guard("lib/x.ts") ?? "", /locked by small-1/);
	assert.equal(s.rt.guard("other/x.ts"), undefined);
	release();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "L"), "DONE");
	assert.equal(s.rt.guard("lib/x.ts"), undefined);
});

test("out-of-scope changes are detected mechanically", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"O:implement": async () => {
			await w("o/x", "1");
			await w("README.md", "sneaky");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "O", goal: "o", write: ["o"], criteria: ["ok"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	const r = s.rt.snapshot!.revisions["O@r1"];
	assert.deepEqual(r.changed, ["o/x"]);
	assert.deepEqual(r.outOfScope, ["README.md"]);
	assert.ok(s.rt.events.some((e) => e.attention && /outside its write scope: README.md/.test(e.text)));
});

test("rate limits back off and retry without consuming the rework budget", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			"I:implement": async (_d, n) => {
				if (n === 1) return { ok: false, error: "429 rate limit", failure: "infra" };
				await w("i/x", "1");
				return ok("done", [{ id: "c1", result: "PASS" }]);
			},
		},
		{ retries: 0 },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "I", goal: "i", write: ["i"], criteria: ["ok"] }] });
	const t0 = Date.now();
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "I"), "DONE");
	assert.ok(Date.now() - t0 >= 4000, "provider cooldown applied");
});

test("concurrency and per-role limits are respected; queue wait is recorded", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	let live = 0;
	let peak = 0;
	const impl: Behavior = async (d) => {
		live++;
		peak = Math.max(peak, live);
		await sleep(60);
		const id = /^\[(\w+)\]/.exec(d.task)![1];
		await w(`${id}/x`, "1");
		live--;
		return ok("done", [{ id: "c1", result: "PASS" }]);
	};
	const s = await setup({ implement: impl }, { concurrency: 4, limits: { role: { small: 2 } } });
	w = s.write;
	await s.rt.plan({ tasks: ["P1", "P2", "P3", "P4", "P5"].map((id) => ({ id, goal: id, write: [id], criteria: ["ok"] })) });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(peak, 2);
	const atts = Object.values(s.rt.snapshot!.attempts);
	assert.ok(atts.every((a) => a.startedAt && a.queuedAt <= a.startedAt));
	assert.ok(atts.some((a) => Date.parse(a.startedAt!) - Date.parse(a.queuedAt) >= 50), "queue wait separated from run time");
});

test("cancelling a task cancels queued work without launching it and aborts running work", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ "X1:implement": async () => (await gate, ok()), "X2:implement": () => ok() }, { concurrency: 1 });
	await s.rt.plan({ tasks: [{ id: "X1", goal: "x", write: ["x1"], criteria: ["ok"], priority: 5 }, { id: "X2", goal: "x", write: ["x2"], criteria: ["ok"] }] });
	await s.rt.execute();
	await sleep(50);
	assert.equal(state(s.rt, "X2"), "QUEUED");
	await s.rt.cancel({ tasks: ["X2", "X1"], reason: "changed my mind" });
	release();
	await s.rt.wait("all");
	assert.equal(s.calls.filter((c) => c.id === "X2").length, 0, "queued attempt never launched");
	assert.equal(state(s.rt, "X1"), "CANCELLED");
	assert.ok(s.rt.events.some((e) => /result discarded/.test(e.text)), "late completion of a cancelled attempt is rejected");
});

test("restart recovery: queued attempts are adopted and run; running ones expire and are redone", async () => {
	const dir = await mkdtemp(join(tmpdir(), "rt-rec-"));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	const stateDir = join(dir, ".pi", "orchestrator", "s");
	const cfg = { ...DEFAULT_CONFIG, concurrency: 1, gate: "off" as const, profiles: join(dir, ".profiles") };
	const roles = loadRoles(dir, cfg);
	const hang = (d: Dispatch) => new Promise<WorkerResult>((_, reject) => {
		d.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
	});
	const rt1 = new Runtime({ cwd: dir, stateDir, config: cfg, roles, runWorker: hang });
	await rt1.init();
	await rt1.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: [{ id: "t", text: "t", check: "test -f a/x" }] }, { id: "B", goal: "b", write: ["b"], criteria: [{ id: "t", text: "t", check: "test -f b/x" }] }] });
	await rt1.execute();
	await sleep(50);
	// Shutdown leaves running attempts for the next owner to expire.
	await rt1.shutdown();
	const done: string[] = [];
	const rt2 = new Runtime({
		cwd: dir,
		stateDir,
		config: cfg,
		roles,
		runWorker: async (d) => {
			const id = /^\[(\w+)\]/.exec(d.task)![1];
			await mkdir(join(dir, id.toLowerCase()), { recursive: true });
			await writeFile(join(dir, id.toLowerCase(), "x"), "1");
			done.push(id);
			return { worker: d.worker, role: d.role.name, ok: true, exitCode: 0, output: "", truncated: false, observed: [], usage: emptyUsage(), transcript: "", ms: 1, completion: { status: "success", summary: "s" } };
		},
	});
	await rt2.init();
	const atts = Object.values(rt2.snapshot!.attempts);
	assert.ok(atts.some((a) => a.status === "EXPIRED" && a.failure === "orphaned"));
	await rt2.execute();
	await rt2.wait("all");
	assert.deepEqual(done.sort(), ["A", "B"]);
	assert.equal(taskState(rt2.snapshot!, rt2.snapshot!.tasks.A), "DONE");
});

test("consults share scheduler slots and return answers", async () => {
	const s = await setup({ consult: () => ({ output: "the answer is 42", completion: { status: "success", summary: "42" } }) });
	const r = await s.rt.consult({ role: "large", task: "think" });
	assert.match(r, /\[large-1 ok/);
	assert.match(r, /the answer is 42/);
});

test("reopening an accepted producer restarts a running consumer against new inputs", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	let gateB!: () => void;
	let firstB = true;
	const s = await setup({
		"A:implement": async (_d, n) => {
			await w("a/x", `v${n}`);
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
		"B:implement": async () => {
			if (firstB) {
				firstB = false;
				await new Promise<void>((r) => (gateB = r));
			}
			await w("b/x", "1");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }, { id: "B", goal: "b", write: ["b"], hard: ["A"], criteria: ["ok"] }] });
	await s.rt.execute();
	while (state(s.rt, "B") !== "RUNNING" || !gateB) await sleep(10);
	await s.rt.resolve({ action: "reopen", task: "A", note: "contract changed" });
	gateB();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE");
	assert.equal(state(s.rt, "B"), "DONE");
	assert.equal(s.rt.snapshot!.tasks.A.accepted!.revision, "A@r2");
	assert.deepEqual(s.rt.snapshot!.revisions[s.rt.snapshot!.tasks.B.accepted!.revision].dependencies, { A: "A@r2" });
	void readFile;
});

test("changes by a concurrent attempt that finished first are not blamed on another worker", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"A:implement": async () => {
			await w("a/x", "1");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
		"B:implement": async () => {
			await sleep(150);
			await w("b/x", "1");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }, { id: "B", goal: "b", write: ["b"], criteria: ["ok"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.deepEqual(s.rt.snapshot!.revisions["B@r1"].outOfScope, []);
	assert.ok(!s.rt.events.some((e) => /outside its write scope/.test(e.text)));
});

test("budget holds queued work and wakes root", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			implement: async (d) => {
				const id = /^\[(\w+)\]/.exec(d.task)![1];
				await w(`${id}/x`, "1");
				return { ...ok("done", [{ id: "c1", result: "PASS" }]), usage: { ...emptyUsage(), turns: 1, input: 1000, cost: 1 } };
			},
		},
		{ concurrency: 1, budget: { cost: 1, tokens: 0, seconds: 0 } },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }, { id: "B", goal: "b", write: ["b"], criteria: ["ok"] }] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 5000), "done", "a budget hold settles instead of hanging");
	assert.equal(state(s.rt, "B"), "QUEUED");
	assert.ok(s.rt.events.some((e) => e.attention && /budget reached/.test(e.text)));
	const t0 = Date.now();
	const r = await s.rt.consult({ role: "large", task: "think" });
	assert.ok(Date.now() - t0 < 3000, "a consult held by the budget returns instead of spinning");
	assert.match(r, /queue held|cancel/i);
	await s.rt.cancel({ tasks: ["B"], reason: "budget" });
});

test("shutdown leaves running attempts for recovery instead of reworking them", async () => {
	const s = await setup({
		implement: (d) =>
			new Promise((res) => d.signal?.addEventListener("abort", () => res({ ok: false, error: "aborted", failure: "infra" }))),
	});
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }] });
	await s.rt.execute();
	await sleep(50);
	await s.rt.shutdown();
	await sleep(50);
	const atts = Object.values(s.rt.snapshot!.attempts);
	assert.equal(atts.length, 1, "no rework attempt queued");
	assert.equal(atts[0].status, "RUNNING", "left for the next process to expire");
});

test("isolate requires git and is rejected at plan time otherwise", async () => {
	const dir = await mkdtemp(join(tmpdir(), "rt-nogit-"));
	const cfg = { ...DEFAULT_CONFIG, profiles: join(dir, ".profiles") };
	const rt = new Runtime({ cwd: dir, stateDir: join(dir, ".pi", "orchestrator", "s"), config: cfg, roles: loadRoles(dir, cfg), runWorker: async () => { throw new Error("unused"); } });
	await rt.init();
	await assert.rejects(rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"], isolate: true }] }), /isolate needs a git repository/);
});

test("isolated tasks with overlapping scopes run in parallel worktrees and merge after validation", async () => {
	const s = await setup({
		implement: async (d) => {
			const id = /^\[(\w+)\]/.exec(d.task)![1];
			await sleep(80);
			// Worker writes relative to its own cwd (the worktree).
			await mkdir(join(d.cwd, "src"), { recursive: true });
			if (id === "I1") await writeFile(join(d.cwd, "src", "one.txt"), "1");
			if (id === "I2") await writeFile(join(d.cwd, "src", "two.txt"), "2");
			if (id === "I3") await writeFile(join(d.cwd, "outside.txt"), "x");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	}, { retries: 0 });
	await s.write("base.txt", "base");
	await s.rt.plan({
		tasks: [
			{ id: "I1", goal: "a", write: ["src"], isolate: true, criteria: [{ id: "t", text: "t", check: "test -f src/one.txt" }] },
			{ id: "I2", goal: "b", write: ["src"], isolate: true, criteria: [{ id: "t", text: "t", check: "test -f src/two.txt" }] },
			{ id: "I3", goal: "c", write: ["src/three"], isolate: true, criteria: ["ok"] },
		],
	});
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "I1"), "DONE");
	assert.equal(state(s.rt, "I2"), "DONE");
	const [c1, c2] = [s.calls.find((c) => c.id === "I1")!, s.calls.find((c) => c.id === "I2")!];
	assert.ok(c1.start < c2.end && c2.start < c1.end, "overlapping scopes ran concurrently");
	assert.equal(await readFile(join(s.dir, "src", "one.txt"), "utf8"), "1");
	assert.equal(await readFile(join(s.dir, "src", "two.txt"), "utf8"), "2");
	assert.deepEqual(s.rt.snapshot!.revisions["I1@r1"].changed, ["src/one.txt"]);
	assert.equal(state(s.rt, "I3"), "FAILED", "out-of-scope worktree change is never merged");
	await assert.rejects(readFile(join(s.dir, "outside.txt")));
	assert.ok(s.rt.events.some((e) => /changes outside write scope: outside.txt/.test(e.text)));
	const wts = execFileSync("git", ["worktree", "list"], { cwd: s.dir, encoding: "utf8" }).trim().split("\n");
	assert.equal(wts.length, 1, "worktrees cleaned up");
});

test("conflicting isolated changes are rejected at merge and reworked against the new state", async () => {
	const s = await setup({
		implement: async (d, n) => {
			const id = /^\[(\w+)\]/.exec(d.task)![1];
			if (id === "K2" && n === 1) await sleep(150);
			const f = join(d.cwd, "shared.txt");
			const cur = await readFile(f, "utf8");
			await writeFile(f, cur.replace("line", `line-${id}`));
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	});
	await s.write("shared.txt", "line\n");
	execFileSync("git", ["add", "-A"], { cwd: s.dir });
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "s"], { cwd: s.dir });
	await s.rt.plan({ tasks: ["K1", "K2"].map((id) => ({ id, goal: id, write: ["shared.txt"], isolate: true, criteria: ["ok"] })) });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.ok(s.rt.events.some((e) => /merge conflict/.test(e.text)), "second merge detected the conflict");
	assert.equal(state(s.rt, "K1"), "DONE");
	assert.equal(state(s.rt, "K2"), "DONE", "reworked on top of K1");
	assert.match(await readFile(join(s.dir, "shared.txt"), "utf8"), /line-K1|line-K2/);
});

// ------------------------------------------------------------------ Phase 4: economic routing

const smallKey = (rt: Runtime, thinking?: string) => {
	const r = rt.roles.get("small")!;
	return `${r.model ?? "p/m"}|${thinking ?? r.thinking ?? "-"}`;
};

test("route gate: clearly unprofitable delegation is refused before any ledger exists; a reasoned override runs", async () => {
	const s = await setup({}, { gate: "enforce" });
	const tiny = { tasks: [{ id: "A", goal: "a", write: ["a"], size: "xs" as const, criteria: [{ id: "t", text: "t", check: "true" }] }] };
	assert.equal(existsSync(join(s.dir, ".pi", "orchestrator", "s1", "ledger.json")), false, "no ledger for direct work");
	await assert.rejects(s.rt.plan(tiny), /route: direct is cheaper/);
	assert.equal(existsSync(join(s.dir, ".pi", "orchestrator", "s1", "ledger.json")), false, "refused plan leaves no ledger");
	const log = await readFile(join(s.rt.config.profiles, "routes.jsonl"), "utf8");
	assert.match(log, /"kind":"route","strategy":"direct","by":"gate"/);
	await assert.rejects(s.rt.plan({ ...tiny, route: { strategy: "orchestrate" } }), /needs a reason/);
	const out = await s.rt.plan({ ...tiny, route: { strategy: "orchestrate", reason: "keep logs out of root context" } });
	assert.match(out, /route: orchestrate \(root override/);
	assert.equal(s.rt.snapshot!.project.route?.by, "root");
});

test("route gate: user-forced routes win over the estimate", async () => {
	const s = await setup({}, { gate: "enforce", route: "direct" });
	await assert.rejects(s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["x"], size: "xl" }] }), /user forced direct/);
	s.rt.config = { ...s.rt.config, route: "auto" };
	s.rt.forceRoute = "orchestrate";
	assert.match(await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["x"], size: "xs" }], run: undefined } as never), /forced by user/);
});

test("single-worker path: one bounded assignment with a runtime-run check", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({ implement: async () => (await w("lib/x.txt", "ok"), ok()) }, { gate: "enforce" });
	w = s.write;
	const out = await s.rt.single({ task: "create lib/x.txt", write: ["lib"], check: "test -f lib/x.txt" });
	assert.match(out, /S1 DONE/);
	assert.equal(s.rt.snapshot!.project.route?.strategy, "single");
});

test("optional tasks never spend the reserve of required work; reserve-held work settles", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{ implement: async (d) => (await w(`${/^\[(\w+)\]/.exec(d.task)![1]}/x`, "1"), { ...ok("done", [{ id: "c1", result: "PASS" }]), usage: { ...emptyUsage(), turns: 1, cost: 0.001 } }) },
		{ concurrency: 1, budget: { cost: 0.03, tokens: 0, seconds: 0 } },
	);
	w = s.write;
	await s.rt.plan({
		tasks: [
			{ id: "R", goal: "r", write: ["R"], criteria: ["ok"], size: "xl", priority: 1 },
			{ id: "O", goal: "o", write: ["O"], criteria: ["ok"], size: "xl", required: false },
		],
	});
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 5000), "done");
	assert.equal(state(s.rt, "R"), "DONE");
	assert.equal(state(s.rt, "O"), "QUEUED");
	assert.ok(s.rt.events.some((e) => /optional\) held: would spend the cost reserve/.test(e.text)));
	await s.rt.cancel({ tasks: ["O"], reason: "budget" });
});

test("retries with negative expected value stop and hand the task to root", async () => {
	const s = await setup({ implement: () => ({ completion: { status: "failed", summary: "nope" } }) }, { retries: 3 });
	const k = smallKey(s.rt);
	s.rt.profiles.data.workers[k] = { ...s.rt.profiles.worker(k), rework: { ok: 0, n: 50 } };
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }] });
	await s.rt.execute();
	await s.rt.wait("all", undefined, 5000);
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.equal(s.calls.filter((c) => c.id === "A").length, 1, "no rework attempt was worth it");
	assert.ok(s.rt.events.some((e) => e.attention && /not worth their expected cost/.test(e.text)));
});

test("cheapest adequate effort is chosen separately from the model and passed to the worker", async () => {
	const seen: (string | undefined)[] = [];
	const s = await setup({ implement: (d) => (seen.push(d.role.thinking), ok("done", [{ id: "c1", result: "PASS" }])) }, { efforts: ["low", "high"] });
	const low = smallKey(s.rt, "low");
	const high = smallKey(s.rt, "high");
	s.rt.profiles.data.workers[low] = { ...s.rt.profiles.worker(low, "low"), first: { ok: 2, n: 20 } };
	s.rt.profiles.data.workers[high] = { ...s.rt.profiles.worker(high, "high"), first: { ok: 19, n: 20 } };
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }] });
	await s.rt.execute();
	await s.rt.wait("all", undefined, 5000);
	assert.deepEqual(seen, ["high"]);
	const a = Object.values(s.rt.snapshot!.attempts)[0];
	assert.ok(a.est && a.est.ms > 0, "estimate recorded for calibration");
	assert.ok(s.rt.profiles.data.workers[high].first.n > 20, "outcome observed");
});

test("shell requirements reject read-only consultants before allocation while reasoning and checks succeed", async () => {
	const { rt, calls } = await setup({});
	for (const role of ["medium", "large"]) {
		const result = await rt.consult({ role, task: "run the candidate", requiredTools: ["read", "bash"] });
		assert.match(result, /missing required tools: bash/);
		assert.match(result, /Eligible roles: .*small-scout/);
		assert.match(result, /run the check yourself/);
	}
	const write = await rt.single({ role: "medium", task: "fix", write: ["x"], requiredTools: ["bash"] });
	assert.match(write, /Eligible roles: small\./);
	assert.equal(calls.length, 0);
	assert.deepEqual(Object.keys(rt.snapshot!.workers), []);
	assert.deepEqual(Object.keys(rt.snapshot!.attempts), []);
	assert.deepEqual(Object.keys(rt.snapshot!.tasks), []);
	assert.match(await rt.consult({ role: "small-scout", task: "run the check", requiredTools: ["bash"] }), /small-scout-1 ok/);
	assert.match(await rt.consult({ role: "large", task: "explain these failures", requiredTools: ["read"] }), /large-1 ok/);
	assert.equal(calls.length, 2);
});

test("custom role tools and model allow/deny rules govern every suggested route", async () => {
	const { rt, dir, write, calls } = await setup({}, {
		projectRoles: true,
		roles: { small: { model: "other/m" }, "small-scout": { model: "p/blocked" } },
		models: { allow: ["p/*"], deny: ["p/blocked"] },
	});
	await write(".pi/orchestrator/agents/medium.md", "---\nname: medium\ndescription: custom\ntools: read,bash,grep\n---\nInspect.");
	rt.roles = loadRoles(dir, rt.config);
	assert.match(roleCapabilities(rt.roles), /medium \[read,bash,grep\]/);
	const request = { task: "inspect", requiredTools: ["bash", "grep"] };
	assert.match(await rt.consult({ ...request, role: "large" }), /Eligible roles: medium, small-ops\./);
	assert.match(await rt.consult({ ...request, role: "small-scout" }), /not permitted/);
	assert.match(await rt.consult({ ...request, role: "small" }), /not permitted/);
	assert.match(await rt.consult({ ...request, role: "large", requiredTools: ["bash", "write"] }), /Eligible roles: none/);
	assert.equal(calls.length, 0);
	assert.match(await rt.consult({ ...request, role: "medium" }), /medium-1 ok/);
	assert.equal(calls.length, 1);
});

test("a queued consultation loses its slot if the role loses a required tool", async () => {
	const { rt, calls } = await setup({});
	const attempt = await rt.mutate((d) => ops.enqueue(d, {
		purpose: "consult", role: "small-scout", requiredTools: ["bash"], brief: "run test", cwd: rt.cwd, runtime: rt.ledger.runtime,
	}));
	const scout = rt.roles.get("small-scout")!;
	rt.roles.set(scout.name, { ...scout, tools: ["read"] });
	await rt.pump();
	const cancelled = rt.snapshot!.attempts[attempt.id];
	assert.equal(cancelled.status, "CANCELLED");
	assert.match(cancelled.error!, /missing required tools: bash.*small-ops/);
	assert.equal(rt.snapshot!.workers[attempt.worker].busy, false);
	assert.equal(calls.length, 0);
});

test("model restrictions are respected", async () => {
	const s = await setup({}, { models: { deny: ["*"] } });
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 3000), "done", "unenqueueable work settles");
	assert.equal(s.calls.length, 0);
	assert.ok(s.rt.events.some((e) => e.attention && /not permitted/.test(e.text)));
	assert.match(await s.rt.consult({ role: "large", task: "q" }), /not permitted/);
});

test("time budget holds new work and status reports economics", async () => {
	const s = await setup({}, { budget: { cost: 0, tokens: 0, seconds: 0.001 } });
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["a"], criteria: ["ok"] }] });
	await sleep(5);
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.equal(s.calls.length, 0);
	assert.ok(s.rt.events.some((e) => e.attention && /budget reached \(time/.test(e.text)));
	assert.match(s.rt.status(), /econ: spent \$0\.0000 .*remaining est\. required/);
	const fin = await s.rt.finalize({ outcome: "FAILED", reason: "out of time" });
	assert.match(fin, /incomplete:\n {2}A QUEUED: /);
	assert.match(fin, /economics: estimated J/);
});

// ---------------------------------------------------------------- benchmark findings (Dec 11)

test("an edit after acceptance withdraws it at finalize: the current files are re-verified as a root-authored revision", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"I:implement": async () => {
			await w("i/tool.mjs", "v1");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
		"I:verify": () => ok("v", [{ id: "c1", result: "PASS" }]),
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "I", goal: "integration", write: ["i"], criteria: ["CLI preserves blank lines", { id: "t", text: "file exists", check: "test -f i/tool.mjs" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "I"), "DONE");
	assert.equal(s.rt.snapshot!.tasks.I.accepted!.revision, "I@r1");
	assert.equal(s.calls.filter((c) => c.id === "I" && c.purpose === "verify").length, 0, "routine: self-report sufficed");
	// Root edits the accepted artifact, then finalizes.
	await w("i/tool.mjs", "v2 (root fix)");
	const fin = await s.rt.finalize();
	assert.match(fin, /outputs changed after acceptance of I@r1 \(by root\)/);
	const d = s.rt.snapshot!;
	assert.equal(d.revisions["I@r1"].status, "superseded");
	assert.equal(d.tasks.I.accepted?.revision, "I@r2", "the shipped files are what is accepted");
	assert.deepEqual(d.revisions["I@r2"].authors, [d.revisions["I@r1"].authors[0], "root"]);
	assert.equal(d.project.state, "COMPLETED");
	// Root is now an author: its self-report could not count, so an independent worker checked c1 again.
	assert.ok(s.calls.some((c) => c.id === "I" && c.purpose === "verify"), "re-verified after the root edit");
	assert.ok(Object.values(d.evidence).some((e) => e.revision === "I@r2" && e.criterion === "t" && e.by === "runtime" && e.result === "PASS"), "checks rerun on the new revision");
});

test("verification: one exhaustive report per round, the same verifier re-checks revision-aware, findings reach the implementor together", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"S:implement": async (_d, n) => {
			await w("s/semver.mjs", `v${n}`);
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
		"S:verify": (_d, n) =>
			n === 1
				? {
						completion: {
							status: "success",
							summary: "two defects",
							criteria: [{ id: "c1", result: "FAIL", note: "compare(9007199254740993.0.0, 9007199254740992.0.0) returns 0" }],
							unresolved: ["defect: Number() precision loss: parse and compare of >2^53 components", "defect: range accepts '1.0.0\\n2.0.0'", "coverage: no test for ASCII prerelease ordering"],
						},
					}
				: ok("fixed", [{ id: "c1", result: "PASS" }]),
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "S", goal: "semver", risk: "substantial", write: ["s"], criteria: ["semver behaviors in SPEC.md"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "S"), "DONE");
	const impl = s.calls.filter((c) => c.id === "S" && c.purpose === "implement");
	const ver = s.calls.filter((c) => c.id === "S" && c.purpose === "verify");
	assert.equal(impl.length, 2, "every finding fixed in a single rework");
	assert.equal(ver.length, 2);
	assert.match(ver[0].brief, /Do not stop at the first defect/);
	assert.match(impl[1].brief, /Defects:\n- defect: Number\(\) precision loss[\s\S]*- defect: range accepts/);
	assert.match(impl[1].brief, /Missing regression tests[\s\S]*ASCII prerelease ordering/);
	assert.equal(ver[1].worker, ver[0].worker, "the verifier session persists across revisions");
	assert.notEqual(ver[1].worker, impl[0].worker, "and stays independent of the implementor");
	assert.match(ver[1].brief, /Re-verification: you verified S@r1 before\. Changed since: s\/semver\.mjs/);
	assert.match(ver[1].brief, /Previously reported \(confirm each is fixed\):[\s\S]*precision loss/);
});

test("coverage criteria are self-assessed: missing tests never cost an independent re-verification round", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"G:implement": async () => {
			await w("g/glob.mjs", "x");
			return ok("done", [
				{ id: "c1", result: "PASS" },
				{ id: "c2", result: "PASS" },
			]);
		},
		"G:verify": () => ({ completion: { status: "success", summary: "behavior ok", criteria: [{ id: "c1", result: "PASS" }], unresolved: ["coverage: no test for escaped commas"] } }),
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "G", goal: "glob", risk: "substantial", write: ["g"], criteria: ["globstar matches across segments", "Tests cover escaped commas and whole-string matching"] }] });
	assert.equal(s.rt.snapshot!.tasks.G.criteria[1].kind, "coverage", "test-only criteria are classified as coverage");
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "G"), "DONE");
	const ver = s.calls.filter((c) => c.id === "G" && c.purpose === "verify");
	assert.equal(ver.length, 1);
	assert.doesNotMatch(ver[0].brief, /- c2/, "the verifier is not asked to re-judge satisfied coverage");
	assert.match(ver[0].brief, /a missing or weak test is not a FAIL of a behavior criterion/);
	assert.equal(s.calls.filter((c) => c.id === "G" && c.purpose === "implement").length, 1, "no rework for a coverage note");
	assert.ok(s.rt.events.some((e) => /G accepted with review notes \(advisory, not blocking\): coverage: no test for escaped commas/.test(e.text)));
});

test("staged deps: integration builds while modules are still in flight; its checks run against the accepted modules", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	let releaseM!: () => void;
	const mGate = new Promise<void>((r) => (releaseM = r));
	const s = await setup({
		"M:implement": async () => {
			await mGate;
			await w("m/mod.mjs", "export const v = 1");
			return ok();
		},
		"N:implement": async () => {
			await w("n/index.mjs", "export * from '../m/mod.mjs'");
			return ok();
		},
	});
	w = s.write;
	await s.rt.plan({
		tasks: [
			{ id: "M", goal: "module", write: ["m"], criteria: [{ id: "c1", text: "exists", check: "test -f m/mod.mjs" }] },
			{ id: "N", goal: "integration", write: ["n"], after: ["M"], criteria: [{ id: "c1", text: "module and barrel present", check: "test -f m/mod.mjs && test -f n/index.mjs" }] },
		],
	});
	await s.rt.execute();
	// N starts and submits while M is still running.
	while (!s.rt.events.some((e) => /N N@r1 built ahead of M/.test(e.text))) await sleep(10);
	assert.equal(state(s.rt, "M"), "RUNNING");
	assert.equal(Object.values(s.rt.snapshot!.executions).filter((x) => x.task === "N").length, 0, "no checks against unfinished inputs");
	releaseM();
	await s.rt.wait("all");
	const d = s.rt.snapshot!;
	assert.equal(state(s.rt, "M"), "DONE");
	assert.equal(state(s.rt, "N"), "DONE");
	assert.equal(d.tasks.N.accepted!.revision, "N@r2", "re-pinned to the accepted module");
	assert.equal(d.revisions["N@r2"].dependencies.M, d.tasks.M.accepted!.revision);
	assert.equal(s.calls.filter((c) => c.id === "N" && c.purpose === "implement").length, 1, "integration code is not rebuilt");
	const nStart = s.calls.find((c) => c.id === "N")!.start;
	const mEnd = s.calls.find((c) => c.id === "M")!.end;
	assert.ok(nStart < mEnd, "integration overlapped module implementation");
});

test("spec-derived probes: designed beside the implementation, they fail it deterministically and replace the model review when they decide", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup({
		"P:design": () => ({
			completion: { status: "success", summary: "probes", probes: [{ criterion: "c1", command: "grep -qx 'precise' p/semver.mjs || { echo 'large ints lose precision'; exit 1; }", decides: true }] },
		}),
		"P:implement": async (_d, n) => {
			await sleep(50);
			await w("p/semver.mjs", n === 1 ? "lossy" : "precise");
			return ok("done", [{ id: "c1", result: "PASS" }]);
		},
	});
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "P", goal: "semver", risk: "substantial", write: ["p"], criteria: ["parses and compares large integer versions exactly"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "P"), "DONE");
	const design = s.calls.filter((c) => c.id === "P" && c.purpose === "design");
	const impl = s.calls.filter((c) => c.id === "P" && c.purpose === "implement");
	assert.equal(design.length, 1);
	assert.match(design[0].brief, /derive expected behavior from the specification[\s\S]*- c1: parses and compares/);
	assert.ok(design[0].start < impl[0].end, "probe design overlaps implementation");
	assert.equal(impl.length, 2);
	assert.match(impl[1].brief, /large ints lose precision[\s\S]*independent probe/);
	assert.equal(s.calls.filter((c) => c.id === "P" && c.purpose === "verify").length, 0, "a passing deciding probe is independent runtime evidence");
	const used = s.rt.snapshot!.tasks.P.accepted!.evidence.map((e) => s.rt.snapshot!.evidence[e]);
	assert.ok(used.every((e) => e.by === "runtime" && /^probe p\d+ \(design by small-scout-\d+\)/.test(e.method)));
});

test("counterexamples become regression probes: a repeat of the bug is caught without another review; unreproducible ones are dropped", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			"R:implement": async (_d, n) => {
				await w("r/cli.mjs", ["strips blank lines", "still strips", "keeps blank lines"][n - 1]);
				return ok("done", [{ id: "c1", result: "PASS" }]);
			},
			"R:verify": (_d, n) =>
				n === 1
					? {
							completion: {
								status: "success",
								summary: "bug",
								criteria: [{ id: "c1", result: "FAIL", note: "trailing blank lines stripped" }],
								probes: [
									{ criterion: "c1", command: "grep -q keeps r/cli.mjs" },
									{ criterion: "c1", command: "true" },
								],
							},
						}
					: ok("ok", [{ id: "c1", result: "PASS" }]),
		},
		{ probes: "regression" },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "R", goal: "cli", risk: "substantial", write: ["r"], criteria: ["preserves trailing blank lines"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "R"), "DONE");
	assert.equal(s.calls.filter((c) => c.purpose === "design").length, 0, "regression mode designs no probes");
	const probes = s.rt.snapshot!.tasks.R.probes!;
	assert.deepEqual(probes.map((p) => [p.command, p.source, p.decides]), [["grep -q keeps r/cli.mjs", "counterexample", false]]);
	assert.equal(s.calls.filter((c) => c.id === "R" && c.purpose === "implement").length, 3);
	const ver = s.calls.filter((c) => c.id === "R" && c.purpose === "verify");
	assert.equal(ver.length, 2, "r2 failed its regression probe: no model review spent on it");
	assert.match(ver[1].brief, /The runtime already ran these on R@r3; do not rerun them[\s\S]*1 regression probes passed/);
	assert.match(ver[1].brief, /add to COMPLETION\.probes a shell command/);
	assert.ok(!s.rt.snapshot!.tasks.R.accepted!.evidence.some((e) => s.rt.snapshot!.evidence[e].method.startsWith("probe ")), "a regression PASS is not acceptance evidence");
});

test("a criterion failing on consecutive revisions consults the advisor once; resumed sessions get compact briefs", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			"E:implement": async (_d, n) => {
				await w("e/x", n < 3 ? "bad" : "good");
				return ok();
			},
			consult: (d) => ({ completion: { status: "success", summary: "advice" }, output: d.role.name === "large" ? "Use BigInt for every component, not Number." : "answer" }),
		},
		{ retries: 3, efforts: [] as any, advisor: "large" },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "E", goal: "e", write: ["e"], criteria: [{ id: "c1", text: "good", check: "grep -q good e/x" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "E"), "DONE");
	const advice = s.calls.filter((c) => c.purpose === "consult" && /failed on 2 consecutive revisions/.test(c.brief));
	assert.equal(advice.length, 1, "one advisor consult for the streak");
	const impl = s.calls.filter((c) => c.id === "E" && c.purpose === "implement");
	assert.equal(impl.length, 3);
	assert.match(impl[2].brief, /Advice from medium after c1 failed repeatedly: Use BigInt/);
	assert.equal(impl[1].worker, impl[0].worker, "rework continues the implementer's session");
	assert.match(impl[1].brief, /continue in this session; goal, details and acceptance criteria are unchanged/);
	assert.doesNotMatch(impl[1].brief, /\nGoal: /);
});

test("verification off (ablation): substantial tasks run as routine with no probes or independent review", async () => {
	let w!: Awaited<ReturnType<typeof setup>>["write"];
	const s = await setup(
		{
			"V:implement": async () => {
				await w("v/x", "1");
				return ok("done", [{ id: "c1", result: "PASS" }]);
			},
		},
		{ verification: "off" },
	);
	w = s.write;
	await s.rt.plan({ tasks: [{ id: "V", goal: "v", risk: "substantial", write: ["v"], criteria: ["works"] }] });
	assert.equal(s.rt.snapshot!.tasks.V.risk, "routine");
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "V"), "DONE");
	assert.deepEqual([...new Set(s.calls.map((c) => c.purpose))], ["implement"]);
});

const checkedTask = (id: string) => ({ id, goal: id, write: [id], criteria: [{ text: "check passes", check: "true" }] });

test("isolated rename cannot delete a source outside the task scope", async () => {
	const s = await setup({
		implement: (d) => {
			execFileSync("git", ["mv", "original", "new"], { cwd: d.cwd });
			return ok();
		},
	}, { retries: 0 });
	await s.write("original", "preserve");
	await s.rt.plan({ tasks: [{ ...checkedTask("new"), isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "new"), "FAILED");
	assert.equal(await readFile(join(s.dir, "original"), "utf8"), "preserve");
	assert.equal(existsSync(join(s.dir, "new")), false);
	assert.match(s.rt.snapshot!.tasks.new.note!, /outside write scope: original/);
});

test("explicit retirement releases a cancelled requirement and preserves its history", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.cancel({ tasks: ["A"], reason: "incorrect scope" });
	await s.rt.plan({ tasks: [checkedTask("B")] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.match(await s.rt.finalize(), /A CANCELLED/);
	await assert.rejects(s.rt.plan({ retire: [{ task: "A", reason: "" }] }), /reason required/);
	await s.rt.plan({ retire: [{ task: "A", reason: "replaced by B" }] });
	assert.equal(state(s.rt, "A"), "CANCELLED");
	assert.match(s.rt.snapshot!.tasks.A.history.at(-1)!.event, /replaced by B/);
	assert.match(await s.rt.finalize(), /project COMPLETED/);
});

test("unreadable accepted scope prevents completion even without final checks", async () => {
	const s = await setup({});
	await s.write("dir/file", "v1");
	execFileSync("git", ["add", "dir/file"], { cwd: s.dir });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), write: ["dir/file"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE");
	// A tracked path with a non-directory parent makes lstat fail even as root.
	const { rename } = await import("node:fs/promises");
	await rename(join(s.dir, "dir"), join(s.dir, "saved"));
	await s.write("dir", "no longer a directory");
	assert.match(await s.rt.finalize(), /cannot confirm accepted outputs/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
});

test("acceptance is withdrawn for changes to risk, dependencies, scope, and instructions", async () => {
	const s = await setup({ verify: () => ok("verified", [{ id: "c1", result: "PASS" }]) });
	const task = checkedTask("A");
	await s.rt.plan({ tasks: [task, checkedTask("B")] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.rt.plan({ tasks: [{ ...task, priority: 3 }] });
	assert.equal(state(s.rt, "A"), "DONE");
	for (const change of [{ hard: ["B"] }, { read: ["input"] }, { write: ["new-output"] }, { goal: "new goal" }, { risk: "high" as const }]) {
		await s.rt.plan({ tasks: [{ ...task, ...change }] });
		assert.equal(state(s.rt, "A"), "READY");
		await s.rt.execute();
		await s.rt.wait("all");
		assert.equal(state(s.rt, "A"), "risk" in change ? "SUBMITTED" : "DONE");
	}
	assert.ok(s.calls.some((c) => c.id === "A" && c.purpose === "verify"));
});

test("optional workers must settle before final checks or project completion", async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const s = await setup({ "B:implement": async () => (await gate, ok()) });
	await s.rt.plan({ tasks: [checkedTask("A"), { ...checkedTask("B"), required: false }], checks: ["true"] });
	await s.rt.execute();
	while (state(s.rt, "A") !== "DONE") await s.rt.wait("any", undefined, 100);
	assert.match(await s.rt.finalize(), /still queued or running/);
	assert.equal(s.rt.snapshot!.project.final, undefined);
	release();
	await s.rt.wait("all");
	assert.match(await s.rt.finalize(), /project COMPLETED/);
});

test("no completion when a final check changes an accepted output", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")], checks: ["echo changed > A"] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.match(await s.rt.finalize(), /changed.*rerun finalize/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
});

test("read input drift during implementation prevents submission, including isolated merges", async () => {
	for (const isolate of [false, true]) {
		const s = await setup({
			implement: async (d) => {
				await writeFile(join(d.cwd, "A"), "derived from v1");
				await s.write("input", "v2");
				return ok();
			},
		}, { retries: 0 });
		await s.write("input", "v1");
		await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["input"], isolate }] });
		await s.rt.execute();
		await s.rt.wait("all");
		assert.equal(state(s.rt, "A"), "FAILED");
		assert.equal(s.rt.snapshot!.tasks.A.revisions.length, 0);
		assert.match(s.rt.snapshot!.tasks.A.note!, /read inputs changed/);
		if (isolate) assert.equal(existsSync(join(s.dir, "A")), false);
	}
});

test("finalize rebuilds accepted work when a declared input changes", async () => {
	const s = await setup({
		implement: async (d) => {
			await writeFile(join(d.cwd, "A"), await readFile(join(d.cwd, "input")));
			return ok();
		},
	});
	await s.write("input", "v1");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["input"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.write("input", "v2");
	const result = await s.rt.finalize();
	assert.match(result, /read inputs changed/);
	assert.equal(await readFile(join(s.dir, "A"), "utf8"), "v2");
	assert.equal(s.rt.snapshot!.tasks.A.accepted?.revision, "A@r2");
	assert.match(result, /project COMPLETED/);
});

function abortableWorker() {
	let start!: () => void;
	const started = new Promise<void>((r) => (start = r));
	let aborted = false;
	const worker: Behavior = async (d) => {
		start();
		await new Promise<void>((resolve) => d.signal!.addEventListener("abort", () => resolve(), { once: true }));
		aborted = true;
		return { ok: false, error: "aborted", failure: "infra" };
	};
	return { worker, started, aborted: () => aborted };
}

test("plan removal aborts its running worker before starting a replacement", async () => {
	const w = abortableWorker();
	let stoppedBeforeStart = false;
	const s = await setup({
		"A:implement": w.worker,
		"B:implement": () => { stoppedBeforeStart = w.aborted(); return ok(); },
	});
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.execute();
	await w.started;
	await s.rt.plan({ remove: ["A"], retire: [{ task: "A", reason: "replaced" }], tasks: [{ ...checkedTask("B"), write: ["A"] }] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.ok(stoppedBeforeStart);
	assert.equal(state(s.rt, "B"), "DONE");
});

test("FAILED and CANCELLED abort running attempts and prevent queued starts", async () => {
	for (const outcome of ["FAILED", "CANCELLED"] as const) {
		const w = abortableWorker();
		const s = await setup({ "A:implement": w.worker }, { concurrency: 1 });
		await s.rt.plan({ tasks: [{ ...checkedTask("A"), priority: 10 }, checkedTask("B")] });
		await s.rt.execute();
		await w.started;
		await s.rt.finalize({ outcome, reason: "stop" });
		await s.rt.pump();
		assert.ok(w.aborted());
		assert.equal(s.rt.snapshot!.project.state, outcome);
		assert.ok(Object.values(s.rt.snapshot!.attempts).every((a) => a.status === "CANCELLED"));
		assert.ok(!s.calls.some((c) => c.id === "B"));
	}
});

test("restart with only a running attempt resumes its focus without execute", async () => {
	const w = abortableWorker();
	const s = await setup({ implement: w.worker });
	await s.rt.plan({ tasks: [checkedTask("A"), checkedTask("B")] });
	await s.rt.execute({ tasks: ["A"] });
	await w.started;
	await s.rt.shutdown();
	const rt = new Runtime({
		cwd: s.dir, stateDir: s.rt.stateDir, config: s.rt.config, roles: s.rt.roles,
		runWorker: async (d) => ({ ...ok(), worker: d.worker, role: d.role.name, ok: true, exitCode: 0, output: "", truncated: false, observed: [], usage: emptyUsage(), transcript: "", ms: 1 }),
	});
	await rt.init();
	await rt.wait("all");
	assert.equal(state(rt, "A"), "DONE");
	assert.equal(state(rt, "B"), "READY");
});

test("preview during active execution has no ledger or worker side effects", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.execute();
	await s.rt.wait("all");
	const seq = s.rt.snapshot!.seq;
	assert.match(await s.rt.plan({ tasks: [checkedTask("B")] }, { preview: true }), /preview/);
	await s.rt.pump();
	await s.rt.wait("all");
	assert.equal(s.rt.snapshot!.seq, seq);
	assert.equal(s.rt.snapshot!.tasks.B, undefined);
	assert.equal(s.calls.length, 1);
});

test("two consecutive single delegations both run", async () => {
	const s = await setup({});
	for (const id of ["S1", "S2"]) {
		await s.rt.single({ task: id, write: [id], check: "true" });
		assert.equal(state(s.rt, id), "DONE");
	}
});

test("running estimates reserve token budget across a concurrent scheduling pass", async () => {
	let active = 0, peak = 0;
	const s = await setup({ implement: async () => {
		peak = Math.max(peak, ++active);
		await sleep(50);
		active--;
		return ok();
	} }, { concurrency: 2, budget: { cost: 0, tokens: 50_000, seconds: 0 } });
	await s.rt.plan({ tasks: ["A", "B"].map((id) => ({ ...checkedTask(id), size: "xs" as const })) });
	await s.rt.execute();
	assert.match(s.rt.status(), /reserved est/);
	await s.rt.wait("all");
	assert.equal(peak, 1);
	assert.equal(s.calls.length, 2);
});

test("strict verification requires independent assessment of unchecked routine work", async () => {
	const pass = () => ok("yes", [{ id: "c1", result: "PASS" }]);
	const s = await setup({ implement: pass, verify: pass }, { verification: "strict" });
	await s.rt.plan({ tasks: [{ id: "A", goal: "a", write: ["A"], criteria: ["works"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE");
	assert.deepEqual(s.calls.map((c) => c.purpose), ["implement", "verify"]);
});

test("an amendment during final checks cannot close a different plan", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")], checks: ["true"] });
	await s.rt.execute();
	await s.rt.wait("all");
	const exec = s.rt.exec.bind(s.rt);
	s.rt.exec = async (...args) => {
		await s.rt.plan({ checks: ["false"] });
		return exec(...args);
	};
	assert.match(await s.rt.finalize(), /ledger changed/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
	assert.equal(s.rt.snapshot!.project.final, undefined);
	s.rt.exec = exec;
	assert.match(await s.rt.finalize(), /final check failed/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
});

test("root cannot accept a submitted candidate whose inputs have moved", async () => {
	const s = await setup({}, { autoAccept: "none" });
	await s.write("input", "v1");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["input"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.write("input", "v2");
	assert.match(await s.rt.resolve({ action: "accept", task: "A" }), /read inputs changed/);
	await s.rt.wait("all");
	assert.equal(s.rt.snapshot!.tasks.A.candidate, "A@r2");
	assert.equal(s.rt.snapshot!.tasks.A.accepted, undefined);
});

test("high risk requires a usable independent verdict even when the command passed", async () => {
	for (const verdict of ["blocked", "failed", "partial", "missing", "NOT_RUN"] as const) {
		const s = await setup({
			verify: () => ({
				completion: {
					status: verdict === "missing" || verdict === "NOT_RUN" ? "success" : verdict,
					summary: "could not verify",
					criteria: verdict === "missing" ? [] : [{ id: "c1", result: verdict === "NOT_RUN" ? verdict : "PASS" }],
				},
			}),
		});
		await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "high" }] });
		await s.rt.execute();
		await s.rt.wait("all");
		assert.equal(state(s.rt, "A"), "BLOCKED", verdict);
		assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
		assert.ok(Object.values(s.rt.snapshot!.attempts).every((a) => a.purpose !== "verify" || a.status === "FAILED"));
	}
});

test("a changed contract cannot reuse a deciding probe against the old goal", async () => {
	const s = await setup({
		design: (_d, n) => ({ completion: { status: "success", summary: "test", probes: [{ criterion: "c1", command: "grep -qx v" + n + " A", decides: true }] } }),
		implement: async (d) => { await writeFile(join(d.cwd, "A"), "v1"); return ok(); },
	}, { retries: 0 });
	for (const version of ["v1", "v2"]) {
		await s.rt.plan({ tasks: [{ id: "A", goal: "produce " + version, contract: version, write: ["A"], risk: "substantial", criteria: ["contains requested version"] }] });
		await s.rt.execute();
		await s.rt.wait("all");
		assert.equal(state(s.rt, "A"), version === "v1" ? "DONE" : "FAILED", s.rt.status());
	}
	assert.equal(s.calls.filter((c) => c.purpose === "design").length, 2);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("a live owner cannot be displaced, and clean shutdown allows takeover", async () => {
	const w = abortableWorker();
	const s = await setup({ implement: w.worker });
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.execute();
	await w.started;
	const other = () => new Runtime({
		cwd: s.dir, stateDir: s.rt.stateDir, roles: s.rt.roles, config: s.rt.config,
		runWorker: async (d) => ({ ...ok(), worker: d.worker, role: d.role.name, ok: true, exitCode: 0, output: "", truncated: false, observed: [], usage: emptyUsage(), transcript: "", ms: 1 }),
	});
	const second = other();
	await assert.rejects(second.init(), /already owned/);
	assert.equal(state(s.rt, "A"), "RUNNING");
	assert.equal(w.aborted(), false);
	await s.rt.shutdown();
	const third = other();
	await third.init();
	await third.wait("all");
	assert.equal(state(third, "A"), "DONE");
	await assert.rejects(s.rt.execute(), /shut down/);
	await third.shutdown();
});

test("a dead owner's outstanding work is recovered automatically", async () => {
	const s = await setup({});
	const source = new URL("../extensions/orchestrator/runtime.ts", import.meta.url).href;
	const script = `
		import { Runtime } from "${source}";
		const rt = new Runtime({
			cwd: process.cwd(), stateDir: ${JSON.stringify(s.rt.stateDir)},
			config: ${JSON.stringify(s.rt.config)}, roles: new Map(${JSON.stringify([...s.rt.roles])}),
			runWorker: async () => process.exit(0),
		});
		await rt.plan({ tasks: [${JSON.stringify(checkedTask("A"))}] });
		await rt.execute();
		process.exitCode = 1;
	`;
	execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script], { cwd: s.dir, timeout: 10000 });
	const rt = new Runtime({
		cwd: s.dir, stateDir: s.rt.stateDir, roles: s.rt.roles, config: s.rt.config,
		runWorker: async (d) => ({ ...ok(), worker: d.worker, role: d.role.name, ok: true, exitCode: 0, output: "", truncated: false, observed: [], usage: emptyUsage(), transcript: "", ms: 1 }),
	});
	await rt.init();
	await rt.wait("all");
	assert.equal(rt.snapshot!.attempts.d1.status, "EXPIRED");
	assert.equal(state(rt, "A"), "DONE");
	await rt.shutdown();
});

test("worktree seeding and integration preserve non-UTF-8 patch bytes", async () => {
	const bytes = Buffer.from("café\n", "latin1");
	let seed: Buffer | undefined;
	const s = await setup({ implement: async (d) => {
		seed = await readFile(join(d.cwd, "input"));
		await writeFile(join(d.cwd, "A"), bytes);
		return ok();
	} });
	await s.write("input", "original");
	const git = (...args: string[]) => execFileSync("git", args, { cwd: s.dir });
	git("add", "input");
	git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "tracked input");
	await writeFile(join(s.dir, "input"), bytes);
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.deepEqual(seed, bytes);
	assert.deepEqual(await readFile(join(s.dir, "A")), bytes);
});

test("accepted PASS cannot disappear without first reopening the task", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.execute();
	await s.rt.wait("all");
	const evidence = s.rt.snapshot!.tasks.A.accepted!.evidence[0];
	await assert.rejects(s.rt.resolve({ action: "dismiss", evidence, note: "oracle invalid" }), /reopen/);
	assert.equal(s.rt.snapshot!.evidence[evidence].status, "active");
});

test("failed re-finalization and explicit reopen both withdraw completion", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")], checks: ["test ! -f regression"] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.match(await s.rt.finalize(), /project COMPLETED/);
	await s.write("regression", "bad");
	assert.match(await s.rt.finalize(), /final check failed/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
	await s.rt.plan({ checks: ["true"] });
	assert.match(await s.rt.finalize(), /project COMPLETED/);
	await s.rt.resolve({ action: "reopen", task: "A", note: "new requirement" });
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
	assert.equal(s.rt.snapshot!.project.final, undefined);
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE");
});

test("perpetually changing inputs exhaust an independent finite restart allowance", async () => {
	const s = await setup({}, { retries: 0 });
	await s.write("input", "v1");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["input"], criteria: [{ text: "check", check: "echo change >> input" }] }] });
	await s.rt.execute();
	const result = await s.rt.wait("all", undefined, 5000);
	if (result === "timeout") await s.rt.shutdown();
	assert.equal(result, "done");
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.match(s.rt.snapshot!.tasks.A.blocker!, /restart limit/);
	assert.equal(s.calls.length, 3);
	assert.equal(s.rt.snapshot!.tasks.A.retries, 0);
});

test("a nested Pi session excludes its state from snapshots and worktree seeds", async () => {
	const s = await setup({});
	const cwd = join(s.dir, "packages", "app");
	await s.write("packages/app/README", "package");
	let copied = false;
	const rt = new Runtime({
		cwd, stateDir: join(cwd, ".pi", "orchestrator", "nested"), config: s.rt.config, roles: s.rt.roles,
		runWorker: async (d) => {
			copied = existsSync(join(d.cwd, ".pi", "orchestrator", "nested", "ledger.json"));
			await writeFile(join(d.cwd, "A"), "ok");
			return { ...ok(), worker: d.worker, role: d.role.name, ok: true, exitCode: 0, output: "", truncated: false, observed: [], usage: emptyUsage(), transcript: "", ms: 1 };
		},
	});
	await rt.plan({ tasks: [{ ...checkedTask("A"), isolate: true }], checks: ["test -f A"] });
	await rt.execute();
	await rt.wait("all");
	assert.equal(copied, false);
	assert.match(await rt.finalize(), /project COMPLETED/);
	assert.match(await rt.finalize(), /project COMPLETED/);
});

test("design cannot starve implementation with a one-slot queue", async () => {
	const s = await setup({ verify: () => ok("yes", [{ id: "c1", result: "PASS" }]) }, { maxQueued: 1, concurrency: 1 });
	await s.rt.plan({ tasks: ["A", "B"].map((id) => ({ id, goal: id, write: [id], risk: "substantial" as const, criteria: ["ok"] })) });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 5000), "done");
	for (const id of ["A", "B"]) assert.equal(state(s.rt, id), "DONE", s.rt.status());
});

test("check timeout stops descendants before they can write to the workspace", async () => {
	const s = await setup({}, { checkTimeoutSeconds: 0.1 });
	const x = await s.rt.exec("(sleep 0.6; echo late > late) & wait", s.dir, "timeout");
	assert.ok(x.timedOut);
	assert.notEqual(x.exitCode, 0);
	assert.ok(x.ms < 550, "did not wait for inherited pipes");
	await sleep(650);
	assert.ok(!existsSync(join(s.dir, "late")));
});

test("task cancellation stops running checks and suppresses later checks", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [
		{ text: "slow", check: "touch started; sleep 10" }, { text: "later", check: "touch late" },
	] }] });
	await s.rt.execute();
	for (let i = 0; i < 200 && !existsSync(join(s.dir, "started")); i++) await sleep(10);
	assert.ok(existsSync(join(s.dir, "started")));
	await s.rt.cancel({ tasks: ["A"], reason: "stop" });
	assert.equal(await s.rt.wait("all", undefined, 2000), "done");
	assert.ok(!existsSync(join(s.dir, "late")));
	assert.equal(state(s.rt, "A"), "CANCELLED");
});

test("replacing an early publication invalidates accepted consumers transitively, even for an optional producer", async () => {
	const s = await setup({ "A:implement": async () => { await s.write("A", "v1"); return ok(); } }, { autoAccept: "none", retries: 0 });
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), required: false, criteria: [{ text: "version", check: "grep -q v1 A" }] },
		{ ...checkedTask("B"), hard: ["A:./A"] },
		{ ...checkedTask("C"), hard: ["B"] },
	] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.rt.resolve({ task: "A", action: "publish", paths: ["A"] });
	await s.rt.wait("all");
	await s.rt.resolve({ task: "B", action: "accept" });
	await s.rt.wait("all");
	await s.rt.resolve({ task: "C", action: "accept" });
	assert.equal(state(s.rt, "C"), "DONE");
	await s.write("A", "v2");
	await s.rt.resolve({ task: "A", action: "recheck" });
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.deepEqual(s.rt.snapshot!.published, {});
	for (const id of ["B", "C"]) assert.equal(state(s.rt, id), "WAITING");
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("artifact gates require captured content within the producer scope at publication and after acceptance", async () => {
	const s = await setup({}, { autoAccept: "none" });
	await s.write("dir/file", "ok");
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), write: ["dir/file"] },
		{ ...checkedTask("B"), hard: ["A:missing"] },
		{ ...checkedTask("C"), hard: ["A:dir/file"] },
	] });
	await s.rt.execute();
	await s.rt.wait("all");
	for (const path of ["missing", "dir", "dir/file/missing"]) {
		await assert.rejects(s.rt.resolve({ task: "A", action: "publish", paths: [path] }), /missing or out-of-scope/);
	}
	await s.rt.resolve({ task: "A", action: "accept" });
	await s.rt.wait("all");
	assert.equal(state(s.rt, "B"), "WAITING");
	assert.equal(state(s.rt, "C"), "SUBMITTED");
	assert.deepEqual(s.calls.map((x) => x.id), ["A", "C"]);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("early publications are revalidated before dispatch and at finalization", async () => {
	const s = await setup({ "A:implement": async () => { await s.write("A", "v1"); return ok(); } }, { autoAccept: "none" });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), required: false }, { ...checkedTask("B"), hard: ["A:A"] }] });
	await s.rt.execute({ tasks: ["A"] });
	await s.rt.wait("all");
	await s.rt.resolve({ task: "A", action: "publish", paths: ["A"] });
	await s.write("A", "v2");
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "B"), "WAITING");
	assert.ok(!s.calls.some((x) => x.id === "B"));
	await s.rt.resolve({ task: "A", action: "publish", paths: ["A"] });
	await s.rt.wait("all");
	await s.rt.resolve({ task: "B", action: "accept" });
	assert.equal(state(s.rt, "B"), "DONE");
	await s.write("A", "v3");
	assert.doesNotMatch(await s.rt.finalize({ tasks: ["B"] }), /project COMPLETED/);
});

test("task checks exclude direct writers and root edits on both outputs and declared inputs", async () => {
	let release!: () => void, started!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const checking = new Promise<void>((r) => (started = r));
	const s = await setup({}, { concurrency: 2 });
	const exec = s.rt.exec.bind(s.rt);
	s.rt.exec = async (...args) => {
		if (args[3] === "A") { started(); await gate; }
		return exec(...args);
	};
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), read: ["config"] },
		{ ...checkedTask("B"), write: ["A"] },
		{ ...checkedTask("C"), write: ["config"] },
	] });
	await s.rt.execute({ tasks: ["A"] });
	await checking;
	try {
		await s.rt.execute();
		assert.equal(state(s.rt, "B"), "QUEUED");
		assert.equal(state(s.rt, "C"), "QUEUED");
		assert.match(s.rt.guard("A")!, /checks/);
		assert.match(s.rt.guard("config")!, /checks/);
	} finally { release(); }
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	for (const id of ["A", "B", "C"]) assert.equal(state(s.rt, id), "DONE");
});

test("duplicate high-risk verdicts cannot supersede their own failures", async () => {
	const s = await setup({ verify: () => ok("conflicting", [{ id: "c1", result: "FAIL" }, { id: "c1", result: "PASS" }]) });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "high" }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.match(s.rt.snapshot!.tasks.A.blocker!, /duplicate criterion/);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("later commands cannot hide an earlier change to the task or final workspace", async () => {
	for (const final of [false, true]) {
		const s = await setup({});
		await s.write("A", "v1");
		const checks = ["printf v2 > A", "grep -q v2 A", "printf v1 > A"];
		const t = checkedTask("A");
		if (!final) t.criteria = checks.map((check) => ({ text: check, check }));
		await s.rt.plan({ tasks: [t], checks: final ? checks : [] });
		await s.rt.execute();
		await s.rt.wait("all");
		assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
		assert.equal(await readFile(join(s.dir, "A"), "utf8"), "v2", "stopped before cleanup");
		assert.equal(s.rt.snapshot!.project.final, undefined);
		if (!final) assert.equal(Object.keys(s.rt.snapshot!.evidence).length, 0);
	}
});

test("isolated patches preserve explicit ignored inputs, modifications, additions and deletions privately", async () => {
	const s = await setup({ implement: async (d) => {
		const data = await readFile(join(d.cwd, "input"), "utf8");
		const old = await readFile(join(d.cwd, "out", "old"), "utf8");
		await writeFile(join(d.cwd, "out", "old"), old + data);
		await writeFile(join(d.cwd, "out", "new"), "new");
		await unlink(join(d.cwd, "out", "discard"));
		return ok();
	} }, { retries: 0 });
	await s.write(".gitignore", "out/\ninput\n");
	await s.write("input", "input bytes");
	await s.write("out/old", "old ");
	await s.write("out/discard", "remove");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), write: ["out"], read: ["input"], isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE", s.rt.status());
	assert.equal(await readFile(join(s.dir, "out", "old"), "utf8"), "old input bytes");
	assert.equal(await readFile(join(s.dir, "out", "new"), "utf8"), "new");
	assert.ok(!existsSync(join(s.dir, "out", "discard")));
	assert.equal(execFileSync("git", ["ls-files"], { cwd: s.dir, encoding: "utf8" }), "");
	const hash = execFileSync("git", ["hash-object", "out/old"], { cwd: s.dir, encoding: "utf8" }).trim();
	assert.throws(() => execFileSync("git", ["cat-file", "-e", hash], { cwd: s.dir, stdio: "ignore" }));
});

test("a failed candidate retains its rework brief until the queue drains", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ "A:implement": async (_d, n) => {
		if (n === 1) await gate;
		else await s.write("A", "fixed");
		return ok();
	} }, { concurrency: 1, maxQueued: 1, retries: 1 });
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), priority: 5, criteria: [{ text: "exists", check: "test -f A || { echo missing; exit 1; }" }] },
		checkedTask("B"),
	] });
	await s.rt.execute();
	await s.rt.pump();
	assert.equal(state(s.rt, "B"), "QUEUED");
	release();
	assert.equal(await s.rt.wait("all", undefined, 4000), "done");
	assert.deepEqual(s.calls.map((c) => c.id), ["A", "B", "A"]);
	assert.match(s.calls[2].brief, /Previous attempt did not pass:[\s\S]*missing/);
	assert.equal(s.calls[2].worker, s.calls[0].worker);
	assert.equal(state(s.rt, "A"), "DONE");
	assert.equal(s.rt.snapshot!.tasks.A.pendingRework, undefined);
});

test("root budget charges survive shutdown and recovery of queued work", async () => {
	const s = await setup({}, { budget: { tokens: 400, cost: 0, seconds: 0 } });
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await s.rt.observeRoot("p/m", { ...emptyUsage(), input: 500, turns: 1, cost: 1 }, 100);
	await s.rt.execute();
	assert.equal(state(s.rt, "A"), "QUEUED");
	await s.rt.shutdown();
	let launched = false;
	const rt = new Runtime({
		cwd: s.dir, stateDir: s.rt.stateDir, config: s.rt.config, roles: s.rt.roles,
		runWorker: async () => { launched = true; throw new Error("unexpected dispatch"); },
	});
	await rt.init();
	await rt.wait("all", undefined, 2000);
	assert.equal(rt.rootUsage.input, 500);
	assert.equal(rt.rootUsage.cost, 1);
	assert.equal(state(rt, "A"), "QUEUED");
	assert.equal(launched, false);
	await rt.shutdown();
});

test("reserve-held optional attempts cannot consume the last required queue slot", async () => {
	for (const later of [false, true]) {
		const s = await setup({}, { maxQueued: 1, budget: { cost: 0, tokens: 500, seconds: 0 } });
		const optional = { ...checkedTask("A"), required: false, priority: 10 };
		await s.rt.plan({ tasks: later ? [optional] : [optional, checkedTask("B")] });
		await s.rt.execute();
		if (later) {
			assert.equal(state(s.rt, "A"), "QUEUED");
			await s.rt.plan({ tasks: [checkedTask("B")] });
			await s.rt.execute();
		}
		assert.equal(await s.rt.wait("all", undefined, 3000), "done");
		assert.equal(state(s.rt, "B"), "DONE");
		assert.equal(state(s.rt, "A"), "QUEUED");
	}
});

test("a blocked isolated worker cannot integrate a late successful response", async () => {
	let release!: () => void, start!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const started = new Promise<void>((r) => (start = r));
	const s = await setup({ implement: async (d) => {
		await writeFile(join(d.cwd, "A"), "late output");
		start();
		await gate;
		return ok();
	} });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), isolate: true }] });
	await s.rt.execute();
	await started;
	try { await s.rt.resolve({ task: "A", action: "block", note: "hold" }); }
	finally { release(); }
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.ok(!existsSync(join(s.dir, "A")));
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.equal(s.rt.snapshot!.tasks.A.blocker, "hold");
	assert.ok(!s.rt.events.some((e) => /completion handling failed/.test(e.text)));
});

test("restart restores artifact paths in older ledgers only when the original manifest still matches", async () => {
	for (const changed of [false, true]) {
		const s = await setup({});
		await s.write("A", "original");
		await s.rt.plan({ tasks: [checkedTask("A"), { ...checkedTask("B"), hard: ["A:A"] }] });
		await s.rt.execute();
		await s.rt.wait("all");
		await s.rt.finalize();
		await s.rt.mutate((d) => { delete d.revisions["A@r1"].outputPaths; });
		await s.rt.shutdown();
		if (changed) await s.write("A", "changed");
		const rt = new Runtime({ cwd: s.dir, stateDir: s.rt.stateDir, config: s.rt.config, roles: s.rt.roles });
		await rt.init();
		assert.equal(state(rt, "B"), changed ? "WAITING" : "DONE");
		assert.equal(rt.snapshot!.project.state, changed ? "OPEN" : "COMPLETED");
		await rt.shutdown();
	}
});

test("a failed recheck withdraws a publication even if the candidate bytes did not change", async () => {
	const s = await setup({}, { retries: 0, autoAccept: "none" });
	await s.write("A", "unchanged");
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), required: false, criteria: [{ text: "test", check: "test ! -f regression" }] },
		{ ...checkedTask("B"), hard: ["A:A"] },
	] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.rt.resolve({ action: "publish", task: "A", paths: ["A"] });
	await s.rt.wait("all");
	await s.rt.resolve({ action: "accept", task: "B" });
	assert.equal(state(s.rt, "B"), "DONE");
	await s.write("regression", "yes");
	await s.rt.resolve({ action: "recheck", task: "A" });
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.equal(state(s.rt, "B"), "WAITING");
	assert.deepEqual(s.rt.snapshot!.published, {});
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("a no-op isolated worker cannot certify another worker's conflicting version", async () => {
	let observed = "";
	let ready!: () => void;
	const seeded = new Promise<void>((r) => (ready = r));
	const s = await setup({
		"A:implement": async (d) => {
			observed = await readFile(join(d.cwd, "shared"), "utf8");
			ready();
			for (let i = 0; i < 600 && state(s.rt, "B") !== "DONE"; i++) await sleep(5);
			return ok("private version checked", [{ id: "c1", result: "PASS" }]);
		},
		"B:implement": async (d) => {
			await seeded;
			await writeFile(join(d.cwd, "shared"), "bad");
			return ok();
		},
		verify: async (d) => ok("reviewed merged version", [
			{ id: "c1", result: (await readFile(join(d.cwd, "shared"), "utf8")) === "good" ? "PASS" : "FAIL" },
		]),
	}, { retries: 0 });
	await s.write("shared", "good");
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), write: ["shared"], isolate: true, criteria: ["shared contains good"] },
		{ ...checkedTask("B"), write: ["shared"], isolate: true },
	] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 5000), "done");
	assert.equal(observed, "good");
	assert.equal(await readFile(join(s.dir, "shared"), "utf8"), "bad");
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.ok(!Object.values(s.rt.snapshot!.evidence).some((e) => e.task === "A" && e.result === "PASS"));
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("verification guards declared inputs against overlapping root and worker writes", async () => {
	let started!: () => void, release!: () => void;
	const reviewing = new Promise<void>((r) => (started = r));
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ verify: async () => {
		started();
		await gate;
		return ok("checked", [{ id: "c1", result: "PASS" }]);
	} }, { strictReads: true, probes: "off" });
	await s.write("config", "original");
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), read: ["config"], risk: "high", criteria: ["config is original"] },
		{ ...checkedTask("B"), write: ["config"] },
	] });
	await s.rt.execute({ tasks: ["A"] });
	await reviewing;
	try {
		await s.rt.execute();
		assert.match(s.rt.guard("config")!, /locked/);
		assert.equal(state(s.rt, "B"), "QUEUED");
	} finally { release(); }
	await s.rt.wait("all");
	assert.equal(state(s.rt, "B"), "DONE");
	assert.match(await s.rt.finalize(), /project COMPLETED/);
});

test("drift in a later command preserves earlier failures and withdraws the previous suite's passes", async () => {
	const s = await setup({}, { retries: 0, autoAccept: "none" });
	await s.write("A", "original");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [
		{ text: "no regression", check: "test ! -f regression" },
		{ text: "build", check: "if test -f regression; then printf tmp > A; fi" },
	] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.write("regression", "present");
	assert.match(await s.rt.resolve({ action: "recheck", task: "A" }), /drift/);
	await s.write("A", "original");
	const active = Object.values(s.rt.snapshot!.evidence).filter((e) => e.status === "active");
	assert.deepEqual(active.map((e) => [e.criterion, e.result]), [["c1", "FAIL"]]);
	assert.match(await s.rt.finalize(), /incomplete checks/);
	assert.equal(s.rt.snapshot!.project.state, "OPEN");
	await unlink(join(s.dir, "regression"));
	assert.match(await s.rt.resolve({ action: "recheck", task: "A" }), /recheck: ok/);
	assert.match(await s.rt.finalize(), /project COMPLETED/);
});

test("explicit ignored inputs survive a parent scope and whole-repository scope", async () => {
	for (const parent of ["dir", "."]) {
		const s = await setup({ implement: async (d) => {
			await writeFile(join(d.cwd, "A"), await readFile(join(d.cwd, "dir/config")));
			return ok();
		} });
		await s.write(".gitignore", "dir/config\n");
		await s.write("dir/source", "src");
		await s.write("dir/config", "v1");
		await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: [parent, "dir/config"], criteria: [{ text: "current", check: "cmp dir/config A" }] }] });
		await s.rt.execute();
		await s.rt.wait("all");
		await s.write("dir/config", "v2");
		assert.match(await s.rt.finalize(), /project COMPLETED/);
		assert.equal(s.calls.length, 2);
		assert.equal(await readFile(join(s.dir, "A"), "utf8"), "v2");
	}
});

test("isolated worktrees preserve a named ignored output inside a broader read scope", async () => {
	const s = await setup({ implement: async (d) => {
		const file = join(d.cwd, "dir/cache");
		await writeFile(file, (await readFile(file, "utf8")) + " updated");
		return ok();
	} }, { retries: 0 });
	await s.write(".gitignore", "dir/cache\n");
	await s.write("dir/source", "source");
	await s.write("dir/cache", "old");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["dir"], write: ["dir/cache"], isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE", s.rt.status());
	assert.equal(await readFile(join(s.dir, "dir/cache"), "utf8"), "old updated");
});

test("isolated consumers receive ignored pinned artifacts even without a duplicate read declaration", async () => {
	const s = await setup({
		"A:implement": async (d) => { await writeFile(join(d.cwd, "A"), "published"); return ok(); },
		"B:implement": async (d) => { await writeFile(join(d.cwd, "B"), await readFile(join(d.cwd, "A"))); return ok(); },
	}, { retries: 0 });
	await s.write(".gitignore", "A\n");
	await s.rt.plan({ tasks: [checkedTask("A"), { ...checkedTask("B"), hard: ["A:A"], isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "B"), "DONE", s.rt.status());
	assert.equal(await readFile(join(s.dir, "B"), "utf8"), "published");
});

test("cancelled work still consumes the worker budget without submitting results", async () => {
	const w = abortableWorker();
	const s = await setup({ "A:implement": async (d, n) => ({
		...await w.worker(d, n), usage: { ...emptyUsage(), input: 600, turns: 1 },
	}) }, { concurrency: 1, budget: { tokens: 400, seconds: 0, cost: 0 } });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), priority: 5 }, checkedTask("B")] });
	await s.rt.execute();
	await w.started;
	await s.rt.cancel({ tasks: ["A"], reason: "no longer needed" });
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.equal(state(s.rt, "A"), "CANCELLED");
	assert.equal(state(s.rt, "B"), "QUEUED");
	assert.equal(s.rt.spent(s.rt.snapshot!).input, 600);
	assert.deepEqual(s.calls.map((c) => c.id), ["A"]);
	assert.equal(s.rt.snapshot!.tasks.A.revisions.length, 0);
});

test("budget admission follows hard and staged prerequisites transitively", async () => {
	const s = await setup({}, { concurrency: 1, maxQueued: 1, budget: { cost: 0, tokens: 500, seconds: 0 } });
	await s.rt.plan({ tasks: [
		{ ...checkedTask("O"), required: false, priority: 20 },
		{ ...checkedTask("A"), required: false },
		{ ...checkedTask("B"), required: false, hard: ["A"] },
		{ ...checkedTask("C"), after: ["B"] },
	] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 4000), "done");
	for (const id of ["A", "B", "C"]) assert.equal(state(s.rt, id), "DONE", s.rt.status());
	assert.equal(state(s.rt, "O"), "QUEUED");
	assert.equal(s.rt.spent(s.rt.snapshot!).input, 300);
});

test("isolated workers with reciprocal strict reads release their locks before waiting to merge", async () => {
	let count = 0, release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ implement: async (d) => {
		if (++count === 2) release();
		await gate;
		await writeFile(join(d.cwd, d.task.startsWith("[A]") ? "A" : "B"), "new");
		return ok();
	} }, { strictReads: true, concurrency: 2, retries: 1 });
	await s.write("A", "old");
	await s.write("B", "old");
	await s.rt.plan({ tasks: [
		{ ...checkedTask("A"), read: ["B"], isolate: true },
		{ ...checkedTask("B"), read: ["A"], isolate: true },
	] });
	await s.rt.execute();
	const result = await s.rt.wait("all", undefined, 5000);
	if (result === "timeout") { release(); await s.rt.shutdown(); }
	assert.equal(result, "done");
	assert.equal(state(s.rt, "A"), "DONE", s.rt.status());
	assert.equal(state(s.rt, "B"), "DONE", s.rt.status());
	assert.deepEqual(s.rt.snapshot!.locks, []);
	assert.equal(count, 3, "one stale implementation is rebuilt against the new input");
});

test("resuming a worker after a spec change sends changed inputs and criteria without repeating the goal", async () => {
	const s = await setup({}, { retries: 0 });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "version", check: "false" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), read: ["spec"], criteria: [{ text: "version", check: "true" }] }] });
	await s.rt.resolve({ task: "A", action: "retry", note: "apply new spec" });
	await s.rt.wait("all");
	assert.equal(s.calls[0].worker, s.calls[1].worker);
	assert.match(s.calls[1].brief, /Read: spec/);
	assert.match(s.calls[1].brief, /runtime will run: .true/);
	assert.doesNotMatch(s.calls[1].brief, /unchanged since|Goal: A/);
});

test("narrowing execution parks previously queued attempts until the focus expands", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const s = await setup({ "A:implement": async () => { await gate; return ok(); } }, { concurrency: 1 });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), priority: 10 }, checkedTask("B"), checkedTask("C")] });
	await s.rt.execute();
	assert.equal(state(s.rt, "C"), "QUEUED");
	await s.rt.execute({ tasks: ["B"] });
	release();
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.deepEqual(s.calls.map((c) => c.id), ["A", "B"]);
	assert.equal(state(s.rt, "C"), "QUEUED");
	await s.rt.execute();
	await s.rt.wait("all");
	assert.deepEqual(s.calls.map((c) => c.id), ["A", "B", "C"]);
});

test("finalize preserves failed and cancelled projects until an explicit plan reopens them", async () => {
	for (const outcome of ["FAILED", "CANCELLED"] as const) {
		const s = await setup({});
		await s.rt.plan({ tasks: [checkedTask("A")], checks: ["touch checked"] });
		await s.rt.execute();
		await s.rt.wait("all");
		await s.rt.finalize({ outcome, reason: "withdrawn" });
		const seq = s.rt.snapshot!.seq;
		assert.match(await s.rt.finalize(), /withdrawn/);
		assert.equal(s.rt.snapshot!.project.state, outcome);
		assert.equal(s.rt.snapshot!.seq, seq);
		assert.equal(existsSync(join(s.dir, "checked")), false);
		await s.rt.plan({ checks: ["true"] });
		assert.match(await s.rt.finalize(), /project COMPLETED/);
	}
});

test("a verifier reporting an unresolved defect alongside all passes must issue a consistent verdict", async () => {
	const s = await setup({ verify: () => ({ completion: {
		status: "success", summary: "reviewed", criteria: [{ id: "c1", result: "PASS" }],
		unresolved: ["defect: inconsistent output for an empty request"],
	} }) });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "high" }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(s.calls.filter((c) => c.purpose === "verify").length, 2);
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.match(s.rt.snapshot!.tasks.A.blocker!, /unresolved defect/);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("a review whose files changed before its verdict cannot supply evidence", async () => {
	const s = await setup({ verify: async (_d, n) => {
		if (n === 1) await s.write("A", "changed during review");
		return ok("review", [{ id: "c1", result: n === 1 ? "PASS" : "FAIL" }]);
	} }, { retries: 0, probes: "off" });
	await s.write("A", "original");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "high", criteria: ["A is original"] }] });
	await s.rt.execute();
	assert.equal(await s.rt.wait("all", undefined, 4000), "done");
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.deepEqual(Object.values(s.rt.snapshot!.evidence).map((e) => [e.revision, e.result]), [["A@r2", "FAIL"]]);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("a focused run adopts new prerequisites after the plan changes", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A"), checkedTask("B")] });
	await s.rt.execute({ tasks: ["A"] });
	await s.rt.wait("all");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), hard: ["B"] }] });
	await s.rt.pump();
	assert.equal(await s.rt.wait("all", undefined, 3000), "done");
	assert.deepEqual(s.calls.map((c) => c.id), ["A", "B", "A"]);
	assert.equal(state(s.rt, "A"), "DONE");
});

test("a successful recheck keeps identical publications and existing consumer acceptance", async () => {
	const s = await setup({}, { autoAccept: "none" });
	await s.write("A", "v1");
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), required: false }, { ...checkedTask("B"), hard: ["A:A"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	await s.rt.resolve({ action: "publish", task: "A", paths: ["A"] });
	await s.rt.wait("all");
	await s.rt.resolve({ action: "accept", task: "B" });
	assert.equal(state(s.rt, "B"), "DONE");
	await s.rt.resolve({ action: "recheck", task: "A" });
	await s.rt.wait("all");
	assert.equal(s.rt.snapshot!.published[`A:${s.rt.normalize("A")}`]?.revision, "A@r1");
	assert.equal(s.rt.snapshot!.tasks.B.accepted?.revision, "B@r1");
	assert.equal(s.calls.length, 2);
});

const charged = (cost: number) => ({ ...emptyUsage(), input: 100, output: 10, turns: 1, cost });

test("trial accounting separates elapsed from overlapping work, retry and root usage", async () => {
	const { rt } = await setup({});
	await rt.observeRoot("p/m", charged(0.0548), 10, "medium");
	rt.trial.toolError();
	const d = structuredClone(rt.snapshot!);
	d.project.rootUsage = charged(0.0548);
	const now = Date.now();
	for (const [i, cost] of [0.1, 0.15, 0.0256].entries()) {
		const a = ops.enqueue(d, { purpose: "consult", role: "large", cwd: ".", runtime: "fixture", brief: "secret prompt" });
		Object.assign(a, { model: "p/sol", thinking: "high", status: i ? "SUCCEEDED" : "FAILED",
			startedAt: new Date(now - (i === 2 ? 500 : 1000)).toISOString(), endedAt: new Date(now - (i === 0 ? 500 : 0)).toISOString(),
			usage: charged(cost), error: "secret credential" });
	}
	const report = rt.trial.summary(d, true);
	assert.equal(report.complete, true);
	assert.equal(report.workers.length, 3);
	assert.equal(report.root[0].toolErrors, 1);
	assert.ok(Math.abs(report.apiEquivalent - 0.3304) < 1e-8);
	assert.equal(report.workerMs, 2000);
	assert.ok(report.elapsedMs < report.workerMs);
	assert.doesNotMatch(JSON.stringify(report), /secret/);
	delete d.attempts.d2.usage;
	assert.equal(rt.trial.summary(d, true).complete, false);
	delete d.attempts.d2;
	assert.equal(rt.trial.summary(d, true).complete, false);
});

test("consult routing replays both shared-input batches and preserves distinct work and requested reviews", async () => {
	const { rt, calls } = await setup({});
	const q = (role: string, task: string) => ({ role, task: task + " in /app/data/train.tsv" });
	const first = [q("small-scout", "Analyze ordered sound changes"), q("medium", "Infer cascade"), q("small-scout", "Investigate vowels")];
	const second = [q("large", "Solve sound change cascade"), q("medium", "Infer consonants"), q("medium", "Infer vowels")];
	assert.match((await rt.delegate(first)).text, /One scout/);
	assert.match((await rt.delegate(second)).text, /strong reasoner/);
	assert.deepEqual(calls.map((c) => c.worker), ["small-scout-1", "large-1"]);
	assert.equal((await rt.delegate(second, { distinct: "independent vowel and consonant analyses plus synthesis" })).count, 3);
	assert.equal((await rt.delegate(first, { independentReview: true })).count, 3);
	assert.equal((await rt.delegate([q("small-scout", "count rows")], { size: "xs" })).count, 0);
	assert.ok(rt.trial.routes[0].estimates.single.C < rt.trial.routes[0].estimates.batch.C);
	assert.ok(rt.trial.routes[0].estimates.single.T > 0);
});

test("first consultation delivers once, remaining result can be collected or cancelled with usage", { timeout: 8000 }, async () => {
	for (const cancel of [false, true]) {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const { rt } = await setup({
			"consult:large": async (d) => {
				if (d.signal?.aborted) release();
				d.signal?.addEventListener("abort", release);
				await gate;
				return { output: "slow result", usage: charged(0.04) };
			},
			"consult:medium": () => ({ output: "fast result" }),
		});
		const first = await rt.delegate([{ role: "large", task: "slow" }, { role: "medium", task: "fast" }], { wait: "first" });
		assert.match(first.text, /fast result/);
		assert.doesNotMatch(first.text, /slow result/);
		assert.deepEqual(first.outstanding, ["d1"]);
		if (!cancel) release();
		const later = await rt.collect(["d1", "d1"], cancel ? "cancel" : "all");
		assert.equal(later.count, 1);
		assert.match(later.text, cancel ? /CANCELLED/ : /slow result/);
		assert.equal((await rt.collect(["d1", "d2"])).count, 0);
		assert.equal(rt.snapshot!.workers["large-1"].busy, false);
		assert.equal(rt.usage(rt.snapshot!).cost, 0.04);
		assert.equal(rt.snapshot!.attempts.d1.status, cancel ? "CANCELLED" : "SUCCEEDED");
		assert.match(await rt.consult({ role: "large", task: "reuse", worker: "large-1" }), /large-1 ok/);
	}
});

test("consult cancellation cannot target required implementation or verification", async () => {
	const { rt } = await setup({ verify: () => ok("verified", [{ id: "c1", result: "PASS" }]) });
	await rt.plan({ tasks: [{ ...checkedTask("A"), risk: "high" }] });
	await rt.execute();
	assert.equal((await rt.collect(["d1","d2","d3"], "cancel")).count, 0);
	await rt.wait("all");
	assert.ok(Object.values(rt.snapshot!.attempts).some((a) => a.purpose === "verify" && a.status === "SUCCEEDED"));
	assert.equal(state(rt, "A"), "SUBMITTED");
});

const equivalentBudget = { mode: "api-equivalent" as const, cost: 0.30, seconds: 0, tokens: 0 };

test("API-equivalent budget includes subscription, root before a plan, mixed billing and restart", async () => {
	for (const mixed of [false, true]) {
		const { rt, calls } = await setup({ consult: () => ({ usage: charged(0.2756) }) },
			{ billing: { p: "subscription" }, budget: equivalentBudget });
		await rt.observeRoot(mixed ? "api/m" : "p/m", charged(0.0548), 5);
		await rt.consult({ role: "large", task: "reason" });
		const spent = rt.spent(rt.snapshot!);
		assert.equal(spent.cost, mixed ? 0.0548 : 0);
		assert.ok(Math.abs(spent.cost + spent.subscription! - 0.3304) < 1e-8);
		assert.match(rt.overBudget(rt.snapshot!)!, /0.33/);
		assert.match(await rt.consult({ role: "large", task: "optional" }), /queue held/);
		assert.equal(calls.length, 1);
		await rt.shutdown();
		const again = new Runtime({ cwd: rt.cwd, stateDir: rt.stateDir, config: rt.config, roles: rt.roles });
		await again.init();
		assert.match(again.overBudget(again.snapshot!)!, /0.33/);
		await again.shutdown();
	}
});

test("API-equivalent budget holds unknown prices, concurrent consultations and retries", async () => {
	const { rt } = await setup({}, { budget: equivalentBudget });
	await rt.observeRoot("p/m", { ...charged(0), unpriced: 1 }, 5);
	assert.match(rt.overBudget(rt.snapshot!)!, /unknown/);
	const limited = { budget: { ...equivalentBudget, cost: 0.01 }, billing: { p: "subscription" as const } };
	const concurrent = await setup({ consult: async () => {
		await sleep(40);
		return { usage: charged(0.011) };
	} }, limited);
	await concurrent.rt.delegate([{ role: "medium", task: "factor" }, { role: "medium", task: "parse" }]);
	assert.equal(concurrent.calls.length, 1);
	const retry = await setup({ implement: () => ({ ...ok(), usage: charged(0.011) }) }, limited);
	await retry.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "fails", check: "false" }] }] });
	await retry.rt.execute();
	await retry.rt.wait("all", undefined, 2000);
	assert.equal(retry.calls.length, 1);
	assert.match(retry.rt.overBudget(retry.rt.snapshot!)!, /cost/);
});

const decision = JSON.stringify({
	status: "decision", decision: "Exclude diagonal terms", rationale: "Distinct pairs only",
	implementation_guidance: "Use i != j", assumptions: ["IID"], validation: "Check n=2",
});
const mmd = {
	question: "Determine the unbiased MMD estimator.", observed: 0.0389099, expected_range: [0.005, 0.025],
	evidence: [{ source: "estimator.py", lines: [2, 2] }], deliverable: { formula: true, implementation_guidance: true },
};

test("embedding: Terra submits verified Luna evidence to tool-free Sol, with no automatic correction or cost cap", async () => {
	const s = await setup({
		"consult:small-scout": (d) => {
			assert.match(d.role.prompt, /Extract evidence/);
			return { output: JSON.stringify({ evidence: mmd.evidence, observed: mmd.observed }) };
		},
		"consult:large": (d) => {
			assert.deepEqual(d.role.tools, []);
			assert.equal(d.role.context, false);
			assert.equal(d.noTools, true);
			assert.equal(d.structured, false);
			assert.equal(d.role.thinking, "medium");
			assert.doesNotMatch(d.task, /irrelevant/);
			assert.match(d.task, /mean\(kernel\)/);
			return { output: decision, usage: charged(0.09) };
		},
	}, { preset: "codex", solEffort: "medium-first" });
	await s.write("estimator.py", "# irrelevant\nreturn mean(kernel)\n# irrelevant");
	const result = await s.rt.delegate([{ role: "small-scout", task: mmd.question, prepareEvidence: true }]);
	const evidence = JSON.parse(result.text.split("\n").find((l) => l.startsWith("{"))!).evidence;
	assert.equal(evidence[0].excerpt, "return mean(kernel)");
	assert.equal(evidence[0].digest.length, 64);
	const response = await s.rt.delegate([{ role: "large", consultation: { ...mmd, evidence }, candidateCheck: "false" }]);
	assert.match(response.text, /Exclude diagonal terms/);
	assert.match(response.text, /Candidate check FAIL/);
	assert.match(response.text, /0.090000 API-equivalent/);
	assert.equal(s.calls.length, 2);
	assert.equal(s.rt.trial.checkedConsults[0].result, "fail");
	const report = s.rt.trial.summary(s.rt.snapshot!);
	assert.deepEqual(report.workers.map((w) => w.origin), ["evidence", "packet"]);
	assert.equal(report.workers[1].consultationResult, "decision");
	assert.ok(report.workers[1].packetBytes! > 0);
	assert.doesNotMatch(JSON.stringify(report), /mean\(kernel\)|estimator\.py|Exclude diagonal/);
	await s.write("estimator.py", "# drift\nreturn mean(kernel)");
	assert.match(await s.rt.consult({ role: "large", consultation: { ...mmd, evidence } }), /Stale evidence/);
	assert.equal(s.calls.length, 2);
});

test("ontology: a request for more original evidence returns to Terra and resumes only the same question", async () => {
	const s = await setup({ consult: (_d, n) => ({ output: n === 1
		? JSON.stringify({ status: "needs_evidence", requests: ["schema line 2"] }) : decision }) }, { preset: "codex" });
	await s.write("schema", "subClassOf\ninverseOf");
	const packet = { question: "Which relation is transitive?", deliverable: { relation: true }, evidence: [{ source: "schema", lines: [1,1] }] };
	const first = await s.rt.delegate([{ role: "large", consultation: packet, candidateCheck: "false" }]);
	assert.match(first.text, /needs_evidence/);
	assert.doesNotMatch(first.text, /Candidate check/);
	assert.equal(s.calls.length, 1);
	const followup = { role: "large", worker: s.calls[0].worker, consultation: { ...packet, evidence: [{ source: "schema", lines: [2,2] }] } };
	assert.match(await s.rt.consult({ ...followup, consultation: { ...packet, question: "Another question" } }), /same question/);
	assert.match(await s.rt.consult(followup), /decision/);
	assert.equal(s.calls[1].worker, s.calls[0].worker);
	assert.doesNotMatch(s.calls[1].brief, /subClassOf/);
	assert.match(s.calls[1].brief, /inverseOf/);
	await s.write("schema", "changed\ninverseOf");
	assert.match(await s.rt.consult(followup), /Stale evidence/);
	assert.equal(s.calls.length, 2);
});

test("Sol requires packets even for aliases, retries, stale queued requests and forced review", async () => {
	const s = await setup({ consult: () => ({ output: "malformed" }) },
		{ preset: "codex", roles: { medium: { model: "other/gpt-6.2-sol" } } });
	await s.write("estimator.py", "first\nsecond");
	for (const role of ["medium", "large"]) {
		assert.match(await s.rt.consult({ role, task: "explore" }), /packet/);
		assert.equal((await s.rt.delegate([{ role, task: "explore" }], { independentReview: true })).count, 0);
		assert.match(await s.rt.consult({ role, consultation: { ...mmd, evidence: [] } }), /packet/);
		assert.match(await s.rt.consult({ role, consultation: { ...mmd, deliverable: {} } }), /packet/);
		assert.match(await s.rt.consult({ role, consultation: mmd, requiredTools: ["read"] }), /packet/);
	}
	await s.rt.plan({ tasks: [checkedTask("A")] });
	await assert.rejects(s.rt.resolve({ action: "retry", role: "medium", task: "A" }), /packet/);
	const attempt = await s.rt.mutate((d) => ops.enqueue(d, {
		purpose: "consult", role: "large", brief: "explore", cwd: s.dir, runtime: s.rt.ledger.runtime,
	}));
	await s.rt.pump();
	assert.equal(s.rt.snapshot!.attempts[attempt.id].status, "CANCELLED");
	assert.equal(s.calls.length, 0);
	assert.match(await s.rt.consult({ role: "medium", consultation: mmd }), /Invalid consultation response/);
	assert.equal(s.calls.length, 1);
});

test("automatic recovery cannot invoke a Sol advisor", async () => {
	const s = await setup({ implement: () => ok() }, { preset: "codex", advisor: "large", escalateAfter: 1, retries: 1 });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "bad", check: "false" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.deepEqual(s.calls.map((c) => c.purpose), ["implement", "implement"]);
});

test("isolated rework keeps the worker path and restores a full assignment when its session is missing", async () => {
	for (const missing of [false, true]) {
		const dirs: string[] = [];
		const s = await setup({ implement: async (d, n) => {
			dirs.push(d.cwd);
			await writeFile(join(d.cwd, "A"), n === 1 ? "bad" : "good");
			return { ...ok(), ...(missing ? { session: undefined } : {}) };
		} });
		await s.rt.plan({ tasks: [{ ...checkedTask("A"), isolate: true, criteria: [{ text: "good", check: "grep good A" }] }] });
		await s.rt.execute();
		await s.rt.wait("all");
		assert.equal(state(s.rt, "A"), "DONE", s.rt.status());
		assert.equal(dirs.length, 2);
		assert.equal(dirs[0], dirs[1]);
		assert.equal(s.calls[1].brief.includes("Goal: A"), missing);
		assert.match(s.calls[1].brief, /Previous attempt did not pass/);
		assert.equal(s.rt.snapshot!.attempts.d2.sessionMode, missing ? "missing" : "resumed");
	}
});

test("a changed implementation model gets a new worker and a full brief", async () => {
	const s = await setup({}, { retries: 0 });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "fails", check: "false" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	s.rt.roles.set("small", { ...s.rt.roles.get("small")!, model: "p/another" });
	await s.rt.resolve({ action: "retry", task: "A", note: "fix it" });
	await s.rt.wait("all");
	assert.notEqual(s.calls[0].worker, s.calls[1].worker);
	assert.match(s.calls[1].brief, /Goal: A/);
	assert.equal(s.rt.snapshot!.attempts.d2.sessionMode, "incompatible");
});

test("a failed check with uneconomical rework never buys advisory reasoning", async () => {
	const s = await setup({}, { escalateAfter: 1, retries: 2 });
	const key = smallKey(s.rt);
	s.rt.profiles.data.workers[key] = { ...s.rt.profiles.worker(key), rework: { ok: 0, n: 50 } };
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "fails", check: "false" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "FAILED");
	assert.deepEqual(s.calls.map((c) => c.purpose), ["implement"]);
});

test("legacy negative verifier results route only explicit defects back to the owner", async () => {
	const s = await setup({
		verify: (_d, n) => n === 1 ? { completion: {
			status: "failed", summary: "empty vector accepted",
			criteria: [{ id: "c1", result: "FAIL", location: "dist.py:12", note: "expected ValueError" }, { id: "c2", result: "PASS" }],
			probes: [{ criterion: "c1", command: "test -f repaired" }],
			unresolved: ["defect: missing validation for zero features"],
		} } : ok("verified", [{ id: "c1", result: "PASS" }, { id: "c2", result: "PASS" }]),
	}, { probes: "off", retries: 1 });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "substantial", criteria: ["dimensions", "normalization"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	const impl = s.calls.filter((c) => c.purpose === "implement");
	assert.equal(impl.length, 2, s.rt.status());
	assert.equal(impl[0].worker, impl[1].worker);
	assert.match(impl[1].brief, /dist.py:12.*expected ValueError[\s\S]*test -f repaired/);
	const d = s.rt.snapshot!;
	assert.equal(state(s.rt, "A"), "DONE");
	const first = Object.values(d.evidence).filter((e) => e.revision === "A@r1");
	assert.ok(first.some((e) => e.result === "FAIL"));
	assert.ok(!first.some((e) => e.result === "PASS"));
	const attempt = first.find((e) => e.result === "FAIL")!.source.attempt!;
	assert.match(await s.rt.inspect(attempt, undefined, "diagnostic"), /dist.py:12[\s\S]*test -f repaired/);
	assert.doesNotMatch(await s.rt.inspect(attempt), /jsonl|brief|usage/);
	assert.match(await s.rt.inspect(attempt, undefined, "full"), /t.jsonl/);
});

test("failed reviews without verdicts remain blocked and expose bounded diagnostics", async () => {
	const s = await setup({ verify: () => ({ completion: {
		status: "failed", summary: "review interrupted", unresolved: ["defect: unexpected output", "x".repeat(5000)],
	}, observed: [{ command: "test -f A", ok: false }] }) }, { probes: "off" });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "substantial", criteria: ["output"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "BLOCKED");
	const line = await s.rt.inspect("A");
	assert.match(line, /d\d+ verify.*review interrupted[\s\S]*unexpected output/);
	assert.ok(line.length < 1500);
	assert.doesNotMatch(line, /jsonl|history:/);
	assert.match(s.rt.guard("A")!, /takeover/);
	await assert.rejects(s.rt.resolve({ action: "takeover", task: "A" }), /reason/);
	await s.rt.resolve({ action: "takeover", task: "A", note: "owner unavailable" });
	assert.equal(s.rt.guard("A"), undefined);
	await s.write("A", "repaired");
	await s.rt.resolve({ action: "recheck", task: "A" });
	await s.rt.wait("all");
	assert.ok(s.rt.snapshot!.revisions["A@r2"].authors.includes("root"));
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("a missing command preserves pending checks and consumes no implementation retry", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), criteria: [{ text: "check", check: "unavailable_orch_launcher_4682" }] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.match(await s.rt.inspect("A"), /check environment x1/);
	assert.equal(s.rt.snapshot!.tasks.A.retries, 0);
	assert.deepEqual(s.rt.snapshot!.revisions["A@r1"].pendingChecks, ["c1"]);
	assert.equal(Object.keys(s.rt.snapshot!.evidence).length, 0);
	assert.equal(s.calls.length, 1);
	assert.doesNotMatch(await s.rt.finalize(), /project COMPLETED/);
});

test("Python preflight preserves paths, arguments and an explicit interpreter", async () => {
	const { pythonCheck } = await import("../extensions/orchestrator/runtime.ts");
	const { chmod } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "launch-"));
	const check = (cmd: string) => pythonCheck(cmd, dir, dir);
	assert.throws(() => check("python -m unittest"), /Missing check launcher/);
	await writeFile(join(dir, "python3"), "");
	await chmod(join(dir, "python3"), 0o755);
	assert.equal(check("python -c 'print(\"python\")'"), "python3 -c 'print(\"python\")'");
	assert.equal(check(".venv/bin/python a"), ".venv/bin/python a");
	assert.equal(check("echo python"), "echo python");
	await writeFile(join(dir, "python"), "");
	await chmod(join(dir, "python"), 0o755);
	assert.equal(check("python -m unittest"), "python -m unittest");
});

test("incomplete positive reviews cannot supply passing evidence even below high risk", async () => {
	const s = await setup({ verify: () => ok("partial", [{ id: "c1", result: "PASS" }]) }, { probes: "off" });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), risk: "substantial", criteria: ["one", "two"] }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "BLOCKED");
	assert.equal(Object.keys(s.rt.snapshot!.evidence).length, 0);
	assert.match(s.calls.filter((c) => c.purpose === "verify")[1].brief, /Previous report.*incomplete verdict/);
});

test("minimal final check failures include an execution reference instead of repeating the script", async () => {
	const s = await setup({});
	await s.rt.plan({ tasks: [checkedTask("A")], checks: ["# long script\necho wrong; exit 1"] });
	await s.rt.execute();
	await s.rt.wait("all");
	const out = await s.rt.finalize({ detail: "minimal" });
	assert.match(out, /final final1 FAIL \(exit 1\) x\d+\nwrong/);
	assert.doesNotMatch(out, /long script|project COMPLETED/);
});

test("private worktree merges omit generated bytecode while retaining source", async () => {
	const s = await setup({ implement: async (d) => {
		await mkdir(join(d.cwd, "__pycache__"));
		await writeFile(join(d.cwd, "__pycache__/temp.pyc"), "generated");
		await writeFile(join(d.cwd, "A"), "ok");
		return ok();
	} });
	await s.rt.plan({ tasks: [{ ...checkedTask("A"), isolate: true }] });
	await s.rt.execute();
	await s.rt.wait("all");
	assert.equal(state(s.rt, "A"), "DONE", s.rt.status());
	assert.equal(await readFile(join(s.dir, "A"), "utf8"), "ok");
	assert.equal(existsSync(join(s.dir, "__pycache__/temp.pyc")), false);
});
