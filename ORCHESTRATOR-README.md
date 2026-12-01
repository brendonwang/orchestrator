# Orchestrator V1.0 (compact) for Codex

Native Codex skill and six custom agent configurations. No new service, API client, or scheduler process is installed.

1. Unpack this archive into a temporary directory. Review the `.agents/skills/orchestrator/` and `.codex/agents/` folders. Copy them into the root of your intended repository, merging folders while backing up/reviewing conflicting files. Do not overwrite your existing `.codex/config.toml` (none is supplied as a live config). On macOS Finder, Command-Shift-. toggles hidden folders.
2. Launch Codex from that trusted repository with `codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'`, or select Terra in the app/CLI. Model availability depends on your account and client.
3. Invoke `$orchestrator` in a task prompt. The primary session is Terra's logical role; no extra Terra coordinator is spawned. Inspect native agent activity for actual routing and test evidence.

For user-global installation, model availability checks, fallback behavior, and smoke tests, see `.agents/skills/orchestrator/references/codex-setup.md`.

The implementation is V1.0: scheduling and verification are policy-guided, not independently enforced by a custom runtime. Deterministic scheduling and automatic dispatch, hard write-scope locking, telemetry, and a dashboard are deferred. Six role definitions, model defaults, and the optional configuration example are also retained under the skill's `assets/codex/` for portability. Edit the installed native `.codex/agents/` copies to customize runtime model defaults. The role defaults are documented in the setup and protocol references. The compact entrypoint and role prompts avoid eager reference loading; use detailed sections only when needed. This release preserves V1.0 policies and model defaults; native Codex context overhead is not controlled by the skill.
