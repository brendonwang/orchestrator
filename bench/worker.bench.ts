/**
 * Worker-side helpers on the hot path of every dispatch: event-stream folding,
 * output compaction, argument building and role loading.
 */
import { buildArgs, compact, foldEvent, newStream, parseCompletion } from "../extensions/orchestrator/worker.ts";
import { DEFAULT_CONFIG, loadRoles, parseRole, type Role } from "../extensions/orchestrator/roles.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bundledAgentsDir } from "../extensions/orchestrator/roles.ts";
import type { Case, Suite } from "./lib.ts";

function streamLines(turns: number): string[] {
	const lines: string[] = [];
	for (let i = 0; i < turns; i++) {
		lines.push(JSON.stringify({ type: "message_update", delta: "x".repeat(40) }));
		lines.push(
			JSON.stringify({
				type: "message_end",
				message: {
					role: "assistant",
					model: "faux/m",
					usage: { input: 1200, output: 300, cacheRead: 800, cacheWrite: 0, cost: { total: 0.001 } },
					content: [
						{ type: "text", text: `turn ${i}: ${"answer ".repeat(30)}` },
						{ type: "toolCall", name: "bash", arguments: { command: `npm test -- --grep case-${i}` } },
					],
				},
			}),
		);
		lines.push(JSON.stringify({ type: "message_end", message: { role: "toolResult", content: [{ type: "text", text: "ok ".repeat(200) }] } }));
	}
	return lines;
}

export const suite: Suite = {
	group: "worker helpers",
	cases(quick) {
		const turns = quick ? 200 : 2000;
		const lines = streamLines(turns);
		const roleFiles = readdirSync(bundledAgentsDir()).filter((f) => f.endsWith(".md"));
		const roleTexts = roleFiles.map((f) => readFileSync(join(bundledAgentsDir(), f), "utf8"));
		const luna = parseRole(roleTexts[0], "bundled") as Role;
		const big = "result line\n".repeat(20_000);
		const cases: Case<any>[] = [
			{
				name: `parse+fold ${turns}-turn JSON stream`,
				fn: () => {
					const s = newStream();
					for (const l of lines) foldEvent(s, JSON.parse(l), () => {});
					return s;
				},
			},
			{ name: "compact 240KB answer to 1200 chars", fn: () => compact(big, 1200) },
			{ name: "compact short answer (no-op)", fn: () => compact("T1 SUBMITTED: done", 1200) },
			{ name: `parseRole x${roleTexts.length} bundled roles`, fn: () => roleTexts.map((t) => parseRole(t, "bundled")) },
			{ name: "loadRoles (fs, bundled + user dir)", fn: () => loadRoles(process.cwd(), DEFAULT_CONFIG) },
			{
				name: "buildArgs",
				fn: () =>
					buildArgs(
						{ worker: "luna-1", role: luna, task: "[T1] do it", cwd: ".", stateDir: ".", defaultModel: "a/b", timeoutMs: 0 },
						"/p.md",
						"/s",
					),
			},
		];
		return cases;
	},
};
