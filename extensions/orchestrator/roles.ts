/**
 * Role definitions: bundled defaults in ../../agents, overridable by
 * ~/.pi/agent/orchestrator/agents/*.md and (opt-in) <project>/.pi/orchestrator/agents/*.md.
 * Model/thinking can also be overridden per role through orchestrator.json config.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Thinking = (typeof THINKING)[number];

export interface Role {
	name: string;
	description: string;
	/** pi tool allowlist; empty array = no tools. */
	tools: string[];
	model?: string;
	thinking?: Thinking;
	/** Load AGENTS.md/CLAUDE.md context files in the worker. */
	context: boolean;
	/** Max characters of the worker's final answer returned to root context. */
	maxChars: number;
	/** No edit/write tools: never takes implement dispatches (no SUBMITTED transition). */
	readOnly: boolean;
	prompt: string;
	source: "bundled" | "user" | "project";
}

export interface RoleOverride {
	model?: string;
	thinking?: Thinking;
	maxChars?: number;
}

export interface Limits {
	/** Max concurrent workers per provider ("openai-codex"), model ("provider/id") or role name. */
	provider?: Record<string, number>;
	model?: Record<string, number>;
	role?: Record<string, number>;
}

export interface Config {
	roles: Record<string, RoleOverride>;
	/** Parallel worker processes (global slot limit). */
	concurrency: number;
	/** Load project-local role prompts (repo-controlled; off by default). */
	projectRoles: boolean;
	/** Per-worker wall-clock limit in seconds (0 = none). */
	timeoutSeconds: number;
	/** Per-check command limit in seconds. */
	checkTimeoutSeconds: number;
	/** Automatic rework attempts per task after a failed attempt/check before waking root. */
	retries: number;
	/** Infra (rate limit, provider, launch) retries per attempt; never consume `retries`. */
	infraRetries: number;
	/** Default implementing and verifying roles. */
	implementer: string;
	verifier: string;
	/**
	 * Executable probes. design: for substantial/high tasks an independent
	 * verifier-role worker writes spec-derived probes while the task is
	 * implemented, and verifier counterexamples become regression probes;
	 * regression: counterexamples only; off: neither.
	 */
	probes: "design" | "regression" | "off";
	/**
	 * risk (default): independent review and probes as each task's risk requires.
	 * strict: unchecked criteria require independent evidence at every risk level.
	 * off: ablation only; tasks are planned as routine and no probes are designed or
	 * adopted, so acceptance rests on runtime checks and implementor self-assessment.
	 */
	verification: "risk" | "strict" | "off";
	/** Consult `advisor` once a criterion has failed on this many consecutive revisions (0 = never). */
	escalateAfter: number;
	/** Role consulted on persistent failures (read-only reasoning role). */
	advisor: string;
	/** Which risks the runtime may accept automatically once every gap is closed. */
	autoAccept: "none" | "routine" | "substantial";
	/** Additional concurrency limits. */
	limits: Limits;
	/** Bound on queued (not yet running) attempts: backpressure. */
	maxQueued: number;
	/** Readers conflict with overlapping writers. */
	strictReads: boolean;
	/** Register the low-level `ledger` debugging tool. */
	debugTools: boolean;
	/**
	 * Optional bounds (0 = unbounded). New attempts stop starting once a bound is reached;
	 * optional tasks never spend the reserve estimated for the remaining required work.
	 * seconds: wall time since the plan was first submitted.
	 */
	budget: { cost: number; tokens: number; seconds: number; mode?: "cash" | "api-equivalent" };
	/** Experimental, bounded Sol consultations only. */
	solEffort: "default" | "medium-first";
	/** Value of time in $ per minute of elapsed wall time (the lambda in E[C + lambda*T]). */
	lambda: number;
	/** quality: stronger adequacy bar and risk aversion; cost: cheapest adequate; balanced: default. */
	mode: "balanced" | "quality" | "cost";
	/** Route policy: auto (economic gate), or forced by the user. */
	route: "auto" | "direct" | "orchestrate";
	/** What the plan gate does when delegation is clearly unprofitable: refuse (enforce) or only report (advise). */
	gate: "enforce" | "advise" | "off";
	/** Model prices in $ per million tokens, keyed "provider/model" (or "provider/*"); overrides pi's catalog. */
	pricing: Record<string, Price>;
	/** Billing per provider: subscription usage is accounted separately (API-equivalent), not as spend. */
	billing: Record<string, "api" | "subscription">;
	/** Allowed/denied worker models ("provider/model", "provider/*", "*"). Deny wins. */
	models: { allow?: string[]; deny?: string[] };
	/** Implementing roles and thinking efforts the runtime may choose between (cheapest adequate). */
	implementers: string[];
	efforts: Thinking[];
	/** Expected cost ($) of a defect that escapes verification; prices reliability differences. */
	defectCost: number;
	/** Where empirical cost/latency profiles and routing decisions are kept ("" = user dir). */
	profiles: string;
	/** Named role -> model mapping applied under explicit `roles` overrides ("" = workers use the root model). */
	preset: "" | keyof typeof PRESETS;
}

