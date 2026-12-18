/**
 * Test-only pi extension: registers provider "faux" whose model replays the
 * JSON script in $FAUX_SCRIPT (array of steps: {text} or {tool, args}).
 */
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Step = { text: string } | { tool: string; args: Record<string, unknown> };

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "read" || event.input.path !== "<worker-log>") return;
		const runs = join(ctx.cwd, ".pi/orchestrator", ctx.sessionManager.getSessionId(), "runs");
		event.input.path = join(runs, readdirSync(runs).find((p) => p.endsWith(".jsonl"))!);
	});
	const models = [{ id: "m" }, { id: "gpt-6.2-sol" }];
	const core = createFauxCore({ provider: "faux", models });
	const steps: Step[] = JSON.parse(readFileSync(process.env.FAUX_SCRIPT!, "utf8"));
	core.setResponses(
		steps.map((s) =>
			"tool" in s ? fauxAssistantMessage(fauxToolCall(s.tool, s.args as never), { stopReason: "toolUse" }) : fauxAssistantMessage(fauxText(s.text)),
		),
	);
	pi.registerProvider("faux", {
		baseUrl: "http://127.0.0.1:9",
		apiKey: "faux",
		api: core.api as never,
		streamSimple: core.streamSimple as never,
		models: models.map(({ id }) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 4096 })),
	});
}
