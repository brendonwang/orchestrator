## Launch and role map

From the trusted repository, start `claude --model sonnet --effort medium` (or use the model picker and effort command). Do not launch `claude --agent terra`: the installed Terra subagent is a bounded technical consultant, not the root coordinator. Invoke `/orchestrator Implement <feature>.` For strict cost minimization add `lambda=0`.

| Role | Claude agent name | Model alias | Effort | Function |
|---|---|---|---|---|
| Luna Light | luna-light | haiku | low | Classification only |
| Luna Ops | luna-ops | haiku | low | Operational execution, automation, maintenance, QA, recovery |
| Luna | luna | haiku | medium | Bounded execution and tests |
| Luna Scout | luna-scout | haiku | high | Read-only evidence |
| Terra | terra (consult only) | sonnet | medium | Root/technical supervision |
| Sol | sol | opus | high | Hard reasoning |
| Astra | astra | fable | high | Exceptional reasoning only |

Use aliases for provider portability, not an assertion of equivalent GPT capability. They may resolve differently by provider, parent model, client version or account. Haiku 5.5 can use adaptive thinking; low is not zero. The default Haiku-first strategy is provisional; if routine attempts fail, evaluate Sonnet as a worker override before paying for repeated Haiku attempts. Do not silently upgrade every Luna task. Astra's Fable alias is only for exceptional consultations when available under existing authorization; it may require additional usage credits or be restricted. Do not dispatch Fable unless existing usage authorization is confirmed, even in noninteractive runs where usage credits may be billed without a consent prompt. Do not enable paid credits, alter billing settings, bypass allowlists, or retry prohibited requests. If unavailable, use an independent authorized Opus high/max consult only if materially useful; label the substitution, or report the limit. Choose supported effort levels. Check for environment overrides, including `CLAUDE_CODE_EFFORT_LEVEL` and `CLAUDE_CODE_SUBAGENT_MODEL` with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, before interpreting routing evidence. Pin full IDs in installed agent frontmatter for reproducible benchmarks if supported.