/**
 * Underlying-model presets. "codex": OpenAI Codex models via pi's
 * openai-codex provider (ChatGPT subscription), by tier.
 */
export const PRESETS = {
	codex: {
		small: { model: "openai-codex/gpt-6-luna", thinking: "medium" },
		"small-ops": { model: "openai-codex/gpt-6-luna", thinking: "low" },
		"small-scout": { model: "openai-codex/gpt-6-luna", thinking: "high" },
		light: { model: "openai-codex/gpt-6-luna", thinking: "off" },
		medium: { model: "openai-codex/gpt-6.1-terra", thinking: "medium" },
		large: { model: "openai-codex/gpt-6.2-sol", thinking: "high" },
		xlarge: { model: "openai-codex/gpt-6.2-astra", thinking: "high" },
	},
} as const satisfies Record<string, Record<string, RoleOverride>>;

/** Recommended root model per preset (root is pi's own session model; set it with pi --model). */
export const PRESET_ROOT: Record<keyof typeof PRESETS, { model: string; thinking: Thinking }> = {
	codex: { model: "openai-codex/gpt-6.1-terra", thinking: "medium" },
};

export interface Price {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export const DEFAULT_CONFIG: Config = {
	roles: {},
	concurrency: 4,
	projectRoles: false,
	timeoutSeconds: 0,
	checkTimeoutSeconds: 300,
	retries: 2,
	infraRetries: 3,
	implementer: "small",
	verifier: "small-scout",
	probes: "design",
	verification: "risk",
	escalateAfter: 2,
	advisor: "medium",
	autoAccept: "substantial",
	limits: {},
	maxQueued: 64,
	strictReads: false,
	debugTools: false,
	budget: { cost: 0, tokens: 0, seconds: 0 },
	solEffort: "default",
	lambda: 0.05,
	mode: "balanced",
	route: "auto",
	gate: "enforce",
	pricing: {},
	billing: {},
	models: {},
	implementers: [],
	efforts: [],
	defectCost: 0.5,
	profiles: "",
	preset: "",
};

/** Roles without file-editing tools cannot take implement dispatches. */
const MUTATING = new Set(["edit", "write"]);

export const isSol = (model?: string) => model?.split("/").at(-1) === "gpt-6.2-sol";

/** Describe the same resolved allowlists that worker.ts passes to pi. */

export function roleCapabilities(roles: Map<string, Role>): string {
	return "Role [allowed tools]: " + [...roles.values()].map((r) => isSol(r.model) ? `${r.name} [consultation packet, no tools]` : `${r.name} [${r.tools.join(",") || "no tools"}]`).join("; ");
}

export function bundledAgentsDir(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "agents");
}

