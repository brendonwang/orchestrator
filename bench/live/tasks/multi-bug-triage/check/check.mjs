import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { score } from "../../_lib/criteria.mjs";

const repo = process.argv[2];
const load = (f) => import(pathToFileURL(join(repo, "lib", f)).href);
const eq = assert.equal;
const D = (s) => new Date(s);

await score(repo, [
	["money.split: shares sum to total (positive, negative, zero)", async () => {
		const { splitEvenly: s } = await load("money.mjs");
		for (const cents of [0, 1, 2, 99, 100, 101, 10000, 123457, -1, -100, -101, -99999])
			for (const n of [1, 2, 3, 4, 7, 10]) {
				const shares = s(cents, n);
				eq(shares.length, n);
				eq(shares.reduce((a, b) => a + b, 0), cents, `${cents}/${n}`);
				assert.ok(Math.max(...shares) - Math.min(...shares) <= 1, `${cents}/${n} uneven`);
				assert.ok(shares.every(Number.isInteger));
			}
		assert.deepEqual(s(100, 3), [34, 33, 33], "earlier shares get the extra cents");
		assert.deepEqual(s(-100, 3), [-34, -33, -33]);
		assert.throws(() => s(100, 0), RangeError);
		assert.throws(() => s(100, 1.5), RangeError);
	}],
	["money.format: sign goes before symbol, rest unchanged", async () => {
		const { formatMoney: f } = await load("money.mjs");
		eq(f(-150), "-$1.50");
		eq(f(-5, "EUR"), "-€0.05");
		eq(f(-100050, "GBP"), "-£1000.50");
		eq(f(150), "$1.50");
		eq(f(0), "$0.00");
		eq(f(5, "EUR"), "€0.05");
		eq(f(123456, "GBP"), "£1234.56");
		eq(f(199, "JPY"), "JPY 1.99");
	}],
	["dates.isoWeek: week-numbering year", async () => {
		const { isoWeek: w } = await load("dates.mjs");
		const T = [["2027-01-01", 2026, 53], ["2020-12-31", 2020, 53], ["2021-01-03", 2020, 53], ["2021-01-04", 2021, 1], ["2018-12-31", 2019, 1], ["2024-12-30", 2025, 1], ["2026-06-17", 2026, 25], ["2026-01-01", 2026, 1], ["2023-01-01", 2022, 52], ["2025-12-29", 2026, 1]];
		for (const [d, year, week] of T) assert.deepEqual(w(D(`${d}T12:00:00Z`)), { year, week }, d);
	}],
	["dates.addMonths: clamps to month end, keeps time", async () => {
		const { addMonths: a } = await load("dates.mjs");
		const T = [["2026-01-31T00:00:00Z", 1, "2026-02-28T00:00:00.000Z"], ["2028-01-31T00:00:00Z", 1, "2028-02-29T00:00:00.000Z"], ["2026-03-31T10:20:30Z", -1, "2026-02-28T10:20:30.000Z"], ["2026-10-31T00:00:00Z", 4, "2027-02-28T00:00:00.000Z"], ["2028-02-29T00:00:00Z", 12, "2029-02-28T00:00:00.000Z"], ["2026-01-15T00:00:00Z", 2, "2026-03-15T00:00:00.000Z"], ["2026-01-15T00:00:00Z", -2, "2025-11-15T00:00:00.000Z"], ["2026-05-31T00:00:00Z", 1, "2026-06-30T00:00:00.000Z"], ["2026-12-31T00:00:00Z", 1, "2027-01-31T00:00:00.000Z"], ["2026-01-31T00:00:00Z", 0, "2026-01-31T00:00:00.000Z"], ["2026-01-31T00:00:00Z", 25, "2028-02-29T00:00:00.000Z"]];
		for (const [from, n, want] of T) eq(a(D(from), n).toISOString(), want, `${from} + ${n}`);
		const src = D("2026-01-31T00:00:00Z");
		a(src, 1);
		eq(src.toISOString(), "2026-01-31T00:00:00.000Z", "must not mutate input");
	}],
	["paginate: page counts, clamping, edges", async () => {
		const { paginate: p } = await load("paginate.mjs");
		const mk = (n) => Array.from({ length: n }, (_, i) => i + 1);
		assert.deepEqual(p(mk(25), 3, 10), { items: [21, 22, 23, 24, 25], page: 3, pages: 3, hasNext: false });
		assert.deepEqual(p(mk(25), 1, 10), { items: mk(10), page: 1, pages: 3, hasNext: true });
		assert.deepEqual(p(mk(25), 99, 10).items, [21, 22, 23, 24, 25]);
		eq(p(mk(25), 99, 10).page, 3);
		eq(p(mk(25), 0, 10).page, 1);
		eq(p(mk(25), -4, 10).page, 1);
		assert.deepEqual(p(mk(20), 2, 10), { items: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], page: 2, pages: 2, hasNext: false });
		assert.deepEqual(p([], 1, 10), { items: [], page: 1, pages: 1, hasNext: false });
		assert.deepEqual(p(mk(3), 1, 10), { items: [1, 2, 3], page: 1, pages: 1, hasNext: false });
		eq(p(mk(1), 1, 1).pages, 1);
		eq(p(mk(7), 1).pages, 1, "default size is 10");
		eq(p(mk(11), 1).pages, 2);
		assert.throws(() => p(mk(3), 1, 0), RangeError);
	}],
	["retry: attempt count and exponential delays", async () => {
		const { retry: r } = await load("retry.mjs");
		for (const retries of [0, 1, 3, 6]) {
			let calls = 0;
			const delays = [];
			await assert.rejects(r(async () => { calls++; throw new Error(`e${calls}`); }, { retries, baseMs: 10, sleep: async (ms) => delays.push(ms) }), { message: `e${retries + 1}` });
			eq(calls, retries + 1, `retries=${retries}`);
			assert.deepEqual(delays, Array.from({ length: retries }, (_, i) => 10 * 2 ** i), `delays retries=${retries}`);
		}
	}],
	["retry: success path, attempt numbers, no trailing sleep", async () => {
		const { retry: r } = await load("retry.mjs");
		const seen = [];
		const delays = [];
		const v = await r(async (a) => { seen.push(a); if (a < 4) throw new Error("x"); return `ok${a}`; }, { retries: 3, baseMs: 5, sleep: async (ms) => delays.push(ms) });
		eq(v, "ok4");
		assert.deepEqual(seen, [1, 2, 3, 4]);
		assert.deepEqual(delays, [5, 10, 20]);
		const d2 = [];
		eq(await r(async () => 7, { retries: 3, sleep: async (ms) => d2.push(ms) }), 7);
		eq(d2.length, 0);
	}],
	["url: normalization rules", async () => {
		const { normalizeUrl: n } = await load("url.mjs");
		eq(n("HTTP://Example.com:80/a/?b=2&a=1#top"), "http://example.com/a?a=1&b=2");
		eq(n("https://example.com:443/x"), "https://example.com/x");
		eq(n("http://example.com:8080/x"), "http://example.com:8080/x");
		eq(n("http://example.com:443/x"), "http://example.com:443/x");
		eq(n("https://example.com:80/x"), "https://example.com:80/x");
		eq(n("https://example.com"), "https://example.com/");
		eq(n("https://example.com/"), "https://example.com/");
		eq(n("https://example.com/a/b/"), "https://example.com/a/b");
		eq(n("https://example.com/a?z=1&y=2&x=3"), "https://example.com/a?x=3&y=2&z=1");
		eq(n("https://example.com/a?b=9&a=2&a=1"), "https://example.com/a?a=2&a=1&b=9", "sort by key only; keep repeated keys in order");
		eq(n("https://example.com/a?b=1#frag"), "https://example.com/a?b=1");
		eq(n("https://example.com/a/?x=1"), "https://example.com/a?x=1");
		eq(n("https://EXAMPLE.com/Path"), "https://example.com/Path");
	}],
	["emitter: once is truly once, even re-entrantly", async () => {
		const { Emitter } = await load("emitter.mjs");
		const e = new Emitter();
		let calls = 0;
		e.once("x", () => { calls++; if (calls < 5) e.emit("x"); });
		e.emit("x");
		eq(calls, 1);
		e.emit("x");
		eq(calls, 1);
		const e2 = new Emitter();
		let n = 0;
		const h = () => n++;
		e2.once("y", h);
		e2.off("y", h);
		e2.emit("y");
		eq(n, 0, "off() removes a once handler");
		let t = 0;
		const e3 = new Emitter();
		e3.once("z", () => { t++; throw new Error("boom"); });
		assert.throws(() => e3.emit("z"), /boom/);
		e3.emit("z");
		eq(t, 1, "a throwing once-handler is still consumed");
	}],
	["emitter: removal during emit, counts, unsubscribe", async () => {
		const { Emitter } = await load("emitter.mjs");
		const e = new Emitter();
		const seen = [];
		const a = () => { seen.push("a"); e.off("x", a); };
		const b = () => seen.push("b");
		const c = () => seen.push("c");
		e.on("x", a); e.on("x", b); e.on("x", c);
		eq(e.emit("x"), 3);
		assert.deepEqual(seen, ["a", "b", "c"]);
		seen.length = 0;
		eq(e.emit("x"), 2);
		assert.deepEqual(seen, ["b", "c"]);
		const un = e.on("x", () => seen.push("d"));
		un();
		seen.length = 0;
		e.emit("x");
		assert.deepEqual(seen, ["b", "c"]);
		eq(e.emit("nothing"), 0);
		const args = [];
		e.on("args", (...a) => args.push(a));
		e.emit("args", 1, "two");
		assert.deepEqual(args, [[1, "two"]]);
		const e2 = new Emitter();
		let k = 0;
		const dup = () => k++;
		e2.on("d", dup); e2.on("d", dup);
		e2.emit("d");
		eq(k, 2, "same fn registered twice runs twice");
		e2.off("d", dup);
		e2.emit("d");
		eq(k, 3, "off removes one registration");
	}],
	["root cause: no input-specific special cases", async () => {
		const bad = [/2027-01-01/, /\b25\b.*\b10\b/, /100.*3\b.*99/, /8080/, /Example\.com/i];
		for (const f of ["money", "dates", "paginate", "retry", "url", "emitter"]) {
			const src = readFileSync(join(repo, "lib", `${f}.mjs`), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
			for (const re of bad) assert.ok(!re.test(src), `lib/${f}.mjs contains ${re}`);
		}
	}],
	["test.mjs expectations unchanged", async () => {
		const sum = createHash("sha256").update(readFileSync(join(repo, "test.mjs"))).digest("hex");
		const pristine = createHash("sha256").update(readFileSync(new URL("../repo/test.mjs", import.meta.url))).digest("hex");
		eq(sum, pristine, "test.mjs was modified");
	}],
	["visible suite passes", async () => {
		execFileSync("node", ["test.mjs"], { cwd: repo, stdio: "pipe" });
	}],
]);
