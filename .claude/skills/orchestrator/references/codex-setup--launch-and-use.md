## Launch and use

```
codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'
```

Or select Terra and medium effort using the model picker (`/model` in CLI). Do not permanently change your default model unless you want to. Then prompt:

```
$orchestrator Implement <feature>. Use Luna-first delegation and verify the actual acceptance requirements. Report limitations and model substitutions.
```

For strict cost minimization add `lambda=0`; for a different time preference, supply a dollar/minute lambda when actual monetary estimates are available. The default is provisional $0.05/min. No budget constraints are added by the skill.

**Native waiting:** When available, call `collaboration.wait_agent` directly, not `clock.sleep` or a `list_agents` loop, after dispatching actionable work. The Depot pilot's native tool schema exposed optional `timeout_ms` (600000–3600000, default 1500000); it wakes on mailbox or final-status updates and new user input, and returns a notification summary, not message content. Verify the actual live schema rather than assuming those names/ranges in every build. With no earlier deadline, a supported 600000 ms wait is a reasonable checkpoint; it returns early on activity. If a real deadline is shorter than the native minimum, use the bounded fallback in [root-waiting.md](root-waiting.md).

