import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	acceptanceGaps,
	activeProbes,
	criterionKind,
	emptyLedger,
	explainBlocked,
	Ledger,
	type LedgerData,
	LedgerError,
	migrateV1,
	ops,
	projectGaps,
	summary,
	taskState,
	unsatisfiable,
	validate,
} from "../extensions/orchestrator/ledger.ts";

const RT = "rt-test";
const ctx = { normalize: (p: string) => p.replace(/^\.\//, "").replace(/\/+$/, "") };

function fresh(): LedgerData {
	const d = emptyLedger();
	ops.plan(
		d,
		{
			tasks: [
				{ id: "A", goal: "producer", criteria: ["builds", { id: "tests", text: "tests pass", check: "npm test" }], write: ["src/a"] },
				{ id: "B", goal: "consumer", criteria: ["works"], hard: ["A"], write: ["src/b"] },
			],
		},
		ctx,
	);
	return d;
}

/** Run an implement attempt for `id` to a submitted revision with given outputs digest. */
function implement(d: LedgerData, id: string, outputs = "o1", worker?: string, outputPaths?: string[]) {
	const a = ops.enqueue(d, { task: id, purpose: "implement", role: "small", worker, brief: "b", cwd: "/w", runtime: RT });
	assert.equal(ops.start(d, a.id, RT).busy, undefined);
	ops.complete(d, a.id, RT, { ok: true });
	const rev = ops.submit(d, { task: id, attempt: a.id, outputs, outputCount: 1, outputPaths, inputs: "", changed: ["src/x"], cwd: "/w" });
	return { a: d.attempts[a.id], rev };
}

function check(d: LedgerData, task: string, crit: string, rev: string, exitCode = 0) {
	const x = ops.execution(d, { command: "npm test", cwd: "/w", exitCode, ms: 1, task, revision: rev });
	return ops.evidence(d, { task, criterion: crit, result: exitCode === 0 ? "PASS" : "FAIL", method: "check", by: "runtime", kind: "observed", source: { exec: x.id } });
}

function assess(d: LedgerData, task: string, crit: string, attempt: string, result: "PASS" | "FAIL" = "PASS") {
	const a = d.attempts[attempt];
	return ops.evidence(d, { task, criterion: crit, result, method: "inspect", by: a.worker, kind: "assessment", source: { attempt } });
}

test("plan validates everything at once and rejects without partial effects", () => {
	const d = emptyLedger();
	assert.throws(
		() =>
			ops.plan(
				d,
				{
					tasks: [
						{ id: "bad id!", goal: "x", criteria: ["c"] },
						{ id: "X", goal: "", criteria: [] },
						{ id: "Y", goal: "y", criteria: ["c", { id: "c1", text: "dup" }], hard: ["Z"] },
					],
				},
				ctx,
			),
		(err: Error) => {
			assert.match(err.message, /plan rejected \(\d+\)/);
			for (const m of [/bad id/, /goal required/, /at least one acceptance criterion/, /duplicate criterion c1/, /unknown dependency Z/]) assert.match(err.message, m);
			return true;
		},
	);
	assert.equal(Object.keys(d.tasks).length, 0);
});

test("cycles introduced within a plan or by amendment are rejected", () => {
	const d = emptyLedger();
	assert.throws(() => ops.plan(d, { tasks: [{ id: "P", goal: "p", criteria: ["c"], hard: ["Q"] }, { id: "Q", goal: "q", criteria: ["c"], hard: ["P"] }] }, ctx), /cycle/);
	const d2 = fresh();
	assert.throws(() => ops.plan(d2, { tasks: [{ id: "A", goal: "producer", criteria: ["builds"], hard: ["B"] }] }, ctx), /cycle A -> B -> A|cycle B -> A -> B/);
});

test("READY is derived from dependency satisfaction; queued is distinct from running", () => {
	const d = fresh();
	assert.equal(taskState(d, d.tasks.A), "READY");
	assert.equal(taskState(d, d.tasks.B), "WAITING");
	assert.deepEqual(explainBlocked(d, d.tasks.B), ["A: READY"]);
	assert.throws(() => ops.enqueue(d, { task: "B", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT }), /hard deps unsatisfied/);
	const a = ops.enqueue(d, { task: "A", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	assert.equal(taskState(d, d.tasks.A), "QUEUED");
	ops.start(d, a.id, RT);
	assert.equal(taskState(d, d.tasks.A), "RUNNING");
	assert.throws(() => ops.enqueue(d, { task: "A", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT }), /already queued\/running/);
});

test("locks are per attempt, acquired at start, conflicts keep the attempt queued", () => {
	const d = emptyLedger();
	ops.plan(d, { tasks: [{ id: "X", goal: "x", criteria: ["c"], write: ["src"] }, { id: "Y", goal: "y", criteria: ["c"], write: ["src/y"] }] }, ctx);
	const x = ops.enqueue(d, { task: "X", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	const y = ops.enqueue(d, { task: "Y", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	ops.start(d, x.id, RT);
	const r = ops.start(d, y.id, RT);
	assert.ok(r.busy, "overlapping writer waits");
	assert.equal(d.attempts[y.id].status, "QUEUED");
	// A stale/foreign completion cannot release another attempt's locks.
	assert.equal(ops.complete(d, y.id, RT, { ok: true }).accepted, false);
	assert.equal(ops.complete(d, x.id, "other-runtime", { ok: true }).accepted, false);
	assert.equal(d.locks.length, 1);
	ops.complete(d, x.id, RT, { ok: true });
	assert.equal(d.locks.length, 0);
	assert.equal(ops.start(d, y.id, RT).busy, undefined);
	// Repeated completion is idempotent.
	ops.complete(d, y.id, RT, { ok: true });
	assert.match(ops.complete(d, y.id, RT, { ok: true }).event, /already SUCCEEDED/);
});

test("submissions require the owning, succeeded, current attempt", () => {
	const d = fresh();
	const a = ops.enqueue(d, { task: "A", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	ops.start(d, a.id, RT);
	assert.throws(() => ops.submit(d, { task: "A", attempt: a.id, outputs: "o", outputCount: 0, inputs: "", changed: [], cwd: "" }), /RUNNING; cannot submit/);
	ops.cancelAttempt(d, a.id, "user");
	assert.throws(() => ops.submit(d, { task: "A", attempt: a.id, outputs: "o", outputCount: 0, inputs: "", changed: [], cwd: "" }), /CANCELLED/);
	const { a: a2, rev } = implement(d, "A");
	assert.throws(() => ops.submit(d, { task: "A", attempt: a2.id, outputs: "o", outputCount: 0, inputs: "", changed: [], cwd: "" }), /already submitted/);
	assert.throws(() => ops.submit(d, { task: "B", attempt: a2.id, outputs: "o", outputCount: 0, inputs: "", changed: [], cwd: "" }), /not an implementation of B|is WAITING|hard/);
	assert.equal(rev.id, "A@r1");
	assert.equal(d.tasks.A.attempts.length, 2, "cancelled attempt preserved");
	assert.equal(d.attempts[a.id].status, "CANCELLED");
});

test("revisions are immutable; resubmission supersedes and old evidence never applies", () => {
	const d = fresh();
	const { a, rev: r1 } = implement(d, "A", "o1");
	check(d, "A", "tests", r1.id);
	assess(d, "A", "c1", a.id);
	assert.deepEqual(acceptanceGaps(d, d.tasks.A), []);
	const { rev: r2 } = implement(d, "A", "o2", a.worker);
	assert.equal(d.revisions[r1.id].status, "superseded");
	assert.notEqual(r1.identity, r2.identity);
	const gaps = acceptanceGaps(d, d.tasks.A);
	assert.ok(gaps.some((g) => /c1: no PASS @A@r2/.test(g)), gaps.join(";"));
	assert.throws(() => ops.accept(d, "A", r1.id), /A@r1 is superseded/);
});

test("evidence needs provenance: fabricated workers, mismatched executions and implicit candidates are rejected", () => {
	const d = fresh();
	const { a, rev } = implement(d, "A");
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "c1", result: "PASS", method: "x", by: "small-9", kind: "assessment", source: {} }), /registered dispatch/);
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "c1", result: "PASS", method: "x", by: "small-9", kind: "assessment", source: { attempt: a.id } }), /run by small-1, not small-9/);
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "c1", result: "PASS", method: "x", by: "root", kind: "assessment", source: { root: true } }), /explicit, verified revision/);
	const x = ops.execution(d, { command: "npm test", cwd: "/w", exitCode: 1, ms: 1, task: "A", revision: rev.id });
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "tests", result: "PASS", method: "c", by: "runtime", kind: "observed", source: { exec: x.id } }), /contradicts PASS/);
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "nope", result: "PASS", method: "c", by: "runtime", kind: "observed", source: { exec: x.id } }), /unknown criterion nope/);
	const unbound = ops.execution(d, { command: "ls", cwd: "/w", exitCode: 0, ms: 1 });
	assert.throws(() => ops.evidence(d, { task: "A", criterion: "tests", result: "PASS", method: "c", by: "runtime", kind: "observed", source: { exec: unbound.id } }), /not bound to a revision/);
});

