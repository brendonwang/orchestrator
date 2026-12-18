/**
 * Scoped content manifests: the identity of a task's outputs and inputs.
 *
 * A manifest is a sorted list of entries (path, type, mode, full sha256) for the
 * files under a set of scope paths, or for the whole workspace. Serialization is
 * deterministic and unambiguous (NUL-separated fields), digests are full sha256
 * internally and truncated only for display. Works with or without git.
 *
 * Pure node: no pi imports.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Repo-relative state paths never count toward any manifest. */
export const STATE_EXCLUDE = ".pi/orchestrator";
/** Never descended into unless a scope names them explicitly. */
const SKIP_DIRS = new Set([".git", "node_modules"]);

export interface Entry {
	/** Workspace-relative POSIX path. */
	p: string;
	/** f = regular file, l = symlink (target hashed, not followed). */
	t: "f" | "l";
	/** Executable bit (files only). */
	x: boolean;
	/** Full sha256 hex of content (file) or link target (symlink). */
	h: string;
}

export interface Manifest {
	entries: Entry[];
	/** Full sha256 over the canonical serialization. */
	digest: string;
}

export class SnapshotError extends Error {}

export interface Diff {
	added: string[];
	modified: string[];
	deleted: string[];
	/** [from, to] pairs detected by identical content. */
	renamed: [string, string][];
	/** Same path whose type changed (file <-> symlink). */
	typeChanged: string[];
}

export function short(digest: string): string {
	return digest.slice(0, 12);
}

export function serialize(entries: Entry[]): string {
	return entries.map((e) => `${e.p}\0${e.t}\0${e.x ? 1 : 0}\0${e.h}\n`).join("");
}

export function makeManifest(entries: Entry[]): Manifest {
	const sorted = [...entries].sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
	for (let i = 1; i < sorted.length; i++) {
		if (sorted[i].p === sorted[i - 1].p) throw new SnapshotError(`duplicate manifest path ${sorted[i].p}`);
	}
	return { entries: sorted, digest: createHash("sha256").update(serialize(sorted)).digest("hex") };
}

/** Digest of arbitrary identity parts; stable key order. */
export function identity(parts: Record<string, unknown>): string {
	const canon = (v: unknown): unknown =>
		Array.isArray(v)
			? v.map(canon)
			: v && typeof v === "object"
				? Object.fromEntries(
						Object.keys(v as object)
							.sort()
							.map((k) => [k, canon((v as Record<string, unknown>)[k])]),
					)
				: v;
	return createHash("sha256").update(JSON.stringify(canon(parts))).digest("hex");
}

// ---------------------------------------------------------------- paths

const caseCache = new Map<string, boolean>();

/** True if the filesystem holding `dir` is case-insensitive (probed once). */
export function caseInsensitive(dir: string): boolean {
	const cached = caseCache.get(dir);
	if (cached !== undefined) return cached;
	let result = false;
	try {
		const real = realpathSync(dir);
		const flipped = real.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
		if (flipped !== real && existsSync(flipped)) {
			result = statSync(flipped).ino === statSync(real).ino;
		}
	} catch {
		/* default: case-sensitive */
	}
	caseCache.set(dir, result);
	return result;
}

