import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bundledAgentsDir, DEFAULT_CONFIG, loadConfig, loadRoles, parseRole } from "../extensions/orchestrator/roles.ts";
import { compact, parseCompletion, runWorker } from "../extensions/orchestrator/worker.ts";

/** Fake pi: records argv, emits pi JSON-mode events, honors FAKE_MODE. */
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(process.argv.slice(2)));
const mode = process.env.FAKE_MODE || "ok";
const emit = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
if (mode === "hang") { setInterval(() => {}, 1000); return; }
emit({ type: "message_end", message: { role: "user", content: "x" } });
const repair = process.argv.includes("--no-tools") && process.argv.at(-1).startsWith("Your final answer");
if (repair) {
  emit({ type: "message_end", message: { role: "assistant", usage: { input: 10, output: 5 }, content: [{ type: "text", text: 'COMPLETION {"status":"success","summary":"repaired"}' }] } });
  return;
}
if (mode === "infra") { emit({ type: "message_end", message: { role: "assistant", errorMessage: "429 rate limit exceeded", content: [] } }); process.exit(1); }
emit({ type: "message_end", message: { role: "assistant", model: "fake-1", usage: { input: 1000, output: 50, cost: { total: 0.001 } },
  content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "npm test" } }] } });
emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: true });
const tail = mode === "nocompletion" ? "" : '\\nCOMPLETION {"status":"success","summary":"done","checks":[{"command":"npm test","result":"PASS"}],"criteria":[{"id":"c1","result":"PASS"}]}';
emit({ type: "message_end", message: { role: "assistant", usage: { input: 1200, output: 80 },
  content: [{ type: "text", text: (mode === "long" ? "R".repeat(5000) : "T1 a1 PASS: done") + tail }] } });