test("independent PASS cannot hide applicable failing evidence; dismissal is explicit", () => {
	const d = emptyLedger();
	ops.plan(d, { tasks: [{ id: "H", goal: "auth", criteria: ["rejects bad tokens"], risk: "high", write: ["auth"] }] }, ctx);
	const { a, rev } = implement(d, "H");
	const self = assess(d, "H", "c1", a.id, "FAIL");
	const v = ops.enqueue(d, { task: "H", purpose: "verify", role: "small-scout", brief: "", cwd: "", runtime: RT });
	ops.start(d, v.id, RT);
	ops.complete(d, v.id, RT, { ok: true, completion: { status: "success", summary: "verified" } });
	assess(d, "H", "c1", v.id, "PASS");
	const gaps = acceptanceGaps(d, d.tasks.H);
	assert.ok(gaps.some((g) => g.includes(`unresolved FAIL ${self.id}`)), gaps.join(";"));
	assert.throws(() => ops.accept(d, "H"), /unresolved FAIL/);
	ops.resolveEvidence(d, self.id, "self-test used a stale fixture");
	assert.deepEqual(acceptanceGaps(d, d.tasks.H), []);
	ops.accept(d, "H");
	assert.equal(taskState(d, d.tasks.H), "DONE");
	assert.equal(d.revisions[rev.id].status, "accepted");
});

