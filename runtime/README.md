# Orchestrator runtime — v1.1 development preview

Local-first Python 3.11+ runtime. POSIX (Linux/macOS), Python standard library, Git for repository mode, and an authenticated Codex CLI for model-backed execution. Mock mode uses deterministic fixtures, not AI. Existing Skill files are separate and unchanged.

## Usage

```sh
python orchestrator.py start "Write a self-contained Python CSV analyzer" --run-dir ./csv-run --workers 2
python orchestrator.py plan "Write a self-contained report" --plan-dir ./plan
python orchestrator.py run example.json --run-dir ./demo --backend mock
python orchestrator.py status ./csv-run
python orchestrator.py report ./csv-run
python orchestrator.py resume ./csv-run
```

`start` defaults to Codex; `run` defaults to mock. `--terra-model`, `--model`, `--reviewer-model`, `--sol-model` and `--second-reviewer-model` accept authorized model IDs. Initial planning, independent requirement extraction and coverage review, event-triggered recovery, and independent objective review are separate from scheduling. Terra can retry, revise, replace failed specifications, abandon, supersede obsolete tasks, or invalidate shared accepted upstream revisions implicated by multiple failures. Consequential changes (including Terra-authored retry guidance) require independent coverage review before the graph is committed in objective-reviewed runs; local automatic retries remain mechanical. The runtime deduplicates upstream repair roots, commits the complete recovery batch atomically, fences stale attempts, and recomputes only the affected dependency closure. Independent tasks continue. A superseded task is excluded from active acceptance only after independent coverage review; no active task may depend on it. Final objective rejection can trigger further targeted recovery within the same global recovery/dispatch/time limits. A fresh objective review is required after each revision; user-facing synthesis occurs after the control loop settles. Independent plan or test-adequacy rejection returns concrete objections to Terra for bounded proposal repair before terminating a recovery round. Source-grounded omitted requirements are appended to the persisted ledger wherever discovered. Invalidated accepted revisions remain available as explicitly unverified repair candidates, with original digest, contract and input bindings.

For a straightforward, explicitly scoped task, `start ... --direct --artifact result.py` bypasses Terra decomposition and plan review; original requirements and final objective review still apply. This is an explicit route, not a learned optimizer.

## Repository execution

```sh
python orchestrator.py start "Implement the requested feature" --repo /path/to/repo --run-dir ./feature-run
```

`--repo` pins committed HEAD into a private clone. Uncommitted source changes are not included. Repository-aware Terra plans use `mode: "patch"` for tasks editing `repo/` in isolated checkouts, and `mode: "file"` for standalone outputs. Patch workers must not commit; the runtime stages their changes and generates a binary Git patch. Dependency patches are applied in topological order. A final clean checkout integrates accepted patches and runs configured integration checks. Conflicts or failed checks prevent successful integration and trigger bounded Terra remediation when actionable. Failed integration checks retain their commands, results, candidate digest, implicated revisions and bounded diagnostic tails; missing authorization or an unavailable test environment cannot be repaired by model decisions. The original repository is not modified. Apply the resulting integrated patch manually only after inspecting the report and reviewing changes. No automatic conflict resolution or shared Git worktrees; the implementation uses separate Git clones.

Manual plan example:

```json
{"tasks":[{"id":"feature","objective":"Edit repo/ to implement the feature","artifact":"feature.patch","mode":"patch","depends_on":[],"max_attempts":2,"resources":["shared-fixture"]}]}
```

## Executable verification

Operator-authored check configuration example (`checks.json`):

```json
{"tasks":{"*": [{"argv":["python3","-m","unittest","discover"],"timeout":120}]},"integration":[{"argv":["python3","-m","unittest","discover"],"timeout":120}]}
```

Use `--checks checks.json --allow-local-tests --strict-checks`. Configure commands for the actual deliverables and independent tests, not merely superficial checks. `*` is the fallback task check list; specific IDs override it. File tasks run checks in the attempt workspace; patch tasks and integration run checks in their repository checkout. `integration` requires repository mode. The strict policy refuses to admit initial plans, recovery revisions, or operator amendments containing active tasks without configured checks (patch tasks may rely on configured integration checks). The same admission policy is rechecked before dispatch. In a Codex objective-reviewed strict run, or a behavioral objective with configured checks, a separate read-only review must approve the configured tests as adequate before dispatch. Requirement extraction and task contracts declare a verification method (`behavioral`, `documentary`, or `uncertain`). Each behavioral or uncertain requirement must have all specifically approved check IDs pass against the current candidate, contract and dependency revisions. Stable IDs use `task-id:ordinal` or `@integration:ordinal`, and approval binds the exact command and timeout. Unrelated passing checks cannot substitute for the requirement's approved evidence. The mapping is persisted and independently reviewed again for consequential graph changes. Older runs without these bindings should be recreated from their plans. Filename and source-content heuristics are only conservative legacy backstops. Repository objectives also require integration checks. A model reviewing source text alone cannot establish executable functionality. For truncated UTF-8 artifacts, the reviewer can request up to eight bounded literal-search or byte-range windows per review, subject to a shared retrieval budget; quotations are linked to the exact revision digest and retrieved window. Terra receives the final-review evidence, failed check diagnostics, and integration facts during remediation; it can request additional bounded revision-linked windows before proposing repairs. All commands are fixed by the operator; models cannot authorize new commands. Test exit codes, bounded failure diagnostics, contract/artifact hashes, input revision bindings, and environment metadata are saved. Checks must not modify the accepted candidate or dependency inputs.

