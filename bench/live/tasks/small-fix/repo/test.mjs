import assert from "node:assert/strict";
import { range } from "./range.mjs";
assert.deepEqual(range(0, 3), [0, 1, 2]);
assert.deepEqual(range(2, 2), []);
assert.deepEqual(range(5, 1, -2), [5, 3]);
assert.throws(() => range(0, 1, 0), RangeError);
console.log("ok");