test("high risk requires a completed non-author verification and independent evidence", () => {
	const d = emptyLedger();
	ops.plan(d, { tasks: [{ id: "H", goal: "auth", criteria: ["rejects bad tokens"], risk: "high", write: ["auth"] }] }, ctx);
	const { a } = implement(d, "H");
	assess(d, "H", "c1", a.id, "PASS");
	const gaps = acceptanceGaps(d, d.tasks.H);
	assert.ok(gaps.some((g) => /c1: no independent PASS/.test(g)));
	assert.ok(gaps.some((g) => /no completed independent verification/.test(g)));
	assert.throws(() => ops.enqueue(d, { task: "H", purpose: "verify", role: "small", worker: a.worker, brief: "", cwd: "", runtime: RT }), /busy|authored/);
});

test("substantial tasks need independent evidence only for model-assessed criteria", () => {
	const d = emptyLedger();
	ops.plan(d, { tasks: [{ id: "S", goal: "s", risk: "substantial", criteria: [{ id: "t", text: "tests", check: "npm test" }, "readable"], write: ["s"] }] }, ctx);
	const { a, rev } = implement(d, "S");
	check(d, "S", "t", rev.id);
	assess(d, "S", "c2", a.id);
	assert.deepEqual(acceptanceGaps(d, d.tasks.S), ["c2: no independent PASS @S@r1"]);
});

