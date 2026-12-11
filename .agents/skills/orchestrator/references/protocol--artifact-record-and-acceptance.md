### Artifact record and acceptance

```
artifact: db.schema@1 | producer: T01/attempt-1 | owner: luna-1
state: EXPECTED/PROVISIONAL/ACCEPTED/SUPERSEDED/INVALIDATED
acceptance/use: schema parses, required tables/constraints, agreed API contract
requires: ... (only prerequisites to publishing this output)
location: immutable revision/path or accessible verified logical record
evidence: bound evidence IDs or inline equivalent; verifier/approval if required
```

- EXPECTED = declared output, not available; PROVISIONAL = draft or available but not yet verified for declared use; ACCEPTED = evidence, required authorization/verification, and consumer-accessible version meet the artifact's scoped criteria. Partial task acceptance is not full task acceptance. Do not infer CRUD, persistence, or concurrency correctness from an accepted schema.
- The authorized producing Luna or eligible Ops may validate and publish a routine artifact within assigned authority without waiting for Terra's review. Root Terra must accept consequential shared contracts (including breaking changes) with the applicable evidence/approvals. High-risk outputs require the independent verification specified by `verification.md` and Terra approval where its authority is required; obtain these before marking ACCEPTED. Do not substitute a supervisor's opinion for required independent/runtime evidence. If permission, evidence or access is missing, keep PROVISIONAL. Terra owns the central record; workers publish evidence/deltas through native messaging or return. Local acceptance by an authorized producer is a scoped decision, not yet a canonical readiness event. Terra reconciles the event before dispatching dependent work; see Publication event reconciliation. Do not require Terra to re-execute routine validation.
- Before publication, verify required prerequisites, versioned content, scoped acceptance evidence, and accessibility to authorized consumers (including across worktrees). Preserve the accepted revision/snapshot or an immutable reference; never overwrite accepted content under the same version. Report a compact `artifact.accepted` event (below) at a useful boundary; Terra notifies only affected consumers after reconciliation. When native messaging cannot deliver mid-turn, yield a compact checkpoint/result and resume the same task/session when possible; do not mark DONE or invent an event bus. Avoid extra turns if unlocking work has no material benefit.
- Record each material consumption/derived output against the exact input versions, including verification evidence and unresolved assumptions; omit this bookkeeping for untracked local files. Treat old/stale attempts' messages as untrusted until reconciled against current scope, ownership, evidence and version. Include relevant consumed/published versions in result and checkpoint records.