export function userDir(): string {
	return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/** Minimal `key: value` frontmatter parser; avoids a runtime dependency. */
export function parseRole(text: string, source: Role["source"]): Role | null {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
	if (!m) return null;
	const fm: Record<string, string> = {};
	for (const line of m[1].split(/\r?\n/)) {
		const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
		if (kv) fm[kv[1]] = kv[2].trim();
	}
	if (!fm.name || !fm.description) return null;
	const tools =
		!fm.tools || fm.tools === "none"
			? []
			: fm.tools
					.split(",")
					.map((t) => t.trim())
					.filter(Boolean);
	const thinking = THINKING.includes(fm.thinking as Thinking) ? (fm.thinking as Thinking) : undefined;
	const maxChars = Number.parseInt(fm.maxChars ?? "", 10);
	return {
		name: fm.name,
		description: fm.description,
		tools,
		model: fm.model || undefined,
		thinking,
		context: fm.context === "true",
		maxChars: Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 1200,
		readOnly: !tools.some((t) => MUTATING.has(t)),
		prompt: m[2].trim(),
		source,
	};
}

function loadDir(dir: string, source: Role["source"], into: Map<string, Role>): void {
	if (!existsSync(dir)) return;
	for (const f of readdirSync(dir)) {
		if (!f.endsWith(".md")) continue;
		try {
			const role = parseRole(readFileSync(join(dir, f), "utf8"), source);
			if (role) into.set(role.name, role);
		} catch {
			/* unreadable role file: skip */
		}
	}
}

function readJson(file: string): Partial<Config> {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
	} catch {
		return {};
	}
}

export function loadConfig(cwd: string): Config {
	const user = readJson(join(userDir(), "orchestrator.json"));
	const project = readJson(join(cwd, ".pi", "orchestrator.json"));
	return {
		...DEFAULT_CONFIG,
		...user,
		...project,
		// projectRoles may only be enabled from user scope (a repo cannot opt itself in).
		projectRoles: user.projectRoles ?? DEFAULT_CONFIG.projectRoles,
		roles: { ...user.roles, ...project.roles },
		limits: { ...DEFAULT_CONFIG.limits, ...user.limits, ...project.limits },
		budget: { ...DEFAULT_CONFIG.budget, ...user.budget, ...project.budget },
		pricing: { ...user.pricing, ...project.pricing },
		// Codex via pi's openai-codex provider is subscription-billed unless configured otherwise.
		billing: {
			...((project.preset ?? user.preset) === "codex" ? { "openai-codex": "subscription" as const } : {}),
			...user.billing,
			...project.billing,
		},
		// A repository may narrow, never widen, the user's model permissions.
		models: {
			allow: project.models?.allow && user.models?.allow ? project.models.allow.filter((m) => modelAllowed(m, { allow: user.models!.allow })) : (project.models?.allow ?? user.models?.allow),
			deny: [...(user.models?.deny ?? []), ...(project.models?.deny ?? [])],
		},
	};
}

function matches(pattern: string, model: string): boolean {
	if (pattern === "*") return true;
	if (pattern.endsWith("/*")) return model.startsWith(pattern.slice(0, -1));
	return pattern === model;
}

/** Model permission check ("provider/model"); deny wins, an allow list restricts. */
export function modelAllowed(model: string | undefined, m: Config["models"]): boolean {
	if (!model) return !m.allow?.length;
	if (m.deny?.some((p) => matches(p, model))) return false;
	return !m.allow?.length || m.allow.some((p) => matches(p, model));
}

export function loadRoles(cwd: string, config: Config): Map<string, Role> {
	const roles = new Map<string, Role>();
	loadDir(bundledAgentsDir(), "bundled", roles);
	loadDir(join(userDir(), "orchestrator", "agents"), "user", roles);
	if (config.projectRoles) loadDir(join(cwd, ".pi", "orchestrator", "agents"), "project", roles);
	const preset: Record<string, RoleOverride> = config.preset ? (PRESETS[config.preset] ?? {}) : {};
	for (const [name, o] of Object.entries({ ...preset })) {
		const r = roles.get(name);
		if (r) roles.set(name, { ...r, model: o.model ?? r.model, thinking: o.thinking ?? r.thinking });
	}
	for (const [name, o] of Object.entries(config.roles)) {
		const r = roles.get(name);
		if (!r) continue;
		roles.set(name, {
			...r,
			model: o.model ?? r.model,
			thinking: o.thinking ?? r.thinking,
			maxChars: o.maxChars ?? r.maxChars,
		});
	}
	return roles;
}