test("accepting unlocks consumers which pin producer revisions; reopen invalidates transitively", () => {
	const d = fresh();
	ops.plan(d, { tasks: [{ id: "C", goal: "c", criteria: ["ok"], hard: ["B"], write: ["src/c"] }] }, ctx);
	const { a, rev } = implement(d, "A");
	check(d, "A", "tests", rev.id);
	assess(d, "A", "c1", a.id);
	ops.accept(d, "A");
	assert.equal(taskState(d, d.tasks.B), "READY");
	const b = implement(d, "B");
	assert.deepEqual(d.revisions[b.rev.id].dependencies, { A: "A@r1" });
	assess(d, "B", "c1", b.a.id);
	ops.accept(d, "B");
	const c = implement(d, "C");
	assess(d, "C", "c1", c.a.id);
	ops.accept(d, "C");
	const r = ops.reopen(d, "A", "contract wrong");
	assert.match(r.event, /reopened/);
	assert.equal(taskState(d, d.tasks.A), "READY");
	assert.equal(taskState(d, d.tasks.B), "WAITING", "B lost acceptance");
	assert.equal(taskState(d, d.tasks.C), "WAITING", "transitive");
	assert.equal(d.revisions["B@r1"].status, "stale");
	assert.ok(d.tasks.C.history.some((h) => /reopened/.test(h.event)));
});

