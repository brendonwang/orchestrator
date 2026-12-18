/**
 * Isolated execution for tasks that need real isolation (overlapping scopes,
 * risky edits): each attempt runs in its own git worktree seeded with the main
 * workspace's current state; its changes come back as a patch that is validated
 * (scope, clean application) before it is merged into the main workspace.
 *
 * Declared write scopes are otherwise advisory for workers (detected after the
 * fact); a worktree is the enforced form.
 */
import { execFile } from "node:child_process";
import { cp, mkdir } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { capture, generatedBytecode, inScope } from "./manifest.ts";

// Git can emit raw non-UTF-8 bytes even with --binary when it classifies a
// file as text. Keep patch transport byte-for-byte in both directions.
function gitBytes(cwd: string, args: string[], input?: Buffer, env?: NodeJS.ProcessEnv): Promise<Buffer> {
	return new Promise((res, rej) => {
		const p = execFile("git", args, { cwd, env, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => (err ? rej(new Error(`git ${args[0]}: ${(stderr.toString() || err.message).trim()}`)) : res(stdout)));
		if (input !== undefined) {
			p.stdin?.end(input);
		}
	});
}

async function git(cwd: string, args: string[]): Promise<string> {
	return (await gitBytes(cwd, args)).toString();
}

const CONTENT = ["--", ".", ":(exclude,top,glob)**/.pi/orchestrator/**"];
const ID = ["-c", "user.email=orchestrator@local", "-c", "user.name=orchestrator", "-c", "commit.gpgsign=false"];

export interface Worktree {
	dir: string;
	/** Tree holding the seeded base state, including explicitly scoped ignored files. */
	base: string;
	scopes?: string[];
	/** Private patch index and objects, removed with the worktree. */
	patchEnv?: NodeJS.ProcessEnv;
}

/** Create a worktree at `dir` mirroring the main workspace (HEAD + uncommitted + untracked). */
export async function createWorktree(root: string, dir: string, scopes: string[] = []): Promise<Worktree> {
	await mkdir(dirname(dir), { recursive: true });
	await git(root, ["worktree", "add", "--detach", "-q", dir, "HEAD"]);
	try {
		return await seedWorktree(root, dir, scopes.filter(Boolean));
	} catch (err) {
		await removeWorktree(root, { dir, base: "" });
		throw err;
	}
}

// Use the same scoped file set as evidence capture. Never force-add ignored
// content to the repository's object store or expose it in the worker's index.
async function stageScope(wt: Worktree): Promise<void> {
	if (!wt.scopes?.length) return;
	const m = await capture(wt.dir, wt.scopes, { git: true });
	const files = m.entries.map((e) => e.p);
	if (!files.length) return;
	await gitBytes(wt.dir, ["--literal-pathspecs", "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
		Buffer.from(files.join("\0") + "\0"), wt.patchEnv);
}

async function seedWorktree(root: string, dir: string, scopes: string[]): Promise<Worktree> {
	const tracked = await gitBytes(root, ["diff", "HEAD", "--binary", ...CONTENT]);
	if (tracked.length) await gitBytes(dir, ["apply", "--binary", "--whitespace=nowarn", "-"], tracked);
	const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard", "-z", ...CONTENT])).split("\0").filter(Boolean);
	for (const f of untracked) {
		if (generatedBytecode(f)) continue;
		await mkdir(dirname(join(dir, f)), { recursive: true });
		await cp(join(root, f), join(dir, f), { verbatimSymlinks: true });
	}
	await git(dir, ["add", "-A"]);
	await git(dir, [...ID, "commit", "-q", "--allow-empty", "--no-verify", "-m", "orchestrator base"]);
	const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
	if (!scopes.length) return { dir, base };

	const gitDir = (await git(dir, ["rev-parse", "--absolute-git-dir"])).trim();
	const objects = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "objects"])).trim();
	const privateObjects = join(gitDir, "orchestrator-objects");
	await mkdir(privateObjects, { recursive: true });
	const patchEnv = {
		...process.env,
		GIT_INDEX_FILE: join(gitDir, "orchestrator-index"),
		GIT_OBJECT_DIRECTORY: privateObjects,
		GIT_ALTERNATE_OBJECT_DIRECTORIES: [objects, process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter),
	};
	const wt = { dir, base, scopes, patchEnv };
	await gitBytes(dir, ["read-tree", base], undefined, patchEnv);
	const seeded = new Set((await git(dir, ["ls-files", "-z"])).split("\0"));
	const m = await capture(root, scopes, { git: true });
	for (const { p } of m.entries) {
		if (seeded.has(p)) continue;
		await mkdir(dirname(join(dir, p)), { recursive: true });
		await cp(join(root, p), join(dir, p), { verbatimSymlinks: true });
	}
	await stageScope(wt);
	wt.base = (await gitBytes(dir, ["write-tree"], undefined, patchEnv)).toString().trim();
	return wt;
}

export interface MergeResult {
	ok: boolean;
	changed: string[];
	outOfScope: string[];
	error?: string;
}

/**
 * Validate and merge the worktree's changes into the main workspace: every
 * changed path must be inside `scope` (when declared) and the patch must apply
 * cleanly to the current main state; otherwise nothing is applied.
 */
export async function mergeWorktree(root: string, wt: Worktree, scope: string[], ci = false, beforeApply?: () => void | Promise<void>): Promise<MergeResult> {
	const patchGit = (args: string[]) => gitBytes(wt.dir, args, undefined, wt.patchEnv);
	// Preserve tracked bytecode changes. stageScope adds explicit cache artifacts.
	await patchGit(["add", "-u"]);
	await patchGit(["add", "-A", "--", ".", ":(exclude,glob)**/__pycache__/*.pyc"]);
	await stageScope(wt);
	const names = (await patchGit(["diff", "--cached", "--no-renames", "--name-only", "-z", wt.base])).toString().split("\0").filter(Boolean);
	const outOfScope = scope.length ? names.filter((p) => !inScope(p, scope, ci)) : [];
	if (outOfScope.length) return { ok: false, changed: names, outOfScope, error: `changes outside write scope: ${outOfScope.join(", ")}` };
	if (!names.length) {
		// A no-op submission still captures and assesses shared outputs.
		await beforeApply?.();
		return { ok: true, changed: [], outOfScope: [] };
	}
	const patch = await patchGit(["diff", "--cached", "--no-renames", "--binary", wt.base]);
	try {
		await gitBytes(root, ["apply", "--check", "--binary", "--whitespace=nowarn", "-"], patch);
	} catch (err) {
		return { ok: false, changed: names, outOfScope: [], error: `merge conflict with the current workspace: ${(err as Error).message.slice(0, 400)}` };
	}
	await beforeApply?.();
	await gitBytes(root, ["apply", "--binary", "--whitespace=nowarn", "-"], patch);
	return { ok: true, changed: names.sort(), outOfScope: [] };
}

export async function removeWorktree(root: string, wt: Worktree): Promise<void> {
	await git(root, ["worktree", "remove", "--force", wt.dir]).catch(() => undefined);
	await git(root, ["worktree", "prune"]).catch(() => undefined);
}