/** Realpath of the longest existing prefix of an absolute path, plus the remainder. */
function realPrefix(abs: string): string {
	let head = abs;
	const tail: string[] = [];
	while (!existsSync(head)) {
		const parent = resolve(head, "..");
		if (parent === head) break;
		tail.unshift(head.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
		head = parent;
	}
	let real = head;
	try {
		real = realpathSync(head);
	} catch {
		/* keep lexical */
	}
	return tail.length ? join(real, ...tail) : real;
}

/**
 * Normalize a scope path to a workspace-relative POSIX key: resolves relative
 * paths against the workspace, follows symlink aliases of existing prefixes,
 * drops trailing slashes and simple globs ("src/**", "src/*"), and case-folds on
 * case-insensitive filesystems. Throws for paths outside the workspace.
 */
export function normalizeScope(workspace: string, p: string, base: string = workspace): string {
	let raw = p.trim().replace(/^@/, "").replace(/\\/g, "/");
	raw = raw.replace(/\/\*\*?(\/\*\*?)*$/, "").replace(/\/+$/, "");
	if ((raw === "" || raw === "." || raw === "*" || raw === "**") && resolve(base) === resolve(workspace)) return "";
	if (raw === "*" || raw === "**") raw = ".";
	if (/[*?[\]]/.test(raw)) throw new SnapshotError(`unsupported glob in scope "${p}"; use a path prefix`);
	const rootReal = realPrefix(resolve(workspace));
	const abs = realPrefix(isAbsolute(raw) ? raw : resolve(base, raw));
	const rel = relative(rootReal, abs);
	if (rel.startsWith("..") || isAbsolute(rel)) throw new SnapshotError(`scope "${p}" is outside the workspace`);
	const posix = rel.split(sep).join("/");
	if (posix === "") return "";
	return caseInsensitive(rootReal) ? posix.toLowerCase() : posix;
}

/** Scope overlap on normalized keys ("" = whole workspace). */
export function overlaps(a: string, b: string): boolean {
	if (a === "" || b === "") return true;
	return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function inScope(path: string, scopes: string[], ci = false): boolean {
	const p = ci ? path.toLowerCase() : path;
	return scopes.some((s) => s === "" || p === s || p.startsWith(`${s}/`));
}

// ---------------------------------------------------------------- capture

interface CacheEntry {
	mtimeMs: number;
	ctimeMs: number;
	size: number;
	ino: number;
	h: string;
}

/** Stat cache: skips rehashing unchanged files. Only trusted for files not modified within the racy window. */
const hashCache = new Map<string, CacheEntry>();
const RACY_MS = 2000;

async function hashFile(abs: string, st: { mtimeMs: number; ctimeMs: number; size: number; ino: number }, started: number): Promise<string> {
	const c = hashCache.get(abs);
	if (c && c.mtimeMs === st.mtimeMs && c.ctimeMs === st.ctimeMs && c.size === st.size && c.ino === st.ino) return c.h;
	let buf: Buffer;
	try {
		buf = await readFile(abs);
	} catch (err) {
		throw new SnapshotError(`unreadable ${abs}: ${(err as Error).message}`);
	}
	const h = createHash("sha256").update(buf).digest("hex");
	if (st.mtimeMs < started - RACY_MS) hashCache.set(abs, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, h });
	return h;
}

async function entryFor(root: string, rel: string, started: number): Promise<Entry | "dir" | null> {
	const abs = join(root, rel);
	let st;
	try {
		st = await lstat(abs);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new SnapshotError(`unreadable ${rel}: ${(err as Error).message}`);
	}
	if (st.isSymbolicLink()) {
		let target: string;
		try {
			target = await readlink(abs);
		} catch (err) {
			throw new SnapshotError(`unreadable link ${rel}: ${(err as Error).message}`);
		}
		return { p: rel, t: "l", x: false, h: createHash("sha256").update(target).digest("hex") };
	}
	if (st.isDirectory()) return "dir";
	if (!st.isFile()) return null; // sockets, fifos: not content
	return { p: rel, t: "f", x: (st.mode & 0o111) !== 0, h: await hashFile(abs, st, started) };
}

/** Keep tracked files and explicitly declared cache artifacts in revision identity. */
export function generatedBytecode(rel: string, scope = ""): boolean {
	return /(?:^|\/)__pycache__\/[^/]+\.pyc$/.test(rel) &&
		!/(?:^|\/)__pycache__(?:\/|$)/.test(scope);
}

function gitPaths(list: string, scope = ""): string[] {
	// git ls-files -t prefixes untracked paths with "? ".
	return list.split("\0").filter((p) => p && !(p.startsWith("? ") && generatedBytecode(p.slice(2), scope))).map((p) => p.slice(2));
}

function excluded(rel: string): boolean {
	// Pi can be started in any package of a monorepo.
	return `/${rel}/`.includes(`/${STATE_EXCLUDE}/`);
}

async function walk(root: string, rel: string, out: Entry[], started: number, explicit: boolean, scope = rel): Promise<void> {
	if (excluded(rel) || generatedBytecode(rel, scope)) return;
	const e = await entryFor(root, rel, started);
	if (e === null) return;
	if (e !== "dir") {
		out.push(e);
		return;
	}
	const name = rel.split("/").pop() ?? "";
	if (!explicit && SKIP_DIRS.has(name)) return;
	let names: string[];
	try {
		names = await readdir(join(root, rel));
	} catch (err) {
		throw new SnapshotError(`unreadable dir ${rel || "."}: ${(err as Error).message}`);
	}
	for (const n of names.sort()) await walk(root, rel ? `${rel}/${n}` : n, out, started, false, scope);
}

function git(cwd: string, args: string[]): Promise<string> {
	return new Promise((res, rej) =>
		execFile("git", args, { cwd, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => (err ? rej(err) : res(stdout))),
	);
}

/** Workspace root: git toplevel when in a repo, else the directory itself. */
export async function workspaceRoot(cwd: string): Promise<{ root: string; git: boolean }> {
	try {
		const top = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
		if (top) return { root: top, git: true };
	} catch {
		/* not a repo */
	}
	return { root: resolve(cwd), git: false };
}

/**
 * Capture a manifest of `scopes` (normalized workspace-relative keys) under
 * `root`, or of the whole workspace when scopes is undefined or contains "".
 * Whole-workspace capture uses git's tracked + untracked-not-ignored set when in a
 * repository; explicitly scoped paths are walked directly, so ignored files the
 * task declares are included. Throws SnapshotError for unreadable content.
 */
export async function capture(root: string, scopes?: string[], opts: { git?: boolean } = {}): Promise<Manifest> {
	const started = Date.now();
	const out: Entry[] = [];
	const whole = !scopes || scopes.includes("");
	if (whole) {
		const useGit = opts.git ?? (await workspaceRoot(root)).git;
		if (useGit) {
			let listed: string[];
			try {
				listed = gitPaths(await git(root, ["ls-files", "-t", "-co", "--exclude-standard", "-z", "--full-name"]));
			} catch (err) {
				throw new SnapshotError(`git ls-files failed: ${(err as Error).message}`);
			}
			for (const rel of [...new Set(listed)].sort()) {
				if (excluded(rel)) continue;
				const e = await entryFor(root, rel, started);
				if (e && e !== "dir") out.push(e);
				// A tracked path that became a directory (submodule or type change): walk it.
				else if (e === "dir") await walk(root, rel, out, started, true);
			}
		} else {
			await walk(root, "", out, started, true);
		}
	}
	// An explicitly named child can be ignored by Git even when its parent
	// is visible. Deduplicate files after resolving each requested scope.
	const roots = [...new Set(scopes?.filter(Boolean))].sort();
	if (roots.length) {
		const ci = caseInsensitive(root);
		const useGit = opts.git ?? (await workspaceRoot(root)).git;
		const seen = new Set(out.map((e) => e.p));
		const push = (e: Entry) => {
			if (!seen.has(e.p)) (seen.add(e.p), out.push(e));
		};
		for (const s of roots) {
			const disk = actualCase(root, s, ci);
			// In a repo, ignored build output inside a scope is not task content, unless the
			// scope itself is ignored (then it was named deliberately and is walked directly).
			let listed: string[] | null = null;
			if (useGit) {
				try {
					listed = gitPaths(await git(root, ["ls-files", "-t", "-co", "--exclude-standard", "-z", "--full-name", "--", `:(literal)${disk}`]), disk);
					if (existsSync(join(root, disk)) && !listed.includes(disk)) {
						const ignored = await git(root, ["check-ignore", "-q", "--", disk]).then(
							() => true,
							() => false,
						);
						if (ignored) listed = null;
					}
				} catch {
					listed = null;
				}
			}
			if (listed === null) {
				const tmp: Entry[] = [];
				await walk(root, disk, tmp, started, true);
				tmp.forEach(push);
				continue;
			}
			for (const rel of [...new Set(listed)].sort()) {
				if (excluded(rel)) continue;
				const e = await entryFor(root, rel, started);
				if (e && e !== "dir") push(e);
				else if (e === "dir") {
					const tmp: Entry[] = [];
					await walk(root, rel, tmp, started, true);
					tmp.forEach(push);
				}
			}
		}
	}
	return makeManifest(out);
}

/** On case-insensitive filesystems scope keys are folded; recover on-disk spelling when it exists. */
function actualCase(root: string, key: string, ci: boolean): string {
	if (!ci || !key) return key;
	let cur = "";
	for (const part of key.split("/")) {
		let match = part;
		try {
			const names = readdirSync(join(root, cur));
			match = names.find((n) => n.toLowerCase() === part) ?? part;
		} catch {
			/* missing: keep */
		}
		cur = cur ? `${cur}/${match}` : match;
	}
	return cur;
}

export function diff(before: Manifest, after: Manifest): Diff {
	const a = new Map(before.entries.map((e) => [e.p, e]));
	const b = new Map(after.entries.map((e) => [e.p, e]));
	const added: string[] = [];
	const modified: string[] = [];
	const deleted: string[] = [];
	const typeChanged: string[] = [];
	for (const [p, e] of b) {
		const o = a.get(p);
		if (!o) added.push(p);
		else if (o.t !== e.t) typeChanged.push(p);
		else if (o.h !== e.h || o.x !== e.x) modified.push(p);
	}
	for (const p of a.keys()) if (!b.has(p)) deleted.push(p);
	// Rename detection: a deleted path whose exact content reappears at an added path.
	const renamed: [string, string][] = [];
	const addedByHash = new Map<string, string[]>();
	for (const p of added) {
		const h = b.get(p)!.h;
		addedByHash.set(h, [...(addedByHash.get(h) ?? []), p]);
	}
	for (const p of [...deleted]) {
		const cands = addedByHash.get(a.get(p)!.h);
		const to = cands?.shift();
		if (to) {
			renamed.push([p, to]);
			deleted.splice(deleted.indexOf(p), 1);
			added.splice(added.indexOf(to), 1);
		}
	}
	return { added, modified, deleted, renamed, typeChanged };
}

export function changedPaths(d: Diff): string[] {
	return [...d.added, ...d.modified, ...d.deleted, ...d.typeChanged, ...d.renamed.flat()].sort();
}

export function formatDiff(d: Diff): string {
	const parts: string[] = [];
	if (d.added.length) parts.push(`+${d.added.join(",")}`);
	if (d.modified.length) parts.push(`~${d.modified.join(",")}`);
	if (d.deleted.length) parts.push(`-${d.deleted.join(",")}`);
	if (d.renamed.length) parts.push(`>${d.renamed.map(([a, b]) => `${a}->${b}`).join(",")}`);
	if (d.typeChanged.length) parts.push(`!${d.typeChanged.join(",")}`);
	return parts.join(" ") || "no changes";
}

/** Restrict a manifest to entries under scopes. */
export function restrict(m: Manifest, scopes: string[], ci = false): Manifest {
	return makeManifest(m.entries.filter((e) => inScope(e.p, scopes, ci)));
}
