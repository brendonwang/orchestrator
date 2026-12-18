import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./src/store.mjs";
import { createService } from "./src/service.mjs";
import { handle } from "./src/api.mjs";

const svc = createService(openStore(join(mkdtempSync(join(tmpdir(), "inv-")), "db.json")));
let r = handle(svc, { method: "POST", path: "/items", body: { sku: "A", name: "Widget", qty: 5 } });
assert.equal(r.status, 201);
assert.equal(handle(svc, { method: "POST", path: "/items", body: { sku: "A", name: "Dup", qty: 1 } }).status, 409);
assert.equal(handle(svc, { method: "POST", path: "/items/A/adjust", body: { delta: -2 } }).body.qty, 3);
assert.equal(handle(svc, { method: "POST", path: "/items/A/adjust", body: { delta: -9 } }).status, 409);
assert.equal(handle(svc, { method: "GET", path: "/items/B" }).status, 404);
assert.equal(handle(svc, { method: "GET", path: "/items" }).body.length, 1);
console.log("existing tests ok");
