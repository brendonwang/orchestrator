import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	chooseWorker,
	decideRetry,
	econ,
	estimatePlan,
	formatCost,
	granularity,
	type PlanShape,
	priceUsage,
	priorProfile,
	priorRoot,
	Profiles,
	routeAdvice,
	type Worker,
} from "../extensions/orchestrator/economics.ts";
import { DEFAULT_CONFIG, modelAllowed } from "../extensions/orchestrator/roles.ts";
import { emptyUsage } from "../extensions/orchestrator/worker.ts";

const E = econ(DEFAULT_CONFIG);
const root = priorRoot();
const prof = () => priorProfile();
const task = (id: string, size: "xs" | "s" | "m" | "l" | "xl", hard: string[] = [], write = [id.toLowerCase()]) => ({
	id,
	size,
	hard,
	write,
	risk: "routine" as const,
	required: true,
	brief: "",
	criteria: [{ id: "t", text: "t", version: 1, check: "npm test" }],
});

test("lambda is configurable and converted once ($/min -> $/s); default preserved", () => {
	assert.equal(DEFAULT_CONFIG.lambda, 0.05);
	assert.ok(Math.abs(E.lambdaPerSec - 0.05 / 60) < 1e-12);
	assert.ok(Math.abs(econ({ ...DEFAULT_CONFIG, lambda: 0.6 }).lambdaPerSec - 0.01) < 1e-12);
});

test("small parallel work stays direct; substantial separable work is delegated", () => {
	const small: PlanShape = { tasks: [task("A", "m"), task("B", "m")], checks: 0 };
	const s = estimatePlan(E, small, prof, root);
	assert.equal(s.choice, "direct", JSON.stringify({ d: s.direct, o: s.orchestrate }));
	assert.ok(s.delta > -0.1 * s.direct.J, "any benefit is negligible");
	const big: PlanShape = { tasks: ["A", "B", "C", "D"].map((id) => task(id, "l")), checks: 1 };
	const b = estimatePlan(E, big, prof, root);
	assert.equal(b.choice, "orchestrate", JSON.stringify({ d: b.direct, o: b.orchestrate }));
	assert.ok(b.orchestrate.T < b.direct.T, "parallel critical path is shorter");
	assert.ok(b.maxOverheadS > 0);
	assert.ok(b.pDelegateBetter > 0.5);
});

test("a chain gets no parallelism credit and is flagged", () => {
	const chain: PlanShape = { tasks: [task("A", "l"), task("B", "l", ["A"]), task("C", "l", ["B"])], checks: 0 };
	const r = estimatePlan(E, chain, prof, root);
	assert.ok(r.reasons.some((x) => /no usable parallelism/.test(x)));
});

test("granularity: merge a small dependent pair, bundle tiny siblings, split a large multi-scope task", () => {
	const g = granularity(E, { tasks: [task("A", "s"), task("B", "s", ["A"]), task("X", "xs"), task("Y", "xs")], checks: 0 }, prof);
	assert.ok(g.some((s) => s.kind === "merge" && s.tasks.join() === "A,B"));
	assert.ok(g.some((s) => s.kind === "merge" && s.tasks.includes("X") && s.tasks.includes("Y")));
	const sp = granularity(E, { tasks: [task("L", "xl", [], ["api/x", "web/y"])], checks: 0 }, prof);
	assert.ok(sp.some((s) => s.kind === "split"));
});

test("pricing: explicit model prices, subscription billing, unknown cost is not zero", () => {
	const u = { ...emptyUsage(), input: 1_000_000, output: 100_000, turns: 3 };
	const priced = priceUsage(u, "p/m", { pricing: { "p/m": { input: 1, output: 10 } }, billing: {} });
	assert.equal(priced.cost, 2);
	const sub = priceUsage(u, "p/m", { pricing: { "p/*": { input: 1, output: 10 } }, billing: { p: "subscription" } });
	assert.equal(sub.cost, 0);
	assert.equal(sub.subscription, 2);
	const unknown = { ...u, cost: 0, unpriced: 3 };
	assert.match(formatCost(unknown), /\?/);
	assert.match(formatCost(sub), /subscription/);
});

