// Provided smoke test. The hidden acceptance suite is much broader.
import assert from "node:assert/strict";
import { semver, glob, cron, LruCache, render } from "./src/index.mjs";
assert.equal(semver.compare("1.0.0-rc.1", "1.0.0"), -1);
assert.equal(semver.satisfies("1.4.0", "^1.2.3"), true);
assert.equal(glob.globMatch("src/**/x.js", "src/a/b/x.js"), true);
const c = new LruCache({ max: 2 });
c.set("a", 1).set("b", 2).get("a");
c.set("c", 3);
assert.deepEqual(c.keys(), ["a", "c"]);
assert.equal(render("Hi {{name | upper}}", { name: "ann" }), "Hi ANN");
assert.equal(cron.nextRun("*/15 * * * *", new Date("2026-01-01T00:07:00Z")).toISOString(), "2026-01-01T00:15:00.000Z");
console.log("smoke ok");
