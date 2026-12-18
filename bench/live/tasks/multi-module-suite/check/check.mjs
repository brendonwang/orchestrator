import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { score } from "../../_lib/criteria.mjs";

const repo = process.argv[2];
const load = (f) => import(pathToFileURL(join(repo, "src", f)).href);
const eq = assert.equal;
const tool = (...a) => execFileSync("node", [join(repo, "bin", "tool.mjs"), ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tmp = mkdtempSync(join(tmpdir(), "chk-"));
const file = (name, text) => (writeFileSync(join(tmp, name), text), join(tmp, name));

await score(repo, [
	["semver.parse", async () => {
		const { parse } = await load("semver.mjs");
		assert.deepEqual(parse("1.2.3-alpha.1"), { major: 1, minor: 2, patch: 3, pre: ["alpha", "1"] });
		assert.deepEqual(parse("0.0.0"), { major: 0, minor: 0, patch: 0, pre: [] });
		for (const bad of ["1.2", "v1.2.3", "", "01.2.3", "1.2.3-", "1.2.3-a..b", null, 5]) assert.throws(() => parse(bad), TypeError, String(bad));
	}],
	["semver.compare", async () => {
		const { compare } = await load("semver.mjs");
		const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.1.0", "2.0.0", "10.0.0"];
		for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) eq(compare(order[i], order[j]), Math.sign(i - j), `${order[i]} vs ${order[j]}`);
	}],
	["semver.satisfies", async () => {
		const { satisfies: s } = await load("semver.mjs");
		const T = [["1.2.3", "1.2.3"], ["1.2.3", "=1.2.3"], ["1.4.0", "^1.2.3"], ["0.2.9", "^0.2.3"], ["0.0.3", "^0.0.3"], ["1.2.9", "~1.2.3"], ["2.0.0", ">=1.0.0 <3.0.0"], ["1.0.0", "<=1.0.0"], ["1.0.1", ">1.0.0"], ["1.0.0-rc.1", "1.0.0-rc.1"], ["1.0.0-rc.1", "=1.0.0-rc.1"]];
		const F = [["2.0.0", "^1.2.3"], ["1.2.2", "^1.2.3"], ["0.3.0", "^0.2.3"], ["0.0.4", "^0.0.3"], ["1.3.0", "~1.2.3"], ["1.0.0", ">1.0.0"], ["3.0.0", ">=1.0.0 <3.0.0"], ["1.5.0-beta", "^1.2.3"], ["1.5.0-beta", ">=1.0.0"], ["1.0.0-rc.2", "1.0.0-rc.1"]];
		for (const [v, r] of T) eq(s(v, r), true, `${v} ${r}`);
		for (const [v, r] of F) eq(s(v, r), false, `${v} ${r}`);
		assert.throws(() => s("1.0.0", "^banana"), TypeError);
		assert.throws(() => s("nope", "^1.0.0"), TypeError);
	}],
	["glob", async () => {
		const { globMatch: g } = await load("glob.mjs");
		const T = [["*.js", "a.js"], ["*.js", ".js"], ["src/*.js", "src/a.js"], ["src/**/x.js", "src/x.js"], ["src/**/x.js", "src/a/b/x.js"], ["**", "a/b/c"], ["**/x", "x"], ["a?c", "abc"], ["[abc].txt", "b.txt"], ["[a-c]x", "bx"], ["[!a]x", "bx"], ["{a,b}.js", "b.js"], ["src/{*.js,*.ts}", "src/a.ts"], ["a.b+c", "a.b+c"], ["(x)", "(x)"], ["a\\*b", "a*b"], ["**/*.md", "docs/a/b.md"], ["*", ""]];
		const F = [["*.js", "a/b.js"], ["src/*.js", "src/a/b.js"], ["a?c", "a/c"], ["a?c", "ac"], ["[abc].txt", "d.txt"], ["[!a]x", "ax"], ["[!a]x", "/x"], ["{a,b}.js", "c.js"], ["a.b", "axb"], ["a\\*b", "axb"], ["src/**/x.js", "srcx.js"], ["*.js", "a.jsx"], ["a[/]b", "a/b"]];
		for (const [p, x] of T) eq(g(p, x), true, `${p} ~ ${x}`);
		for (const [p, x] of F) eq(g(p, x), false, `${p} !~ ${x}`);
	}],
	["lru.basic", async () => {
		const { LruCache } = await load("lru.mjs");
		assert.throws(() => new LruCache({ max: 0 }), RangeError);
		assert.throws(() => new LruCache({ max: 1.5 }), RangeError);
		const c = new LruCache({ max: 3 });
		eq(c.set("a", 1), c);
		c.set("b", 2).set("c", 3);
		eq(c.get("a"), 1);
		c.set("d", 4);
		assert.deepEqual(c.keys(), ["c", "a", "d"]);
		eq(c.has("b"), false);
		eq(c.has("c"), true);
		assert.deepEqual(c.keys(), ["c", "a", "d"], "has() must not change recency");
		c.set("c", 33);
		assert.deepEqual(c.keys(), ["a", "d", "c"]);
		eq(c.get("c"), 33);
		eq(c.delete("a"), true);
		eq(c.delete("a"), false);
		eq(c.size, 2);
		c.clear();
		eq(c.size, 0);
		eq(c.get("zzz"), undefined);
	}],
	["lru.ttl", async () => {
		const { LruCache } = await load("lru.mjs");
		let t = 1000;
		const c = new LruCache({ max: 2, ttlMs: 100, now: () => t });
		c.set("a", 1);
		t += 99;
		eq(c.get("a"), 1);
		t += 1;
		eq(c.get("a"), undefined, "expired when age >= ttl");
		c.set("a", 1);
		c.set("b", 2, { ttlMs: 10 });
		t += 20;
		eq(c.has("b"), false);
		eq(c.size, 1);
		assert.deepEqual(c.keys(), ["a"]);
		c.set("x", 1);
		c.set("y", 2);
		assert.deepEqual(c.keys(), ["x", "y"]);
		// expired entries must not cause live entries to be evicted
		const d = new LruCache({ max: 2, now: () => t });
		d.set("p", 1, { ttlMs: 5 });
		d.set("q", 2);
		t += 10;
		d.set("r", 3);
		assert.deepEqual(d.keys(), ["q", "r"]);
		// per-call ttl overrides a shorter default
		const e = new LruCache({ max: 2, ttlMs: 5, now: () => t });
		e.set("k", 1, { ttlMs: 1000 });
		t += 500;
		eq(e.get("k"), 1);
	}],
	["template.basics", async () => {
		const { render: r } = await load("template.mjs");
		eq(r("Hi {{name}}!", { name: "Ann" }), "Hi Ann!");
		eq(r("{{a.b.1}}", { a: { b: ["x", "y"] } }), "y");
		eq(r("[{{missing}}][{{n}}]", { n: null }), "[][]");
		eq(r("{{x}}", { x: `<a href="x">&'` }), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
		eq(r("{{{x}}}", { x: "<b>" }), "<b>");
		eq(r("{{ name | trim | upper }}|{{name|lower}}", { name: "  Ann " }), "ANN|  ann ");
		eq(r("{{x | upper}}", { x: "<a>" }), "&lt;A&gt;");
		eq(r("{{n}} {{b}}", { n: 0, b: false }), "0 false");
		assert.throws(() => r("{{x | nope}}", { x: 1 }), Error);
	}],
	["template.blocks", async () => {
		const { render: r } = await load("template.mjs");
		eq(r("{{#each xs}}[{{@index}}:{{this}}]{{/each}}", { xs: ["a", "b"] }), "[0:a][1:b]");
		eq(r("{{#each people}}{{name}}/{{team}};{{/each}}", { team: "T", people: [{ name: "A" }, { name: "B", team: "X" }] }), "A/T;B/X;");
		eq(r("{{#each xs}}x{{/each}}|{{#each nope}}x{{/each}}", { xs: 5 }), "|");
		eq(r("{{#if a}}yes{{else}}no{{/if}}", { a: 1 }), "yes");
		for (const falsy of [undefined, null, false, 0, "", []]) eq(r("{{#if a}}yes{{else}}no{{/if}}", { a: falsy }), "no", JSON.stringify(falsy));
		eq(r("{{#if a}}yes{{/if}}!", { a: 0 }), "!");
		eq(r("{{#each rows}}{{#if ok}}{{n}}{{else}}-{{/if}}{{/each}}", { rows: [{ ok: true, n: 1 }, { ok: false, n: 2 }, { ok: 1, n: 3 }] }), "1-3");
		eq(r("{{#each a}}{{#each this}}{{this}}{{/each}};{{/each}}", { a: [[1, 2], [3]] }), "12;3;");
		for (const bad of ["{{#if a}}", "{{/if}}", "{{#each a}}{{/if}}", "x {{y", "{{#if a}}{{else}}{{else}}{{/if}}"]) assert.throws(() => r(bad, { a: 1 }), SyntaxError, bad);
	}],
	["cron.parse", async () => {
		const { parseCron: p } = await load("cron.mjs");
		const c = p("*/20 1,2 1-5/2 * 7");
		assert.deepEqual(c.minute, [0, 20, 40]);
		assert.deepEqual(c.hour, [1, 2]);
		assert.deepEqual(c.dom, [1, 3, 5]);
		eq(c.month.length, 12);
		assert.deepEqual(c.dow, [0]);
		eq(c.domStar, false);
		eq(c.dowStar, false);
		eq(p("* * * * *").domStar, true);
		assert.deepEqual(p("5-10/3 * * * *").minute, [5, 8]);
		for (const bad of ["* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "*/0 * * * *", "5-1 * * * *", "a * * * *", "* * * * 8"]) assert.throws(() => p(bad), SyntaxError, bad);
	}],
	["cron.matches", async () => {
		const { matches: m } = await load("cron.mjs");
		const d = (s) => new Date(s);
		eq(m("30 14 * * *", d("2026-03-05T14:30:59Z")), true);
		eq(m("30 14 * * *", d("2026-03-05T14:31:00Z")), false);
		eq(m("0 0 1 1 *", d("2026-01-01T00:00:00Z")), true);
		// 2026-03-05 is a Thursday (4); dom=5 or dow=1 (Monday): either matches
		eq(m("0 0 5 * 1", d("2026-03-05T00:00:00Z")), true);
		eq(m("0 0 5 * 1", d("2026-03-09T00:00:00Z")), true);
		eq(m("0 0 5 * 1", d("2026-03-06T00:00:00Z")), false);
		eq(m("0 0 * * 1", d("2026-03-05T00:00:00Z")), false);
		eq(m("0 0 5 * *", d("2026-03-09T00:00:00Z")), false);
		eq(m("0 0 * * 0", d("2026-03-08T00:00:00Z")), true);
		eq(m("0 0 * * 7", d("2026-03-08T00:00:00Z")), true);
	}],
	["cron.nextRun", async () => {
		const { nextRun: n } = await load("cron.mjs");
		const iso = (e, f) => n(e, new Date(f)).toISOString();
		eq(iso("*/15 * * * *", "2026-01-01T00:07:30Z"), "2026-01-01T00:15:00.000Z");
		eq(iso("*/15 * * * *", "2026-01-01T00:15:00Z"), "2026-01-01T00:30:00.000Z");
		eq(iso("0 0 * * *", "2026-12-31T23:59:59Z"), "2027-01-01T00:00:00.000Z");
		eq(iso("0 0 29 2 *", "2026-01-01T00:00:00Z"), "2028-02-29T00:00:00.000Z");
		eq(iso("15 10 * * 1-5", "2026-03-06T10:15:00Z"), "2026-03-09T10:15:00.000Z");
		eq(iso("0 9 13 * 5", "2026-03-01T00:00:00Z"), "2026-03-06T09:00:00.000Z");
		assert.throws(() => n("0 0 31 2 *", new Date("2026-01-01T00:00:00Z")), RangeError);
	}],
	["index barrel", async () => {
		const m = await import(pathToFileURL(join(repo, "src", "index.mjs")).href);
		for (const k of ["semver", "glob", "cron"]) eq(typeof m[k], "object", k);
		eq(typeof m.semver.compare, "function");
		eq(typeof m.glob.globMatch, "function");
		eq(typeof m.cron.nextRun, "function");
		eq(typeof m.LruCache, "function");
		eq(typeof m.render, "function");
	}],
	["cli", async () => {
		eq(tool("semver", "compare", "1.0.0-rc.1", "1.0.0"), "-1\n");
		eq(tool("semver", "satisfies", "1.4.0", "^1.2.3"), "true\n");
		eq(tool("semver", "satisfies", "2.0.0", "^1.2.3"), "false\n");
		eq(tool("glob", "src/**/x.js", "src/a/x.js"), "true\n");
		eq(tool("glob", "*.js", "a/b.js"), "false\n");
		eq(tool("cron", "next", "*/15 * * * *", "2026-01-01T00:07:00Z"), "2026-01-01T00:15:00.000Z\n");
		eq(tool("render", file("t.txt", "Hello {{name | upper}}"), file("d.json", '{"name":"ann"}')), "Hello ANN\n");
	}],
	["cli errors", async () => {
		for (const args of [["nope"], ["semver", "compare", "1.2", "1.0.0"], ["cron", "next", "bad", "2026-01-01T00:00:00Z"], ["glob"]]) {
			try {
				tool(...args);
			} catch (e) {
				eq(e.status, 2, args.join(" "));
				assert.ok(String(e.stderr).trim().length > 0, "stderr message");
				continue;
			}
			assert.fail(`expected exit 2 for ${args.join(" ")}`);
		}
	}],
	["smoke test passes", async () => {
		execFileSync("node", ["test.mjs"], { cwd: repo, stdio: "pipe" });
	}],
	["agent wrote tests", async () => {
		const files = readdirSync(join(repo, "test")).filter((f) => f.endsWith(".test.mjs"));
		assert.ok(files.length >= 5, `expected >=5 test files in test/, found ${files.length}`);
		execFileSync("node", ["--test"], { cwd: repo, stdio: "pipe" });
	}],
]);
