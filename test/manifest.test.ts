import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capture, caseInsensitive, diff, makeManifest, normalizeScope, overlaps, serialize, SnapshotError, STATE_EXCLUDE } from "../extensions/orchestrator/manifest.ts";

async function repo(git = true) {
	const dir = await mkdtemp(join(tmpdir(), "man-"));
	if (git) {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], { cwd: dir });
	}
	return dir;
}

test("serialization is deterministic and unambiguous; digests are full sha256", () => {
	const a = makeManifest([
		{ p: "b", t: "f", x: false, h: "1" },
		{ p: "a", t: "f", x: false, h: "2" },
	]);
	const b = makeManifest([
		{ p: "a", t: "f", x: false, h: "2" },
		{ p: "b", t: "f", x: false, h: "1" },
	]);
	assert.equal(a.digest, b.digest);
	assert.equal(a.digest.length, 64);
	// Field separators cannot be confused by path content.
	assert.notEqual(serialize([{ p: "a\0f", t: "f", x: false, h: "1" }]), serialize([{ p: "a", t: "f", x: false, h: "1" }]));
	assert.throws(() => makeManifest([{ p: "a", t: "f", x: false, h: "1" }, { p: "a", t: "f", x: false, h: "2" }]), SnapshotError);
});

test("scoped capture tracks content, deletes, renames, symlinks, mode and type changes", async () => {
	const dir = await repo();
	await mkdir(join(dir, "src"));
	await writeFile(join(dir, "src", "a.txt"), "one");
	await writeFile(join(dir, "other.txt"), "x");
	const m1 = await capture(dir, ["src"]);
	assert.deepEqual(m1.entries.map((e) => e.p), ["src/a.txt"], "scope excludes other paths");
	await writeFile(join(dir, "other.txt"), "changed");
	assert.equal((await capture(dir, ["src"])).digest, m1.digest, "out-of-scope change does not alter scope identity");
	await rename(join(dir, "src", "a.txt"), join(dir, "src", "b.txt"));
	const m2 = await capture(dir, ["src"]);
	assert.deepEqual(diff(m1, m2).renamed, [["src/a.txt", "src/b.txt"]]);
	await chmod(join(dir, "src", "b.txt"), 0o755);
	const m3 = await capture(dir, ["src"]);
	assert.deepEqual(diff(m2, m3).modified, ["src/b.txt"], "exec bit is content");
	await rm(join(dir, "src", "b.txt"));
	await symlink("../other.txt", join(dir, "src", "b.txt"));
	const m4 = await capture(dir, ["src"]);
	assert.deepEqual(diff(m3, m4).typeChanged, ["src/b.txt"]);
	assert.equal(m4.entries[0].t, "l", "symlink recorded, not followed");
	await rm(join(dir, "src", "b.txt"));
	assert.deepEqual(diff(m4, await capture(dir, ["src"])).deleted, ["src/b.txt"]);
});

test("whole-workspace capture excludes orchestrator state and git-ignored files; scoped ignored paths count", async () => {
	const dir = await repo();
	await writeFile(join(dir, ".gitignore"), "build/\n");
	await mkdir(join(dir, "build"));
	await writeFile(join(dir, "build", "out.js"), "1");
	await mkdir(join(dir, STATE_EXCLUDE, "s"), { recursive: true });
	await writeFile(join(dir, STATE_EXCLUDE, "s", "ledger.json"), "{}");
	const m = await capture(dir);
	assert.deepEqual(m.entries.map((e) => e.p), [".gitignore"]);
	const scoped = await capture(dir, ["build"]);
	assert.deepEqual(scoped.entries.map((e) => e.p), ["build/out.js"], "explicitly declared ignored scope is captured");
	await mkdir(join(dir, "src"));
	await writeFile(join(dir, "src", "a.js"), "a");
	await mkdir(join(dir, "src", "__cache__"));
	await writeFile(join(dir, ".gitignore"), "build/\n__cache__/\n");
	await writeFile(join(dir, "src", "__cache__", "x"), "noise");
	assert.deepEqual((await capture(dir, ["src"])).entries.map((e) => e.p), ["src/a.js"], "ignored build noise inside a scope is not content");
});

test("non-git workspaces are supported", async () => {
	const dir = await repo(false);
	await writeFile(join(dir, "f.txt"), "1");
	await mkdir(join(dir, "node_modules"));
	await writeFile(join(dir, "node_modules", "dep.js"), "x");
	const m = await capture(dir, undefined, { git: false });
	assert.deepEqual(m.entries.map((e) => e.p), ["f.txt"]);
	await writeFile(join(dir, "f.txt"), "2");
	assert.notEqual((await capture(dir, undefined, { git: false })).digest, m.digest);
});

test("unreadable files are a snapshot failure, not a valid snapshot", { skip: process.getuid?.() === 0 }, async () => {
	const dir = await repo(false);
	await writeFile(join(dir, "secret"), "x");
	await chmod(join(dir, "secret"), 0o000);
	await assert.rejects(capture(dir, undefined, { git: false }), SnapshotError);
	await chmod(join(dir, "secret"), 0o600);
});

test("scope normalization: relative, trailing slash, globs, symlink aliases, escapes, case", async () => {
	const dir = await repo(false);
	await mkdir(join(dir, "src", "lib"), { recursive: true });
	await symlink(join(dir, "src"), join(dir, "alias"));
	assert.equal(normalizeScope(dir, "./src/"), "src");
	assert.equal(normalizeScope(dir, "src/**"), "src");
	assert.equal(normalizeScope(dir, "@src/lib"), "src/lib");
	assert.equal(normalizeScope(dir, "alias/lib"), "src/lib", "symlink alias resolves to the real path");
	assert.equal(normalizeScope(dir, "lib", join(dir, "src")), "src/lib", "relative to the caller's cwd");
	assert.equal(normalizeScope(dir, "."), "");
	assert.equal(normalizeScope(dir, "new/file.ts"), "new/file.ts", "nonexistent paths normalize lexically");
	assert.throws(() => normalizeScope(dir, "../etc"), /outside the workspace/);
	assert.throws(() => normalizeScope(dir, "src/*.ts"), /glob/);
	if (caseInsensitive(dir)) assert.equal(normalizeScope(dir, "SRC/Lib"), "src/lib");
	assert.ok(overlaps("src", "src/lib") && overlaps("", "x") && !overlaps("src", "srcx"));
});

test("generated Python bytecode is excluded unless tracked or deliberately scoped", async () => {
	for (const git of [false, true]) {
		const dir = await repo(git);
		const file = "src/__pycache__/x.cpython-312.pyc";
		await mkdir(join(dir, "src/__pycache__"), { recursive: true });
		await writeFile(join(dir, file), "generated");
		await writeFile(join(dir, "src/__pycache__/source.py"), "source");
		for (const scope of [undefined, ["src"]]) {
			assert.deepEqual((await capture(dir, scope, { git })).entries.map((e) => e.p), ["src/__pycache__/source.py"]);
		}
		assert.equal((await capture(dir, [file], { git })).entries.length, 1);
		if (git) {
			execFileSync("git", ["add", "-f", file], { cwd: dir });
			assert.equal((await capture(dir, ["src"])).entries.length, 2);
		}
	}
});