**Security:** `--allow-local-tests` explicitly authorizes executing code with your local user permissions. Use a trusted repository and commands or run in an externally enforced sandbox/container. Separate checkouts and directories are not a security boundary. Never use untrusted generated tests without reviewing them. A second objective-review model can veto the first (`--second-reviewer-model`); model review cannot prove semantic correctness, and weak tests can still miss bugs. Bounded untrusted worker/artifact text is labeled as data in prompts; runtime state changes, commands, and acceptance checks are validated outside the model. This is not a comprehensive prompt-injection defense.

For independent test design before an implementation run, generate an operator-reviewable proposal:

```sh
python orchestrator.py design-checks "Write a correct CSV analyzer" ./plan/plan.json --out-dir ./proposed-tests
```

Inspect `proposed-tests/proposed-checks.json` and the design rationale, edit as needed, and explicitly authorize the selected commands when launching the implementation. The design service never executes its own proposals. Test adequacy review is a bounded model judgment, not a proof of coverage or correctness.

## Durable state and recovery

Each accepted candidate is written under `revisions/<attempt-id>/`, hashed, and committed with exact dependency revision IDs, contract digest and check results. `artifacts/<task-id>/` is a convenience projection; only the active SQLite revision is authoritative. Previously accepted history is retained. `status` and `report` share acceptance-integrity validation for active revisions, projections, inputs, integrated patches and report digests. Stale or uncommitted acceptance is not success; `report` refuses to print a stale report. A current report with an unsuccessful outcome exits nonzero.

```sh
python orchestrator.py invalidate ./feature-run producer --reason "Upstream contract was incorrect"
python orchestrator.py resume ./feature-run --allow-local-tests
python orchestrator.py amend ./feature-run revised-plan.json --objective "New requirements" --reason "Approved scope change" --affected producer
```

`invalidate` and `amend` require an inactive scheduler. `python orchestrator.py pause ./feature-run` requests a cooperative pause: active work settles, new dispatch stops, and the scheduler exits without final acceptance. Inspect status before amending and then resume. Amendments retain existing task IDs, can add tasks, and preserve unchanged work only when the user explicitly scopes affected tasks; changed specifications and their old/new downstream dependency closure are always invalidated. Without explicit scope, a changed objective conservatively invalidates all active original tasks. Retired tasks remain retired unless explicitly reintroduced by a reviewed amendment. Codex amendments re-extract requirements and review the replacement plan. The previous objective and task history remain in the journal. Amendments are made at a stopped checkpoint, not while workers are active.

`resume` fences interrupted attempt IDs and clears stale resource leases, preserves verified completed tasks, and recomputes missing/corrupt active revisions and their consumers. Interrupted attempts consume their original attempt budgets. Use a new run or explicit invalidation when limits are exhausted. A POSIX run-directory lock prevents concurrent schedulers. Hard process crashes can leave orphan subprocesses; old attempt workspaces are not reused. Opt-in `--resume-workers` only resumes the exact Codex session after a compatible file-task verification failure; it is disabled for patch tasks and tasks with executable checks. Reauthorize local executable checks on resume. Runs created by older previews lack the durable CLI configuration and should be recreated from their original plans.

`--max-dispatches` caps all worker dispatches across retries and invalidations (default 128). `--max-seconds` sets an execution/reporting wall-clock deadline; initial planning has separately bounded calls. `--max-recovery-rounds`, `--recovery-review-attempts` (default 2), `--semantic-attempts`, `--planning-attempts`, and `--planning-timeout` bound semantic recovery. `--max-tasks` limits the active graph; retired tasks are excluded. `--max-historical-tasks` separately limits all distinct task IDs ever created (default 256); historical artifacts remain in the run journal. The lifetime dispatch cap still counts every attempt. `resources` on manual tasks declares exclusive logical resource keys for the single runtime. `--invariants invariants.json` accepts a JSON list of operator constraints propagated to workers, planning and recovery; constraints are not inferred from optional context. Budgets are dispatch/time bounds, not a monetary/token spending guarantee.

## Testing

```sh
python -m unittest discover -s tests -v
```

Regression and integration tests use deterministic fixtures, actual local Git repositories, and executable subprocesses. The Codex adapter has executable fixtures, not authenticated live-model validation. This remains a preview: actual semantic-review quality, security isolation, provider compatibility, and benchmark efficiency are unverified. Final-review repair is bounded and cannot resolve missing operator-authorized checks or an unavailable reviewer automatically. No automatic cost optimizer, distributed execution, or early artifact publication within an unfinished task.
