### Capture proportionate to risk

- Routine isolated work: use a known local task/attempt + candidate revision or controlled scope generation, relevant input/condition identities, actual command/observation and result. Use this lightweight identity only when the tested contents and intervening changes are known; a task ID or timestamp alone is not a snapshot. Record explicit absence of relevant inputs/environment factors rather than inventing them. No forced commit/hash for every check.
- Substantial, shared, independently verified, or likely-to-change work: use stable revision(s), immutable snapshot or scoped content manifest/digest where practical. Include relevant implementation helpers, transitive dependencies, build outputs actually exercised, tests/oracles, lockfiles, configuration, fixtures, runtime/platform, flags, seeds or external state as required. A Git HEAD alone omits dirty/untracked/generated content; use the actual tested worktree state or a confirmed isolated clean revision. Do not assume compiled artifacts match source without checking their provenance.
- High-risk or concurrent integration: isolate/pin the tested candidate and relevant environment, or coordinate safe write exclusion for the relevant test interval. Capture identity before execution and confirm stability through completion; a pre/post matching hash alone cannot rule out concurrent change-and-revert. If stability, scope or runtime cannot be established, preserve the observed result but label applicability UNKNOWN and block the affected gate pending sufficient evidence. Never store credentials or raw sensitive configuration; use non-secret identifiers or authorized sanitized fingerprints. Do not hash secrets as a shortcut.

Compact example (illustrative only; identifiers are not real results):

```yaml
schema_version: 1
id: E017
task: T03
attempt: a1
criterion: {id: T03/authenticated-requests, version: '1'}
subject: {'repo:backend': 'rev:S17', 'repo:frontend': 'rev:F4'}
inputs: {auth.contract: '2'}
environment: {'env:node': '22.14.0', 'env:fixture': 'fixture-3'}
method: {'test:integration': 'digest:suite-8', 'config:runner': 'rev:R2'}
command: npm run test:integration
result: PASS
verifier: luna-3
observation: logs/integration-a1.txt#auth
stability: confirmed
coverage: conservative
```

The optional `../assets/evidence.schema.json` defines normalized records for eventual machine ingestion; compact prose/inline equivalent suffices in V1.0.6. Subject/method/environment keys identify stable resource scopes, values identify actual observed snapshots/conditions (e.g. revisions, digests, controlled monotonic generations). Use `unknown` explicitly when identity is missing; never match unknown to unknown for acceptance. Inputs bind logical artifact IDs to exact versions. Empty maps mean no relevant bindings in that category, not unchecked data. `scoped` coverage requires a defensible dependency scope, `conservative` widens uncertain dependency scope (e.g. whole relevant worktree); if coverage cannot be made sufficient, mark `unknown`. Use optional `valid_until` for a justified time-dependent validity limit; otherwise track relevant external state and recheck when necessary. Verify actor identity, test/oracle design provenance and independence from assignment/contribution history, not self-asserted flags. `verifier` identifies the actual observer/evaluator, not a proposed reviewer or test author merely by virtue of authorship. Schema validity alone is not evidence quality, identity or approval.

