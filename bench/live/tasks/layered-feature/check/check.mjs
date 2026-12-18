import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { score } from "../../_lib/criteria.mjs";

const repo = process.argv[2];
const mod = (f) => import(pathToFileURL(join(repo, f)).href);
const eq = assert.equal;
const dbPath = () => join(mkdtempSync(join(tmpdir(), "inv-chk-")), "db.json");
const clock = (t = 1_000_000) => Object.assign(() => t, { set: (v) => (t = v), tick: (d) => (t += d) });

async function fresh(seed) {
	const { openStore } = await mod("src/store.mjs");
	const { createService } = await mod("src/service.mjs");
	const { handle } = await mod("src/api.mjs");
	const path = dbPath();
	if (seed) writeFileSync(path, JSON.stringify(seed));
	const now = clock();
	const store = openStore(path);
	const svc = createService(store, { now });
	const api = (method, p, body, query) => handle(svc, { method, path: p, body, query });
	return { path, now, store, svc, api };
}
const v1 = { version: 1, items: { A: { sku: "A", name: "Widget", qty: 10 }, B: { sku: "B", name: "Gadget", qty: 2 } } };
const cli = (db, ...a) => {
	try {
		return { code: 0, out: execFileSync("node", [join(repo, "cli.mjs"), db, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
	} catch (e) {
		return { code: e.status, out: String(e.stdout), err: String(e.stderr) };
	}
};

await score(repo, [
	["store: new db is schema v2", async () => {
		const { store } = await fresh();
		assert.deepEqual(store.load(), { version: 2, items: {}, reservations: {}, nextReservationId: 1 });
	}],
	["store: v1 file migrates transparently and persists as v2", async () => {
		const { store, svc, path } = await fresh(structuredClone(v1));
		assert.deepEqual(store.load(), { version: 2, items: v1.items, reservations: {}, nextReservationId: 1 });
		eq(svc.getItem("A").qty, 10);
		svc.adjust("A", -1);
		const disk = JSON.parse(readFileSync(path, "utf8"));
		eq(disk.version, 2);
		eq(disk.items.A.qty, 9);
		assert.deepEqual(disk.reservations, {});
	}],
	["store: unknown version rejected", async () => {
		const { store } = await fresh({ version: 3, items: {} });
		assert.throws(() => store.load(), Error);
		const f2 = await fresh({ version: 0, items: {} });
		assert.throws(() => f2.store.load(), Error);
	}],
	["service: reserve and available", async () => {
		const { svc, now } = await fresh(structuredClone(v1));
		const r = svc.reserve("A", 4, 1000);
		assert.deepEqual(r, { id: "r1", sku: "A", qty: 4, expiresAt: now() + 1000, status: "active" });
		eq(svc.available("A"), 6);
		eq(svc.getItem("A").available, 6);
		eq(svc.getItem("A").qty, 10);
		eq(svc.list().find((i) => i.sku === "B").available, 2);
		eq(svc.reserve("A", 6, 50).id, "r2");
		assert.throws(() => svc.reserve("A", 1, 10), (e) => e.name === "ConflictError");
		assert.throws(() => svc.reserve("Z", 1, 10), (e) => e.name === "NotFoundError");
		for (const [q, t] of [[0, 10], [-1, 10], [1.5, 10], [1, 0], [1, "x"], ["1", 10]]) assert.throws(() => svc.reserve("B", q, t), (e) => e.name === "ValidationError", `${q},${t}`);
	}],
	["service: release, commit, ids never reused", async () => {
		const { svc, store } = await fresh(structuredClone(v1));
		const a = svc.reserve("A", 5, 1000);
		eq(svc.release(a.id).status, "released");
		eq(svc.available("A"), 10);
		const b = svc.reserve("A", 3, 1000);
		eq(b.id, "r2", "ids are never reused");
		const c = svc.commit(b.id);
		eq(c.status, "committed");
		eq(svc.getItem("A").qty, 7);
		eq(svc.available("A"), 7);
		eq(store.load().nextReservationId, 3);
		for (const id of [a.id, b.id]) {
			assert.throws(() => svc.release(id), (e) => e.name === "ConflictError", id);
			assert.throws(() => svc.commit(id), (e) => e.name === "ConflictError", id);
		}
		assert.throws(() => svc.commit("r99"), (e) => e.name === "NotFoundError");
		assert.throws(() => svc.release("nope"), (e) => e.name === "NotFoundError");
	}],
	["service: expiry frees stock and is recorded", async () => {
		const { svc, now, store } = await fresh(structuredClone(v1));
		const a = svc.reserve("A", 10, 100);
		const b = svc.reserve("B", 1, 500);
		eq(svc.available("A"), 0);
		now.tick(99);
		eq(svc.available("A"), 0);
		now.tick(1);
		eq(svc.available("A"), 10, "expiresAt > now() is required to be live");
		eq(store.load().reservations[a.id].status, "active", "available() must not mutate");
		assert.throws(() => svc.commit(a.id), (e) => e.name === "ConflictError");
		eq(store.load().reservations[a.id].status, "expired", "rejected op on a lapsed reservation records expiry");
		eq(svc.getItem("A").qty, 10);
		now.tick(1000);
		eq(svc.expireDue(), 1);
		eq(svc.expireDue(), 0);
		eq(store.load().reservations[b.id].status, "expired");
		assert.deepEqual(svc.listReservations({ status: "expired" }).map((r) => r.id).sort(), ["r1", "r2"]);
		eq(svc.listReservations().length, 2);
		eq(svc.listReservations({ status: "active" }).length, 0);
	}],
	["service: adjust respects held stock", async () => {
		const { svc, now } = await fresh(structuredClone(v1));
		svc.reserve("A", 6, 1000);
		eq(svc.adjust("A", -4).qty, 6);
		assert.throws(() => svc.adjust("A", -1), (e) => e.name === "ConflictError");
		eq(svc.adjust("A", 5).qty, 11);
		now.tick(1000);
		eq(svc.adjust("A", -11).qty, 0, "expired reservations no longer hold stock");
	}],
	["api: reservation lifecycle and status codes", async () => {
		const { api } = await fresh(structuredClone(v1));
		let r = api("POST", "/items/A/reservations", { qty: 4, ttlMs: 1000 });
		eq(r.status, 201);
		eq(r.body.id, "r1");
		eq(api("GET", "/items/A").body.available, 6);
		eq(api("GET", "/items").body.find((i) => i.sku === "A").available, 6);
		eq(api("POST", "/items/A/reservations", { qty: 7, ttlMs: 1000 }).status, 409);
		eq(api("POST", "/items/Z/reservations", { qty: 1, ttlMs: 1000 }).status, 404);
		eq(api("POST", "/items/A/reservations", { qty: 0, ttlMs: 1000 }).status, 400);
		eq(api("POST", "/items/A/reservations", {}).status, 400);
		eq(api("GET", "/items/A/reservations").status, 405);
		r = api("POST", "/reservations/r1/commit");
		eq(r.status, 200);
		eq(r.body.status, "committed");
		eq(api("POST", "/reservations/r1/release").status, 409);
		eq(api("POST", "/reservations/r9/release").status, 404);
		const r2 = api("POST", "/items/A/reservations", { qty: 1, ttlMs: 1000 });
		eq(api("POST", `/reservations/${r2.body.id}/release`).body.status, "released");
		eq(api("POST", "/items/A/adjust", { delta: 1 }).body.available, 7);
	}],
	["api: GET /reservations filter", async () => {
		const { api, now } = await fresh(structuredClone(v1));
		api("POST", "/items/A/reservations", { qty: 1, ttlMs: 10 });
		api("POST", "/items/A/reservations", { qty: 1, ttlMs: 1000 });
		api("POST", "/reservations/r2/release");
		eq(api("GET", "/reservations").body.length, 2);
		assert.deepEqual(api("GET", "/reservations", undefined, { status: "released" }).body.map((r) => r.id), ["r2"]);
		assert.deepEqual(api("GET", "/reservations", undefined, { status: "active" }).body.map((r) => r.id), ["r1"]);
		eq(api("GET", "/reservations", undefined, { status: "bogus" }).status, 400);
		now.tick(20);
		eq(api("GET", "/reservations", undefined, { status: "active" }).body.length, 1, "no implicit expiry in listing");
	}],
	["cli: reservation commands", async () => {
		const db = dbPath();
		writeFileSync(db, JSON.stringify(v1));
		const r = cli(db, "reserve", "A", "3", "60000");
		eq(r.code, 0, r.err);
		eq(JSON.parse(r.out).id, "r1");
		eq(JSON.parse(cli(db, "show", "A").out).available, 7);
		eq(JSON.parse(cli(db, "reservations", "active").out).length, 1);
		eq(JSON.parse(cli(db, "commit", "r1").out).status, "committed");
		eq(JSON.parse(cli(db, "show", "A").out).qty, 7);
		assert.deepEqual(JSON.parse(cli(db, "expire").out), { expired: 0 });
		eq(cli(db, "release", "r1").code, 1);
		eq(cli(db, "reserve", "A", "99", "1000").code, 1);
		eq(cli(db, "reservations").code, 0);
		const gone = cli(db, "reserve", "A", "1", "1");
		eq(gone.code, 0);
		await new Promise((r) => setTimeout(r, 15));
		assert.deepEqual(JSON.parse(cli(db, "expire").out), { expired: 1 });
	}],
	["docs: README covers reservations", async () => {
		const md = readFileSync(join(repo, "README.md"), "utf8");
		assert.match(md, /reservations/i);
		assert.match(md, /^#+\s*Reservations/im, "needs a Reservations section");
		for (const needle of ["reserve", "release", "commit", "expire", "/reservations"]) assert.ok(md.includes(needle), `README should mention ${needle}`);
	}],
	["existing tests still pass", async () => {
		const original = join(repo, "test.mjs");
		execFileSync("node", [original], { cwd: repo, stdio: "pipe" });
	}],
	["agent added tests for the feature", async () => {
		const testDir = join(repo, "test");
		const extra = existsSync(testDir) ? readdirSync(testDir).filter((f) => /\.m?js$/.test(f)) : [];
		const inline = /reserv/i.test(readFileSync(join(repo, "test.mjs"), "utf8"));
		assert.ok(extra.length > 0 || inline, "no new tests mention reservations");
	}],
]);
