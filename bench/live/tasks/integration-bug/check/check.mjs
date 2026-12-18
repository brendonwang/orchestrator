import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const repo = process.argv[2];
const run = (csv) => {
	const f = join(mkdtempSync(join(tmpdir(), "chk-")), "x.csv");
	writeFileSync(f, csv);
	return JSON.parse(execFileSync("node", [join(repo, "cli.mjs"), f], { encoding: "utf8" }));
};
assert.deepEqual(run(`name,city,zip,age,score\n"Smith, Jane",Boston,02134,41,88.5\nBob,"Portland, OR",97201,35,-3\n"Lee ""Junior"" Kim",Austin,73301,29,100\n`), [
	{ name: "Smith, Jane", city: "Boston", zip: "02134", age: 41, score: 88.5 },
	{ name: "Bob", city: "Portland, OR", zip: "97201", age: 35, score: -3 },
	{ name: 'Lee "Junior" Kim', city: "Austin", zip: "73301", age: 29, score: 100 },
]);
// Hidden cases: CRLF, empty fields, trailing newline absent, text that is not a number.
assert.deepEqual(run(`a,zip,b\r\n1,00501,\r\n"x,y",02,abc`), [
	{ a: 1, zip: "00501", b: "" },
	{ a: "x,y", zip: "02", b: "abc" },
]);
