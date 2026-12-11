## Install

- Repository-local: copy the full `orchestrator/` directory into `.claude/skills/orchestrator/`, and its `assets/claude/agents/*.md` into `.claude/agents/`.
- Personal: copy the skill into `~/.claude/skills/orchestrator/`, and the seven definitions into `~/.claude/agents/`. Avoid same-name personal/project duplicates; personal definitions can take precedence.
- The dual-host overlay has both repository-local layouts. Extract in a temporary directory; review and copy only the host folders needed, merging directories without overwriting unrelated files. Back up conflicting Orchestrator files. Do not install a second copy at another scope. No live `settings.json`, `CLAUDE.md` or provider configuration is supplied.

