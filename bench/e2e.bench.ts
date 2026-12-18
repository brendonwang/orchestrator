/**
 * End-to-end orchestration overhead: a real pi root session loads the extension
 * and a faux model (zero LLM latency) drives ledger/delegate; workers are real
 * pi subprocesses. Measures process spawn, ledger I/O, snapshot and scheduling
 * cost — not model quality. Skipped when the pi devDependency is missing.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG, loadRoles } from "../extensions/orchestrator/roles.ts";
import type { Case, Suite } from "./lib.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PI = join(root, "node_modules", ".bin", "pi");
const EXT = join(root, "extensions", "orchestrator", "index.ts");
const FAUX = join(root, "test", "fixtures", "faux-provider.ts");
const dirs: string[] = [];

/** Pick roles by capability so the bench survives role renames. */
const roles = [...loadRoles(root, DEFAULT_CONFIG).values()].filter((r) => r.source === "bundled");
const IMPL = roles.find((r) => !r.readOnly)?.name ?? "small";
const SCOUT = roles.find((r) => r.readOnly && r.tools.length)?.name ?? "medium";

interface Ws {
	dir: string;
	repo: string;
	agent: string;
	wrapper: string;
}

async function workspace(concurrency?: number): Promise<Ws> {
	const dir = await mkdtemp(join(tmpdir(), "orch-bench-e2e-"));
	dirs.push(dir);
	const repo = join(dir, "repo");
	const agent = join(dir, "agent");
	await mkdir(repo);
	await mkdir(agent);
	const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
	git("init", "-q");
	git("-c", "user.email=b@b", "-c", "user.name=b", "commit", "-q", "--allow-empty", "-m", "init");
	const wrapper = join(dir, "worker-pi.sh");
	await writeFile(wrapper, `#!/bin/sh\nFAUX_SCRIPT="${dir}/worker.json" exec "${PI}" --offline -e "${FAUX}" "$@"\n`);
	await chmod(wrapper, 0o755);
	await writeFile(join(dir, "worker.json"), JSON.stringify([{ text: 'done\nCOMPLETION {"status":"success","summary":"done"}' }]));
	// Plan mechanics are measured here, not the economic route gate.
	await writeFile(join(agent, "orchestrator.json"), JSON.stringify(concurrency ? { concurrency, gate: "off" } : { gate: "off" }));
	return { dir, repo, agent, wrapper };
}

function runRoot(w: Ws, steps: unknown[], name: string): Promise<void> {
	const script = join(w.dir, `${name}.json`);
	return writeFile(script, JSON.stringify(steps)).then(
		() =>
			new Promise<void>((res, rej) => {
				const p = spawn(PI, ["--offline", "--no-extensions", "-e", FAUX, "-e", EXT, "--model", "faux/m", "--mode", "json", "-p", "--no-session", "go"], {
					cwd: w.repo,
					stdio: ["ignore", "pipe", "pipe"],
					env: { ...process.env, FAUX_SCRIPT: script, PI_CODING_AGENT_DIR: w.agent, PI_ORCHESTRATOR_PI: w.wrapper },
				});
				let out = "";
				let err = "";
				p.stdout.on("data", (c) => (out += c));
				p.stderr.on("data", (c) => (err += c));
				p.on("close", (code) => {
					if (code !== 0) return rej(new Error(`pi exited ${code}: ${err.slice(-500)}`));
					// Fail loudly if any tool result was an error: the bench would measure a broken path.
					for (const l of out.split("\n")) {
						if (!l.includes('"toolResult"')) continue;
						try {
							const e = JSON.parse(l);
							if (e.type === "message_end" && e.message?.role === "toolResult" && e.message.isError) {
								return rej(new Error(`${e.message.toolName} failed: ${JSON.stringify(e.message.content).slice(0, 300)}`));
							}
							// delegate reports dispatch problems as text, not isError: require a worker that actually ran.
							const t = (e.message?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
							if (e.message?.toolName === "delegate" && !/\[\S+ ok /.test(t)) return rej(new Error(`delegate: ${t.slice(0, 300)}`));
						} catch {
							/* noise */
						}
					}
					res();
				});
			}),
	);
}

const consult = (n: number) => [
	{ tool: "delegate", args: { dispatches: Array.from({ length: n }, (_, i) => ({ role: SCOUT, task: `look ${i}` })) } },
	{ text: "done" },
];

const planOnly = { tool: "plan", args: { run: "no", tasks: [{ id: "T1", goal: "g", criteria: [{ id: "c", text: "c", check: "true" }], write: ["x"] }] } };
/** One root call: plan -> dispatch -> scoped capture -> check -> accept; then finalize. */
const fullLoop = [
	{ tool: "plan", args: { tasks: [{ id: "T1", goal: "g", criteria: [{ id: "c", text: "c", check: "true" }], write: ["x"] }] } },
	{ tool: "finalize", args: {} },
	{ text: "done" },
];

const clearState = (w: Ws) => rm(join(w.repo, ".pi"), { recursive: true, force: true });

export const suite: Suite = {
	group: "e2e (real pi, faux model)",
	skip: () => (existsSync(PI) ? undefined : "pi not installed (npm install)"),
	async cases(quick) {
		const samples = quick ? { minSamples: 2, maxSamples: 3 } : { minSamples: 5, maxSamples: 10 };
		const w = await workspace();
		const w1 = await workspace(1);
		const cases: Case<any>[] = [
			{ name: "root session only (no delegate)", fn: () => runRoot(w, [{ text: "done" }], "noop"), after: () => clearState(w), ...samples },
			{ name: "plan + status (root only)", fn: () => runRoot(w, [planOnly, { tool: "status", args: {} }, { text: "done" }], "plan"), after: () => clearState(w), ...samples },
			{ name: "1 consult worker", fn: () => runRoot(w, consult(1), "c1"), after: () => clearState(w), ...samples },
			{ name: "4 consult workers, concurrency 4", fn: () => runRoot(w, consult(4), "c4"), after: () => clearState(w), ...samples },
			{ name: "4 consult workers, concurrency 1", fn: () => runRoot(w1, consult(4), "c4s"), after: () => clearState(w1), ...samples },
			{ name: "full loop: plan (implement, check, accept) + finalize", fn: () => runRoot(w, fullLoop, "loop"), after: () => clearState(w), ...samples },
		];
		if (!quick) cases.push({ name: "8 consult workers, concurrency 4", fn: () => runRoot(w, consult(8), "c8"), after: () => clearState(w), ...samples });
		return cases;
	},
	async teardown() {
		await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
	},
};
