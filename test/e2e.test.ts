/**
 * End-to-end: real pi root session loads the extension and a faux model drives
 * ledger/delegate; delegated workers are real pi processes (all worker flags
 * exercised) whose own faux model is injected via -e through a wrapper.
 * Skipped when the pi CLI devDependency is not installed.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const PI = join(root, "node_modules", ".bin", "pi");
const EXT = join(root, "extensions", "orchestrator", "index.ts");
const FAUX = join(here, "fixtures", "faux-provider.ts");

async function workspace() {
	const dir = await mkdtemp(join(tmpdir(), "orch-e2e-"));
	const repo = join(dir, "repo");
	const agent = join(dir, "agent");
	await mkdir(repo);
	await mkdir(agent);
	// These tests exercise the plan path itself, not the economic route gate.
	await writeFile(join(agent, "orchestrator.json"), JSON.stringify({ gate: "off" }));
	const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
	git("init", "-q");
	git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
	// Worker wrapper: real pi plus the faux provider (explicit -e loads despite --no-extensions).
	const wrapper = join(dir, "worker-pi.sh");
	await writeFile(
		wrapper,
		`#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/worker-argv.txt"\nFAUX_SCRIPT="${dir}/worker.json" exec "${PI}" --offline -e "${FAUX}" "$@"\n`,
	);
	await chmod(wrapper, 0o755);
	await writeFile(
		join(dir, "worker.json"),
		JSON.stringify([
			{ tool: "write", args: { path: "thing.txt", content: "made" } },
			{ text: 'wrote thing.txt\nCOMPLETION {"status":"success","summary":"made thing","criteria":[{"id":"c2","result":"PASS"}]}' },
		]),
	);
	return { dir, repo, agent, wrapper };
}

function runRoot(w: Awaited<ReturnType<typeof workspace>>, steps: unknown[]) {
	const script = join(w.dir, "root.json");
	return writeFile(script, JSON.stringify(steps)).then(() => {
		const r = spawnSync(
			PI,
			["--offline", "--no-extensions", "-e", FAUX, "-e", EXT, "--model", "faux/m", "--mode", "json", "-p", "--no-session", "go"],
			{
				cwd: w.repo,
				encoding: "utf8",
				timeout: 60_000,
				env: { ...process.env, FAUX_SCRIPT: script, PI_CODING_AGENT_DIR: w.agent, PI_ORCHESTRATOR_PI: w.wrapper, ORCHESTRATOR_USAGE_FILE: join(w.dir, "usage.json") },
			},
		);
		const events = r.stdout
			.split("\n")
			.filter(Boolean)
			.flatMap((l) => {
				try {
					return [JSON.parse(l)];
				} catch {
					return [];
				}
			});
		const results = events
			.filter((e) => e.type === "message_end" && e.message?.role === "toolResult")
			.map((e) => ({
				tool: e.message.toolName as string,
				error: !!e.message.isError,
				text: (e.message.content ?? []).map((c: any) => c.text ?? "").join(""),
			}));
		const declarations = events.filter((e) => e.type === "message_end" && e.message?.role === "system")
			.map((e) => (e.message.toolsAdded ?? []).map((tool: any) => tool.name as string));
		return { r, results, declarations };
	});
}

test("plan runs end to end through real pi workers: dispatch, checks, acceptance, finalize", { skip: !existsSync(PI) }, async () => {
	const w = await workspace();
	const { r, results, declarations } = await runRoot(w, [
		{ tool: "plan", args: { tasks: [{ id: "bad!", goal: "", criteria: [] }] } },
		{
			tool: "plan",
			args: {
				objective: "make thing",
				tasks: [{ id: "T1", goal: "make thing", write: ["thing.txt"], criteria: [{ id: "exists", text: "thing exists", check: "test -f thing.txt" }, "content is sensible"] }],
				checks: ["grep -q made thing.txt"],
			},
		},
		{ tool: "finalize", args: {} },
		{ tool: "status", args: { id: "T1", detail: "diagnostic" } },
		{ text: "done" },
	]);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(
		results.map((x) => x.tool),
		["plan", "plan", "finalize", "status"],
	);
	const [bad, plan, fin, show] = results;
	assert.ok(declarations[0].includes("plan") && !declarations[0].includes("finalize"));
	assert.ok(declarations.slice(1).flat().includes("finalize"));
	assert.ok(bad.error, "invalid plan is a tool error");
	assert.match(bad.text, /plan rejected \(\d+\)[\s\S]*bad id[\s\S]*goal required[\s\S]*criterion required/);
	assert.match(plan.text, /plan v1: \+T1/);
	assert.match(plan.text, /exists=PASS/);
	assert.doesNotMatch(plan.text, /objective:|queued|economics:|econ:|critical order|log:/);
	assert.ok(plan.text.length < 200, plan.text);
	assert.match(plan.text, /T1 DONE @T1@r1/);
	assert.match(fin.text, /final final1 PASS/);
	assert.match(fin.text, /project COMPLETED/);
	assert.match(show.text, /exists v1 PASS/);
	assert.match(show.text, /c2 v1 PASS/);
	assert.match(await readFile(join(w.repo, "thing.txt"), "utf8"), /made/);

	// Worker flags were accepted by real pi and isolate the worker.
	const argv = (await readFile(join(w.dir, "worker-argv.txt"), "utf8")).split("\n");
	for (const f of ["--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--session-id", "--append-system-prompt"]) {
		assert.ok(argv.includes(f), f);
	}
	assert.equal(argv[argv.indexOf("--model") + 1], "faux/m", "workers inherit the root model by default");
});

test("high-risk task gets an automatic independent verifier and waits for root finalize", { skip: !existsSync(PI) }, async () => {
	const w = await workspace();
	await writeFile(
		join(w.dir, "worker.json"),
		JSON.stringify([
			{ tool: "bash", args: { command: "test -d .git && echo here" } },
			{ text: 'checked\nCOMPLETION {"status":"success","summary":"ok","criteria":[{"id":"c1","result":"PASS"}]}' },
		]),
	);
	const { r, results } = await runRoot(w, [
		{ tool: "plan", args: { tasks: [{ id: "H", goal: "auth", risk: "high", write: ["auth"], criteria: ["rejects bad token"] }] } },
		{ tool: "finalize", args: {} },
		{ text: "done" },
	]);
	assert.equal(r.status, 0, r.stderr);
	const [plan, fin] = results;
	assert.doesNotMatch(plan.text, /probe design queued|verify queued|log:/);
	const { workers } = JSON.parse(await readFile(join(w.dir, "usage.json"), "utf8"));
	assert.equal(workers.find((a: any) => a.purpose === "verify").worker, workers.find((a: any) => a.purpose === "design").worker);
	assert.match(plan.text, /awaiting root finalize \(high risk\)/);
	assert.match(fin.text, /H DONE @H@r1/);
	assert.match(fin.text, /project COMPLETED/);
});

test("consult delegate returns compact answers with attempt ids", { skip: !existsSync(PI) }, async () => {
	const w = await workspace();
	await writeFile(join(w.dir, "worker.json"), JSON.stringify([{ text: 'use a trie\nCOMPLETION {"status":"success","summary":"trie"}' }]));
	const { r, results } = await runRoot(w, [
		{ tool: "delegate", args: { dispatches: [
			{ role: "large", task: "run a test", requiredTools: ["bash"] },
			{ role: "large", task: "best structure?", requiredTools: ["read"] },
			{ role: "small-scout", task: "find x" },
		] } },
		{ text: "done" },
	]);
	assert.equal(r.status, 0, r.stderr);
	assert.match(results[0].text, /\[large\] missing required tools: bash.*small-scout/);
	assert.match(results[0].text, /\[large-1 ok d\d+\][\s\S]*use a trie/);
	assert.doesNotMatch(results[0].text, /log:|\.jsonl/);
	assert.match(results[0].text, /\[small-scout-1 ok/);
	const saved = await readFile(join(w.dir, "usage.json"), "utf8");
	assert.doesNotMatch(saved, /use a trie|best structure|find x|faux-script|credential/);
	const summary = JSON.parse(saved);
	assert.equal(summary.finalized, true);
	assert.equal(summary.root.length, 2);
	assert.equal(summary.workers.length, 2);
	assert.equal(summary.routes[0].route, "batch");
	assert.equal(summary.workers[0].model, "faux/m");
	assert.equal(summary.workers[0].effort, "high");
	assert.ok(summary.waitingMs > 0);
});

test("Pi plan preview cannot dispatch or persist an amendment on an active plan", { skip: !existsSync(PI) }, async () => {
	const w = await workspace();
	const { r, results } = await runRoot(w, [
		{ tool: "plan", args: { tasks: [{ id: "A", goal: "write", write: ["thing.txt"], criteria: [{ text: "exists", check: "test -f thing.txt" }] }] } },
		{ tool: "plan", args: { run: "no", tasks: [{ id: "B", goal: "preview", write: ["other.txt"], criteria: ["works"] }] } },
		{ tool: "status", args: {} },
		{ tool: "finalize", args: {} },
		{ text: "done" },
	]);
	assert.equal(r.status, 0, r.stderr);
	assert.match(results[1].text, /preview v2: \+B/);
	assert.match(results[2].text, /plan v1/);
	assert.match(results[3].text, /project COMPLETED/);
});

test("Pi redirects routine log reads and returns only changed tasks after resolve", { skip: !existsSync(PI) }, async () => {
	const w = await workspace();
	await writeFile(join(w.dir, "worker.json"), JSON.stringify([{ text: 'COMPLETION {"status":"success","summary":"checked"}' }]));
	const { r, results } = await runRoot(w, [
		{ tool: "plan", args: { tasks: [
			{ id: "A", goal: "first", write: ["a"], criteria: [{ text: "check", check: "true" }] },
			{ id: "B", goal: "second", write: ["b"], criteria: [{ text: "check", check: "true" }] },
		] } },
		{ tool: "resolve", args: { action: "reopen", task: "A", note: "repeat", wait: "all" } },
		{ tool: "read", args: { path: "<worker-log>" } },
		{ tool: "read", args: { path: "<worker-log>", limit: 1 } },
		{ tool: "status", args: { id: "d1", detail: "full" } },
		{ text: "done" },
	]);
	assert.equal(r.status, 0, r.stderr);
	assert.match(results[1].text, /A DONE @A@r2/);
	assert.doesNotMatch(results[1].text, /B DONE|queued|project OPEN|objective:/);
	assert.match(results[2].text, /d\d+ implement.*checked[\s\S]*Worker transcript omitted/);
	assert.doesNotMatch(results[2].text, /"type":"session"|toolsAdded/);
	assert.match(results[3].text, /"type":"session"/);
	assert.match(results[4].text, /\.jsonl/);
	const { rootContext } = JSON.parse(await readFile(join(w.dir, "usage.json"), "utf8"));
	assert.equal(rootContext.transcriptReads, 2);
	assert.equal(rootContext.toolResultChars.resolve, results[1].text.length);
	assert.ok(rootContext.cumulativeInput >= rootContext.peakInput);
});