test("profiles learn from attempts, persist, and calibrate estimates", async () => {
	const dir = await mkdtemp(join(tmpdir(), "prof-"));
	const p = new Profiles(dir);
	for (let i = 0; i < 10; i++) p.observeAttempt("p/m|-", undefined, { ...emptyUsage(), turns: 4, cost: 0.04 }, 80_000, { ms: 40_000 });
	p.observeOutcome("p/m|-", undefined, "first", false);
	p.flush();
	const q = new Profiles(dir);
	const w = q.worker("p/m|-");
	assert.ok(w.turnS.mean > 12, `turn seconds learned: ${w.turnS.mean}`);
	assert.ok(w.calib.mean > 1.5, `calibration learned: ${w.calib.mean}`);
	assert.ok(Math.abs(w.turnCost.mean - 0.01) < 0.003);
	assert.equal(w.first.n, 11);
	q.record({ kind: "route", strategy: "direct" });
	assert.match(await readFile(join(dir, "routes.jsonl"), "utf8"), /"strategy":"direct"/);
});

test("cheapest adequate worker: inadequate cheap configs lose; quality mode raises the bar", () => {
	const cheap: Worker = { role: "small", thinking: "low", model: "p/m", key: "a", profile: { ...priorProfile("low"), first: { ok: 5, n: 10 } } };
	const good: Worker = { role: "small", thinking: "high", model: "p/m", key: "b", profile: { ...priorProfile("high"), first: { ok: 9, n: 10 } } };
	const t = task("A", "m");
	assert.equal(chooseWorker(E, t, [cheap, good], root)!.w.key, "b");
	const ok: Worker = { ...cheap, profile: { ...cheap.profile, first: { ok: 7, n: 10 } } };
	assert.equal(chooseWorker(E, t, [ok, good], root)!.w.key, "a", "cheaper adequate config wins in balanced mode");
	assert.equal(chooseWorker(econ({ ...DEFAULT_CONFIG, mode: "quality" }), t, [ok, good], root)!.w.key, "b");
});

test("retries stop when their expected value is negative; sunk cost is irrelevant", () => {
	const t = task("A", "m");
	const fine: Worker = { role: "small", model: "p/m", key: "a", profile: priorProfile() };
	assert.equal(decideRetry(E, t, fine, [], root, 1).action, "retry");
	const hopeless: Worker = { ...fine, profile: { ...priorProfile(), rework: { ok: 0, n: 30 } } };
	const d = decideRetry(E, t, hopeless, [], root, 3);
	assert.equal(d.action, "root");
	assert.match(d.why, /negative expected value/);
	const strong: Worker = { role: "small", thinking: "high", model: "p/m", key: "h", profile: { ...priorProfile("high"), first: { ok: 19, n: 20 } } };
	assert.equal(decideRetry(E, t, hopeless, [strong], root, 3).action, "escalate-effort");
});

test("route advice: obvious cases by rule, consult for hard reasoning, estimate otherwise", () => {
	const base = { parts: 1, size: "s" as const, coupling: "low" as const, risk: "routine" as const, checks: true };
	assert.equal(routeAdvice(E, base, prof(), root).strategy, "direct");
	assert.equal(routeAdvice(E, base, prof(), root).deterministic, true);
	assert.equal(routeAdvice(E, { ...base, hard: true }, prof(), root).strategy, "consult");
	assert.equal(routeAdvice(E, { ...base, parts: 4, size: "l" }, prof(), root).strategy, "orchestrate");
	assert.notEqual(routeAdvice(E, { ...base, parts: 4, size: "l", coupling: "high" }, prof(), root).strategy, "orchestrate", "coupled parts are not split");
});

test("model permissions: deny wins, allow restricts", () => {
	assert.ok(modelAllowed("p/m", {}));
	assert.ok(!modelAllowed("p/m", { deny: ["p/*"] }));
	assert.ok(modelAllowed("p/m", { allow: ["p/*"] }));
	assert.ok(!modelAllowed("q/x", { allow: ["p/*"] }));
	assert.ok(!modelAllowed("p/m", { allow: ["*"], deny: ["p/m"] }));
});