test("a running consumer is marked stale when its input is invalidated; identical outputs are reused", () => {
	const d = fresh();
	const { a, rev } = implement(d, "A", "same");
	check(d, "A", "tests", rev.id);
	assess(d, "A", "c1", a.id);
	ops.accept(d, "A");
	const bq = ops.enqueue(d, { task: "B", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	ops.start(d, bq.id, RT);
	const r = ops.reopen(d, "A", "bug");
	assert.deepEqual(r.restart, [bq.id]);
	assert.ok(d.attempts[bq.id].stale);
	ops.complete(d, bq.id, RT, { ok: true });
	assert.throws(() => ops.submit(d, { task: "B", attempt: bq.id, outputs: "x", outputCount: 0, inputs: "", changed: [], cwd: "" }), /stale/);
});

test("criteria changes bump the spec version and invalidate evidence and acceptance", () => {
	const d = fresh();
	const { a, rev } = implement(d, "A");
	check(d, "A", "tests", rev.id);
	assess(d, "A", "c1", a.id);
	ops.accept(d, "A");
	ops.plan(d, { tasks: [{ id: "A", goal: "producer", criteria: ["builds cleanly", { id: "tests", text: "tests pass", check: "npm test" }], write: ["src/a"] }] }, ctx);
	assert.equal(d.tasks.A.specVersion, 2);
	assert.equal(d.tasks.A.criteria[0].version, 2);
	assert.equal(d.tasks.A.criteria[1].version, 1, "unchanged criterion keeps its version");
	assert.equal(taskState(d, d.tasks.A), "READY");
	assert.equal(d.revisions[rev.id].status, "rejected");
});

test("cancellation is atomic, keeps history, and blocks project completion when required", () => {
	const d = fresh();
	const a = ops.enqueue(d, { task: "A", purpose: "implement", role: "small", brief: "", cwd: "", runtime: RT });
	ops.start(d, a.id, RT);
	const r = ops.cancel(d, "A", "not needed");
	assert.deepEqual(r.abort, [a.id]);
	assert.equal(d.attempts[a.id].status, "CANCELLED");
	assert.equal(d.locks.length, 0);
	assert.equal(d.workers[d.attempts[a.id].worker].busy, false);
	assert.ok(unsatisfiable(d, d.tasks.B));
	assert.match(explainBlocked(d, d.tasks.B).join(), /CANCELLED \(unsatisfiable\)/);
	assert.ok(projectGaps(d).some((g) => /A CANCELLED \(required/.test(g)));
	assert.throws(() => ops.finish(d, "COMPLETED"), /project incomplete/);
	assert.throws(() => ops.finish(d, "FAILED"), /needs a reason/);
	assert.match(ops.finish(d, "FAILED", "requirement dropped"), /project FAILED/);
});

test("rollback restores an earlier revision only when the workspace matches it", () => {
	const d = fresh();
	const { a, rev: r1 } = implement(d, "A", "o1");
	implement(d, "A", "o2", a.worker);
	assert.throws(() => ops.rollback(d, "A", r1.id, "o2"), /workspace outputs differ/);
	ops.rollback(d, "A", r1.id, "o1");
	assert.equal(d.tasks.A.candidate, r1.id);
	assert.equal(d.revisions["A@r2"].status, "superseded");
});

test("root-authored resubmission registers root as an author", () => {
	const d = fresh();
	implement(d, "A", "o1");
	const r = ops.submit(d, { task: "A", outputs: "o-root", outputCount: 1, inputs: "", changed: [], cwd: "/w", author: "root", reason: "manual fix" });
	assert.deepEqual(r.authors, ["small-1", "root"]);
	assert.ok(d.tasks.A.implementors.includes("root"));
});

test("artifact dependencies unlock on publication before the producer is accepted", () => {
	const d = emptyLedger();
	ops.plan(
		d,
		{
			tasks: [
				{ id: "S", goal: "schema+impl", criteria: [{ id: "t", text: "t", check: "x" }], write: ["db"], publish: ["db/schema.sql"] },
				{ id: "API", goal: "api", criteria: ["ok"], hard: ["S:db/schema.sql"], write: ["api"] },
			],
		},
		ctx,
	);
	assert.equal(taskState(d, d.tasks.API), "WAITING");
	const { rev } = implement(d, "S", "o1", undefined, ["db/schema.sql"]);
	check(d, "S", "t", rev.id);
	ops.publish(d, "S");
	assert.equal(taskState(d, d.tasks.API), "READY");
	assert.equal(taskState(d, d.tasks.S), "SUBMITTED");
});

test("recovery expires orphaned running attempts, adopts queued ones, frees locks", () => {
	const d = fresh();
	const a = ops.enqueue(d, { task: "A", purpose: "implement", role: "small", brief: "", cwd: "", runtime: "dead" });
	ops.start(d, a.id, "dead");
	ops.plan(d, { tasks: [{ id: "Z", goal: "z", criteria: ["c"], write: ["z"] }] }, ctx);
	const q = ops.enqueue(d, { task: "Z", purpose: "implement", role: "small", brief: "", cwd: "", runtime: "dead" });
	const out = ops.recover(d, RT);
	assert.equal(d.attempts[a.id].status, "EXPIRED");
	assert.equal(d.attempts[q.id].runtime, RT);
	assert.equal(d.locks.length, 0);
	assert.equal(taskState(d, d.tasks.A), "READY");
	assert.ok(out.length >= 2);
});

test("v1 ledgers migrate to v2; legacy evidence does not count toward acceptance", () => {
	const v1 = {
		version: 1,
		seq: 7,
		tasks: {
			T1: { id: "T1", goal: "g", required: true, risk: "routine", acceptance: ["a", "b"], hard: [], soft: [], write: ["src/"], state: "SUBMITTED", attempt: 1, implementors: ["small-1"], candidate: { snapshot: "abc", attempt: 1, by: "small-1", at: "t" }, evidence: [{ id: "T1.e1", criterion: 0, result: "PASS", method: "m", snapshot: "abc", by: "small-1", at: "t" }] },
		},
		workers: { "small-1": { role: "small", busy: true, dispatches: 1 } },
	};
	const d = migrateV1(v1);
	validate(d);
	assert.equal(d.tasks.T1.criteria[1].id, "c2");
	assert.equal(d.tasks.T1.write[0], "src");
	assert.equal(taskState(d, d.tasks.T1), "SUBMITTED");
	assert.ok(acceptanceGaps(d, d.tasks.T1).some((g) => /c1: no PASS/.test(g)));
	assert.equal(d.workers["small-1"].busy, false);
});

test("file ledger: atomic, journaled with unique ids, rolls back failed mutations, serializes", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ledger-"));
	const L = new Ledger(dir, RT);
	await L.mutate((d) => ops.plan(d, { tasks: [{ id: "A", goal: "g", criteria: ["c"] }] }, ctx));
	await assert.rejects(L.mutate((d) => ops.plan(d, { tasks: [{ id: "bad!", goal: "g", criteria: ["c"] }] }, ctx)), /plan rejected/);
	await Promise.all(["B", "C", "D", "E"].map((id) => L.mutate((d) => ops.plan(d, { tasks: [{ id, goal: id, criteria: ["c"] }] }, ctx))));
	const reloaded = new Ledger(dir, "rt-2");
	assert.equal(await reloaded.read(summary), "READY:5");
	const journal = (await readFile(join(dir, "journal.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
	assert.equal(journal.length, 5);
	assert.equal(new Set(journal.map((j) => j.id)).size, 5);
	assert.deepEqual(journal.map((j) => j.seq), [1, 2, 3, 4, 5]);
});

test("file ledger: uncommitted journal entries are reconciled, corrupt state is quarantined", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ledger-"));
	const L = new Ledger(dir, RT);
	await L.mutate((d) => ops.objective(d, "x"));
	// Simulate a crash between journal append and state rename.
	await writeFile(join(dir, "journal.jsonl"), `${await readFile(join(dir, "journal.jsonl"), "utf8")}${JSON.stringify({ id: "z", seq: 2, type: "op", text: "lost" })}\n`);
	const L2 = new Ledger(dir, "rt-2");
	assert.equal((await L2.load()).seq, 1);
	assert.ok(L2.notices.some((n) => /uncommitted seq 2/.test(n)));
	await writeFile(join(dir, "ledger.json"), "{not json");
	const L3 = new Ledger(dir, "rt-3");
	const d = await L3.load();
	assert.equal(Object.keys(d.tasks).length, 0);
	assert.ok(L3.notices.some((n) => /quarantined/.test(n)));
});

test("file ledger: a second process sees committed writes and contends on the lock", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ledger-"));
	const A = new Ledger(dir, "rt-a");
	const B = new Ledger(dir, "rt-b");
	await A.mutate((d) => ops.plan(d, { tasks: [{ id: "A", goal: "g", criteria: ["c"] }] }, ctx));
	await B.mutate((d) => ops.plan(d, { tasks: [{ id: "B", goal: "g", criteria: ["c"] }] }, ctx));
	await new Promise((r) => setTimeout(r, 20));
	await A.mutate((d) => ops.plan(d, { tasks: [{ id: "C", goal: "g", criteria: ["c"] }] }, ctx));
	const d = await new Ledger(dir, "rt-c").load();
	assert.deepEqual(Object.keys(d.tasks).sort(), ["A", "B", "C"], "no lost update across writers");
	void LedgerError;
});

test("a criterion with a check is satisfied only by observed runtime evidence, not self-report", () => {
	const d = fresh();
	const { a, rev } = implement(d, "A");
	assess(d, "A", "c1", a.id);
	assess(d, "A", "tests", a.id);
	assert.ok(acceptanceGaps(d, d.tasks.A).some((g) => /tests/.test(g)), "self-reported PASS on a checked criterion is not enough");
	check(d, "A", "tests", rev.id);
	assert.deepEqual(acceptanceGaps(d, d.tasks.A), []);
});

test("cancelling a task with a candidate rejects the candidate", () => {
	const d = fresh();
	const { a, rev } = implement(d, "A");
	assess(d, "A", "c1", a.id);
	check(d, "A", "tests", rev.id);
	ops.accept(d, "A");
	ops.reopen(d, "A", "redo");
	const r2 = implement(d, "A", "o2");
	ops.cancel(d, "A", "drop");
	assert.equal(d.revisions[r2.rev.id].status, "rejected");
	assert.equal(d.tasks.A.candidate, undefined);
});

test("staged deps: start before the producer is accepted, gate acceptance, and survive a producer reopen without a rebuild", () => {
	const d = fresh();
	ops.plan(d, { tasks: [{ id: "I", goal: "integration", criteria: ["works"], after: ["A"], write: ["src/i"] }] }, ctx);
	assert.equal(taskState(d, d.tasks.I), "READY", "staged deps never block start");
	const i = implement(d, "I", "oi");
	assess(d, "I", "c1", i.a.id);
	assert.deepEqual(acceptanceGaps(d, d.tasks.I), ["staged dep A not accepted yet"]);
	const a = implement(d, "A");
	check(d, "A", "tests", a.rev.id);
	assess(d, "A", "c1", a.a.id);
	ops.accept(d, "A");
	assert.match(acceptanceGaps(d, d.tasks.I).join(), /staged dep A @\? not pinned to @A@r1/);
	const r2 = ops.repin(d, "I")!;
	assert.equal(r2.outputs, "oi", "same code, new pins");
	assert.deepEqual(r2.dependencies, { A: "A@r1" });
	assert.deepEqual(r2.authors, i.rev.authors, "re-pinning adds no author");
	assert.equal(d.revisions[i.rev.id].status, "superseded");
	assert.deepEqual(acceptanceGaps(d, d.tasks.I), [], "the authors' self-assessment carries over");
	ops.accept(d, "I");
	ops.reopen(d, "A", "bug");
	assert.equal(d.tasks.I.phase, "open");
	assert.equal(d.revisions[r2.id].status, "superseded");
	const r3 = d.revisions[d.tasks.I.candidate!];
	assert.equal(r3.outputs, "oi", "the accepted integration code stays a candidate");
	assert.deepEqual(acceptanceGaps(d, d.tasks.I), ["staged dep A not accepted yet"]);
	assert.throws(() => ops.plan(d, { tasks: [{ id: "A", goal: "p", criteria: ["builds", { id: "tests", text: "tests pass", check: "npm test" }], after: ["I"] }] }, ctx), /cycle/);
});

test("criterion kind: explicit, or inferred only for test-existence text without a check; coverage needs no independent PASS below high risk", () => {
	assert.equal(criterionKind({ text: "Tests cover escaped commas" }), "coverage");
	assert.equal(criterionKind({ text: "Unit tests for tilde boundaries exist" }), "coverage");
	assert.equal(criterionKind({ text: "All semver behaviors implemented and tested" }), undefined, "mixed criteria stay behavior; the verifier judges behavior");
	assert.equal(criterionKind({ text: "Tests cover x", check: "npm test" }), undefined);
	assert.equal(criterionKind({ text: "parses versions", kind: "coverage" }), "coverage");
	assert.equal(criterionKind({ text: "Tests cover x", kind: "behavior" }), undefined);
	const d = emptyLedger();
	ops.plan(d, { tasks: [{ id: "S", goal: "s", risk: "substantial", criteria: [{ id: "b", text: "parses" }, { id: "cov", text: "regression tests", kind: "coverage" }], write: ["s"] }] }, ctx);
	const s1 = implement(d, "S");
	assess(d, "S", "b", s1.a.id);
	assess(d, "S", "cov", s1.a.id);
	assert.deepEqual(acceptanceGaps(d, d.tasks.S), [`b: no independent PASS @${s1.rev.id}`]);
	assert.throws(() => ops.plan(d, { tasks: [{ id: "X", goal: "x", criteria: [{ text: "y", kind: "nope" as any }] }] }, ctx), /bad kind/);
});

test("probes: independent authors only, bound to the criterion version, never on checked criteria, deduplicated", () => {
	const d = fresh();
	const a = implement(d, "A");
	assert.throws(() => ops.addProbes(d, "A", [{ criterion: "c1", command: "true" }], { by: a.a.worker, source: "design" }), /not independent/);
	const added = ops.addProbes(
		d,
		"A",
		[
			{ criterion: "c1", command: "node -e 1", decides: true },
			{ criterion: "c1", command: "node -e 1", decides: true },
			{ criterion: "tests", command: "node -e 2" },
			{ criterion: "nope", command: "x" },
		],
		{ by: "small-scout-1", source: "design" },
	);
	assert.deepEqual(added.map((p) => [p.criterion, p.decides]), [["c1", true]]);
	assert.equal(ops.addProbes(d, "A", [{ criterion: "c1", command: "node -e 3", decides: true }], { by: "small-scout-2", source: "counterexample" })[0].decides, false, "counterexamples never decide");
	assert.equal(activeProbes(d.tasks.A).length, 2);
	ops.plan(d, { tasks: [{ id: "A", goal: "producer", criteria: ["builds differently", { id: "tests", text: "tests pass", check: "npm test" }] }] }, ctx);
	assert.equal(activeProbes(d.tasks.A).length, 0, "a changed criterion retires its probes");
});

test("a final execution must match its declared command and the complete check list", () => {
	const d = emptyLedger();
	ops.plan(d, { checks: ["test -f app"] }, ctx);
	d.project.final = { workspace: "w", executions: [], at: new Date().toISOString() };
	assert.throws(() => ops.finish(d, "COMPLETED"), /final checks not run/);
	const wrong = ops.execution(d, { command: "true", cwd: "/w", exitCode: 0, ms: 1 });
	d.project.final.executions.push(wrong.id);
	assert.throws(() => ops.finish(d, "COMPLETED"), /final check failed/);
});

test("seeded lifecycle sequences preserve completion, dependency and evidence invariants", () => {
	// Deterministic so a failing sequence can be replayed without a property-test dependency.
	let seed = 0xdec17;
	const next = (n: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return Math.floor((seed / 2 ** 32) * n);
	};
	const seen = new Set<string>();
	for (let trial = 0; trial < 100; trial++) {
		const d = fresh();
		for (let step = 0; step < 25; step++) {
			const id = next(2) ? "A" : "B";
			const t = d.tasks[id];
			const choice = next(10);
			const state = taskState(d, t);
			if (state === "CANCELLED") continue;
			if (state === "DONE" && choice < 4) {
				ops.reopen(d, id, "retry");
				seen.add("reopen");
			} else if (choice === 4) {
				ops.plan(d, { tasks: [{ id, goal: "amended " + step, criteria: ["works"] }] }, ctx);
				seen.add("amend");
			} else if (state === "READY" && choice === 5) {
				ops.cancel(d, id, "retired");
				seen.add("cancel");
			} else if (state === "READY") {
				const { a, rev } = implement(d, id, "output-" + step);
				for (const c of t.criteria) {
					if (c.check) check(d, id, c.id, rev.id);
					else assess(d, id, c.id, a.id);
				}
				ops.accept(d, id);
				seen.add("accept");
			} else if (state === "DONE" && choice === 6) {
				assert.throws(() => ops.resolveEvidence(d, t.accepted!.evidence[0], "withdraw"), /reopen/);
				seen.add("dismiss");
			}
			if (d.tasks.A.phase === "done" && d.tasks.B.phase === "done") {
				ops.finish(d, "COMPLETED");
				seen.add("finish");
			} else {
				assert.throws(() => ops.finish(d, "COMPLETED"), /project incomplete/);
				assert.notEqual(d.project.state, "COMPLETED");
			}
			for (const task of Object.values(d.tasks)) {
				if (task.phase !== "done") {
					assert.equal(task.accepted, undefined);
					continue;
				}
				const accepted = task.accepted!;
				const rev = d.revisions[accepted.revision];
				assert.equal(rev.status, "accepted");
				assert.equal(rev.specVersion, task.specVersion);
				for (const h of task.hard) assert.equal(rev.dependencies[h], d.tasks[h].accepted?.revision);
				for (const e of accepted.evidence) {
					assert.equal(d.evidence[e].revision, rev.id);
					assert.equal(d.evidence[e].result, "PASS");
					assert.equal(d.evidence[e].status, "active");
				}
			}
			assert.equal(d.locks.length, 0);
		}
	}
	assert.deepEqual([...seen].sort(), ["accept", "amend", "cancel", "dismiss", "finish", "reopen"]);
});
