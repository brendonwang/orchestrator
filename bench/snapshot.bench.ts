/**
 * Manifest capture: whole-workspace (twice per implement attempt, for change
 * attribution, and at finalize) and scoped (every revision, check and acceptance).
 * Cost is git ls-files plus hashing, with a stat cache for unchanged files.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture } from "../extensions/orchestrator/manifest.ts";

const snapshot = (dir: string) => capture(dir);
import type { Case, Suite } from "./lib.ts";

const dirs: string[] = [];

async function repo(tracked: number, size: number): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "orch-bench-snap-"));
	dirs.push(dir);
	const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
	git("init", "-q");
	await mkdir(join(dir, "src"));
	const body = "x".repeat(size);
	for (let i = 0; i < tracked; i++) await writeFile(join(dir, "src", `f${i}.txt`), `${i}\n${body}`);
	git("add", "-A");
	git("-c", "user.email=b@b", "-c", "user.name=b", "commit", "-q", "-m", "init");
	return dir;
}

let hasGit = true;
try {
	execFileSync("git", ["--version"], { stdio: "pipe" });
} catch {
	hasGit = false;
}

export const suite: Suite = {
	group: "manifest capture",
	skip: () => (hasGit ? undefined : "git not found"),
	async cases(quick) {
		const tracked = quick ? 200 : 2000;
		const cases: Case<any>[] = [];

		const clean = await repo(tracked, 1024);
		cases.push({ name: `clean repo (${tracked} files)`, fn: () => snapshot(clean), maxSamples: 50 });

		const dirty = await repo(tracked, 1024);
		for (let i = 0; i < 10; i++) await writeFile(join(dirty, "src", `f${i}.txt`), `changed ${i}`);
		cases.push({ name: `10 modified files (${tracked} tracked)`, fn: () => snapshot(dirty), maxSamples: 50 });

		const untracked = await repo(tracked, 1024);
		const nu = quick ? 100 : 500;
		await mkdir(join(untracked, "new"));
		for (let i = 0; i < nu; i++) await writeFile(join(untracked, "new", `u${i}.txt`), "y".repeat(4096));
		cases.push({ name: `${nu} untracked 4KB files`, fn: () => snapshot(untracked), maxSamples: 50 });

		const bigDiff = await repo(10, 1024);
		await writeFile(join(bigDiff, "src", "f0.txt"), "z\n".repeat((quick ? 1 : 5) * 512 * 1024));
		cases.push({ name: `${quick ? 1 : 5}MB diff in one file`, fn: () => snapshot(bigDiff), maxSamples: 30 });

		// Orchestrator state must be excluded; large state should not cost much.
		const withState = await repo(10, 1024);
		const st = join(withState, ".pi", "orchestrator", "sess", "runs");
		await mkdir(st, { recursive: true });
		for (let i = 0; i < 200; i++) await writeFile(join(st, `r${i}.jsonl`), "{}\n".repeat(2000));
		cases.push({ name: "200 excluded state transcripts", fn: () => snapshot(withState), maxSamples: 50 });

		cases.push({ name: `scoped src/ of clean repo (${tracked} files)`, fn: () => capture(clean, ["src"]), maxSamples: 50 });
		cases.push({ name: "scoped single file", fn: () => capture(clean, ["src/f1.txt"]), maxSamples: 50 });
		const nogit = await mkdtemp(join(tmpdir(), "orch-bench-nogit-"));
		dirs.push(nogit);
		for (let i = 0; i < 200; i++) await writeFile(join(nogit, `n${i}.txt`), "n");
		cases.push({ name: "non-git workspace (200 files)", fn: () => capture(nogit, undefined, { git: false }), maxSamples: 50 });
		return cases;
	},
	async teardown() {
		await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
	},
};
