## Install

**Repository-local:** Copy the complete `orchestrator/` skill directory to `.agents/skills/orchestrator/`. Copy the seven TOML files in its `assets/codex/agents/` into `.codex/agents/`. Start Codex in the trusted repository. Preserve any existing skill, agent or config by backing it up and reviewing conflicts first.

**Personal:** Copy the complete `orchestrator/` skill to `~/.agents/skills/orchestrator/`; copy the seven TOML files to `~/.codex/agents/`. Use the repository-local approach if you want project-only defaults. These are the documented default locations; if your installation uses another configuration root, follow its native settings. Avoid duplicate skill names at both scopes.

The dual-host overlay archive includes the Codex repository-local paths; unpack into a temporary directory and copy the `.agents/skills/orchestrator/` and `.codex/agents/` folders after inspecting conflicts. It does not contain a live `.codex/config.toml`. `assets/codex/config.example.toml` is optional; merge its fields only if desired. No permission or provider settings are changed.

