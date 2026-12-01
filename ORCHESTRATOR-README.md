# Orchestrator

Use the same Luna-first orchestration, escalation, and test-first policies in **Codex** or **Claude Code**. No new runtime, scheduler, MCP server, experimental agent teams, or third-party API client. No budget constraints or new permission settings. The hosts run separately, not as a cross-provider model pool.

Internal release metadata is stored in `VERSION` inside the skill; the public name and invocation stay `orchestrator`. Terra applies the marginal decomposition rule in `references/scheduling.md` before deciding splits or merges of distinct deliverables; split only when expected completion cost plus weighted elapsed time improves materially, while preserving required verification. Invariants always apply; conditional policy sections must load before observable trigger events, including new risks discovered by workers. Supporting examples/techniques remain optional. See the entrypoint for exact triggers. Cost/time optimization is constrained by required acceptance, user constraints, permissions and native limits; Terra admits discretionary work only for an authorized objective or concrete user benefit justifying marginal cost/time/risk, never just to fill spare slots. Hard, soft and integration dependencies can target whole tasks or tracked versioned artifacts. Publish scoped, validated outputs early to unblock consumers without splitting cohesive tasks or declaring the producer DONE. Pin consumed versions, preserve unaffected accepted outputs on producer failure, and revalidate affected uses only. See the dependency sections in `references/protocol.md` and `references/scheduling.md`.

## Install

Extract this archive in a temporary directory. From the extracted files, copy only the desired skill and agent folders into your intended repository; review conflicts and back up any existing Orchestrator definitions before replacement. Merge folders rather than replace whole `.claude`, `.agents`, or `.codex` directories. No active config file or project-wide instruction file is included. On macOS Finder, Command-Shift-. shows hidden folders.

| Host | Skill directory | Native agents directory |
|---|---|---|
| Codex | `.agents/skills/orchestrator/` | `.codex/agents/` |
| Claude Code | `.claude/skills/orchestrator/` | `.claude/agents/` |

Both installed skill copies have identical contents. Keep them in sync if editing the shared policy. Each host discovers its own native skill; no need to install both if you use only one. Portable skill.zip contains one complete skill directory and both agent asset sets. For personal installation and detailed smoke checks see `references/codex-setup.md` or `references/claude-setup.md` in the installed skill.

## Start

Codex:

```sh
codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'
```

Prompt: `$orchestrator Implement this feature ...`

Claude Code:

```sh
claude --model sonnet --effort medium
```

Prompt: `/orchestrator Implement this feature ...`

The root session plays Terra. Do not spawn another Terra supervisor or launch Claude with `--agent terra` (that is the bounded technical consultant). For strict cost minimization append `lambda=0`. Otherwise the provisional default is $0.05 per minute when monetary estimates exist. Model availability, account authorization, resolved alias versions and effort support must be checked locally.

## Role defaults

| Role | Codex model / effort | Claude model alias / effort |
|---|---|---|
| Luna Light | gpt-6-luna / none | haiku / low |
| Luna | gpt-6-luna / medium | haiku / medium |
| Luna Scout | gpt-6-luna / high | haiku / high |
| Terra | gpt-6.1-terra / medium | sonnet / medium |
| Sol | gpt-6.2-sol / high | opus / high |
| Astra | gpt-6.2-astra / high | fable / high (exceptional, existing authorization only) |

These are starting configurations, not measured equivalences. Claude uses hyphens for `luna-light` and `luna-scout`; Codex uses underscores. Fable access varies; if unavailable, consider an independent authorized Opus consult, with the substitution disclosed. No automatic billing changes or premium fallback. Edit the installed native definitions to customize models. Claude's Light is prompt-restricted to classification; Read remains in its tool allowlist because some versions reject zero-tool agents. Scout has no write/shell tool, and Luna has a scoped execution allowlist. Existing authorization and native permissions remain in force; write ownership within the repository is policy-based.

## Verify

Use the platform-specific setup reference for live smoke tests. Static package verification checks YAML/TOML syntax, role mappings, reference paths, byte-identical shared policies and installed/asset copies, preservation of unchanged model/effort settings and verification/escalation policies, and ZIP integrity. Neither an authenticated Codex nor a Claude Code session was executed in the build environment. This release has no deterministic scheduler, durable queue, cross-provider routing, automatic cost meter, or hard path locking. Actual inference savings and runtime capabilities require local measurements.