if (mode === "fail") { process.stderr.write("boom\\n"); process.exit(3); }
`;

async function setup() {
	const dir = await mkdtemp(join(tmpdir(), "worker-"));
	const bin = join(dir, "fake-pi.cjs");
	await writeFile(bin, FAKE);
	await chmod(bin, 0o755);
	process.env.PI_ORCHESTRATOR_PI = bin;
	process.env.FAKE_ARGV = join(dir, "argv.json");
	const roles = loadRoles(dir, { ...DEFAULT_CONFIG, concurrency: 1 });
	return { dir, roles };
}

test("bundled roles parse with expected tool restrictions", () => {
	const roles = loadRoles(tmpdir(), { ...DEFAULT_CONFIG, roles: { small: { model: "p/m", thinking: "high" } } });
	for (const n of ["small", "small-scout", "small-ops", "light", "large", "xlarge", "medium"]) assert.ok(roles.get(n), n);
	assert.equal(roles.get("light")!.tools.length, 0);
	assert.equal(roles.get("small-scout")!.readOnly, true, "no edit/write: cannot implement");
	assert.ok(roles.get("small-scout")!.tools.includes("bash"), "can run checks");
	assert.equal(roles.get("small")!.readOnly, false);
	assert.equal(roles.get("small")!.model, "p/m");
	assert.equal(roles.get("small")!.thinking, "high");
	assert.ok(bundledAgentsDir().endsWith("agents"));
	assert.equal(parseRole("no frontmatter", "user"), null);
});

test("codex preset maps roles to Codex models; explicit role overrides win; billing is subscription", async () => {
	const roles = loadRoles(tmpdir(), { ...DEFAULT_CONFIG, preset: "codex", roles: { large: { thinking: "xhigh" } } });
	assert.equal(roles.get("small")!.model, "openai-codex/gpt-6-luna");
	assert.equal(roles.get("small")!.thinking, "medium");
	assert.equal(roles.get("small-scout")!.thinking, "high");
	assert.equal(roles.get("large")!.model, "openai-codex/gpt-6.2-sol");
	assert.equal(roles.get("large")!.thinking, "xhigh", "explicit override wins over the preset");
	assert.equal(loadRoles(tmpdir(), DEFAULT_CONFIG).get("small")!.model, undefined, "no preset: workers use the root model");
	const dir = await mkdtemp(join(tmpdir(), "preset-"));
	await mkdir(join(dir, ".pi"), { recursive: true });
	await writeFile(join(dir, ".pi", "orchestrator.json"), JSON.stringify({ preset: "codex" }));
	assert.equal(loadConfig(dir).billing["openai-codex"], "subscription");
});

test("project config cannot opt into project-local role prompts", async () => {
	const dir = await mkdtemp(join(tmpdir(), "cfg-"));
	await mkdir(join(dir, ".pi"), { recursive: true });
	await writeFile(join(dir, ".pi", "orchestrator.json"), JSON.stringify({ projectRoles: true, concurrency: 2 }));
	const c = loadConfig(dir);
	assert.equal(c.projectRoles, false);
	assert.equal(c.concurrency, 2);
});

test("worker runs isolated, returns compact answer, usage and transcript", async () => {
	const { dir, roles } = await setup();
	const r = await runWorker({ worker: "small-1", role: roles.get("small")!, task: "do it", cwd: dir, stateDir: join(dir, "state"), defaultModel: "prov/root", timeoutMs: 0 });
	assert.equal(r.ok, true, r.error);
	assert.equal(r.output, "T1 a1 PASS: done", "COMPLETION line stripped from prose");
	assert.equal(r.completion?.status, "success");
	assert.deepEqual(r.completion?.criteria, [{ id: "c1", result: "PASS", note: undefined }]);
	assert.deepEqual(r.observed, [{ command: "npm test", ok: false }], "actual tool outcome captured, contradicting the claim");
	assert.equal(r.usage.turns, 2);
	assert.equal(r.usage.input, 2200);
	assert.equal(r.model, "fake-1");
	const argv: string[] = JSON.parse(await readFile(process.env.FAKE_ARGV!, "utf8"));
	for (const f of ["--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates"]) assert.ok(argv.includes(f), f);
	assert.ok(!argv.includes("--no-context-files"), "small loads context files");
	assert.equal(argv[argv.indexOf("--model") + 1], "prov/root");
	assert.equal(argv[argv.indexOf("--session-id") + 1], "small-1");
	assert.equal(argv[argv.indexOf("--tools") + 1], "read,bash,edit,write,grep,find,ls");
	assert.equal(argv.at(-1), "do it");
	assert.match(await readFile(r.transcript, "utf8"), /npm test/);
});

test("read-only and no-tool roles get restricted tool flags", async () => {
	const { dir, roles } = await setup();
	await runWorker({ worker: "light-1", role: roles.get("light")!, task: "route", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 0 });
	const argv: string[] = JSON.parse(await readFile(process.env.FAKE_ARGV!, "utf8"));
	assert.ok(argv.includes("--no-tools"));
	assert.ok(argv.includes("--no-context-files"));
	assert.ok(!argv.includes("--model"), "no model flag when none configured");
});

test("worker failure, infra failure, truncation, timeout and completion repair are reported", async () => {
	const { dir, roles } = await setup();
	const small = roles.get("small")!;
	process.env.FAKE_MODE = "fail";
	const f = await runWorker({ worker: "w", role: small, task: "t", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 0 });
	assert.equal(f.ok, false);
	assert.equal(f.failure, "task");
	assert.match(f.error!, /boom/);
	process.env.FAKE_MODE = "infra";
	const i = await runWorker({ worker: "w", role: small, task: "t", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 0 });
	assert.equal(i.failure, "infra");
	assert.match(i.error!, /rate limit/);
	process.env.FAKE_MODE = "long";
	const l = await runWorker({ worker: "w", role: small, task: "t", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 0 });
	assert.equal(l.truncated, true);
	assert.ok(l.output.length < 1300);
	process.env.FAKE_MODE = "nocompletion";
	const n = await runWorker({ worker: "w", role: small, task: "t", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 0 });
	assert.equal(n.completion?.summary, "repaired", "one bounded repair turn");
	assert.equal(n.usage.turns, 3);
	process.env.FAKE_MODE = "hang";
	const h = await runWorker({ worker: "w", role: small, task: "t", cwd: dir, stateDir: join(dir, "s"), timeoutMs: 300 });
	assert.equal(h.ok, false);
	assert.equal(h.failure, "infra");
	assert.match(h.error!, /timeout/);
	delete process.env.FAKE_MODE;
});

test("compact keeps head and tail", () => {
	const c = compact(`HEAD${"x".repeat(100)}TAIL`, 40);
	assert.ok(c.truncated && c.text.startsWith("HEAD") && c.text.endsWith("TAIL"));
});

test("completion parsing validates structure", () => {
	assert.equal(parseCompletion("no line").error, "no COMPLETION line");
	const fenced = parseCompletion('COMPLETION:\n```json\n{"status":"failed","criteria":[{"id":"c1","result":"FAIL","location":"x.py:42"}]}\n```');
	assert.equal(fenced.completion?.criteria?.[0].location, "x.py:42");
	assert.match(parseCompletion("x\nCOMPLETION {bad").error!, /not valid JSON/);
	assert.match(parseCompletion('COMPLETION {"status":"great"}').error!, /status must be/);
	const ok = parseCompletion('report\n`COMPLETION {"status":"blocked","summary":"s","escalation":{"question":"which API?"},"criteria":[{"id":"c1","result":"MAYBE"}]}`');
	assert.equal(ok.prose, "report");
	assert.equal(ok.completion?.escalation?.question, "which API?");
	assert.equal(ok.completion?.criteria?.[0].result, "NOT_RUN", "unknown results are not passes");
});
