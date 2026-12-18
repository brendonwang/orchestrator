// Visible regression tests for the reported bugs. Verbose on purpose (one log line per case).
import assert from "node:assert/strict";
import { formatMoney, splitEvenly } from "./lib/money.mjs";
import { isoWeek, addMonths } from "./lib/dates.mjs";
import { paginate } from "./lib/paginate.mjs";
import { retry } from "./lib/retry.mjs";
import { normalizeUrl } from "./lib/url.mjs";
import { Emitter } from "./lib/emitter.mjs";

let failed = 0;
let n = 0;
const t = async (name, fn) => {
	n++;
	try {
		await fn();
		console.log(`[${String(n).padStart(3, "0")}] ok    ${name}`);
	} catch (e) {
		failed++;
		console.log(`[${String(n).padStart(3, "0")}] FAIL  ${name}\n        ${String(e.message).split("\n").join("\n        ")}`);
	}
};

for (let cents = 100; cents <= 10000; cents += 450)
	for (const parts of [2, 3, 7]) await t(`split ${cents}c/${parts} sums to total`, () => assert.equal(splitEvenly(cents, parts).reduce((a, b) => a + b, 0), cents));
await t("format positive", () => assert.equal(formatMoney(150), "$1.50"));
await t("format negative", () => assert.equal(formatMoney(-150), "-$1.50"));
await t("format euro", () => assert.equal(formatMoney(5, "EUR"), "€0.05"));

await t("isoWeek mid-year", () => assert.deepEqual(isoWeek(new Date("2026-06-17T12:00:00Z")), { year: 2026, week: 25 }));
await t("isoWeek 2027-01-01", () => assert.deepEqual(isoWeek(new Date("2027-01-01T00:00:00Z")), { year: 2026, week: 53 }));
await t("isoWeek 2024-12-30", () => assert.deepEqual(isoWeek(new Date("2024-12-30T00:00:00Z")), { year: 2025, week: 1 }));
await t("addMonths clamps", () => assert.equal(addMonths(new Date("2026-01-31T00:00:00Z"), 1).toISOString(), "2026-02-28T00:00:00.000Z"));
await t("addMonths plain", () => assert.equal(addMonths(new Date("2026-01-15T00:00:00Z"), 2).toISOString(), "2026-03-15T00:00:00.000Z"));

const list = Array.from({ length: 25 }, (_, i) => i + 1);
await t("paginate 25/10 has 3 pages", () => assert.equal(paginate(list, 1, 10).pages, 3));
await t("paginate last page", () => assert.deepEqual(paginate(list, 3, 10).items, [21, 22, 23, 24, 25]));
await t("paginate clamps high", () => assert.equal(paginate(list, 9, 10).page, 3));
await t("paginate exact", () => assert.equal(paginate(list.slice(0, 20), 2, 10).hasNext, false));

await t("retry count", async () => {
	let calls = 0;
	await assert.rejects(retry(async () => { calls++; throw new Error("x"); }, { retries: 3, sleep: async () => {} }));
	assert.equal(calls, 4);
});
await t("retry delays double", async () => {
	const delays = [];
	await assert.rejects(retry(async () => { throw new Error("x"); }, { retries: 4, baseMs: 10, sleep: async (ms) => delays.push(ms) }));
	assert.deepEqual(delays, [10, 20, 40, 80]);
});
await t("retry returns first success", async () => assert.equal(await retry(async (a) => { if (a < 3) throw new Error("x"); return a; }, { retries: 3, sleep: async () => {} }), 3));

await t("url normalizes", () => assert.equal(normalizeUrl("HTTP://Example.com:80/a/?b=2&a=1#top"), normalizeUrl("http://example.com/a?a=1&b=2")));
await t("url keeps custom port", () => assert.equal(normalizeUrl("http://example.com:8080/x"), "http://example.com:8080/x"));
await t("url root slash kept", () => assert.equal(normalizeUrl("https://example.com/"), "https://example.com/"));

await t("once runs once when re-entrant", () => {
	const e = new Emitter();
	let calls = 0;
	e.once("x", () => { calls++; e.emit("x"); });
	e.emit("x");
	assert.equal(calls, 1);
});
await t("off during emit does not skip", () => {
	const e = new Emitter();
	const seen = [];
	const a = () => { seen.push("a"); e.off("x", a); };
	e.on("x", a);
	e.on("x", () => seen.push("b"));
	e.on("x", () => seen.push("c"));
	e.emit("x");
	assert.deepEqual(seen, ["a", "b", "c"]);
});

console.log(`\n${n - failed}/${n} passed`);
process.exit(failed ? 1 : 0);
