# Orchestrator

**Small-first, evidence-based multi-agent orchestration for [pi](https://github.com/earendil-works/pi).**

Orchestrator extends a pi session with isolated role workers and a durable task ledger. The current session remains the coordinator: it plans the work, assigns tasks, integrates changes, and accepts results against explicit criteria.

The goal is to complete the requested work correctly while accounting for delegation, context, rework, and elapsed time. A straightforward edit or predictable command usually stays with the root session.

**Development version:** `1.1.0-pi.0` (preview). The repository's v1.0.x releases are the earlier skill-only line; see [release history](#release-history).

## Contents

- [Why Orchestrator](#why-orchestrator)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Roles](#roles)
- [Task ledger](#task-ledger)
- [Configuration](#configuration)
- [Development and benchmarks](#development-and-benchmarks)
- [Compatibility and limits](#compatibility-and-limits)
- [Documentation](#documentation)
- [Release history](#release-history)

## Why Orchestrator?

Orchestrator adds a small set of coordinated capabilities to pi:

| Capability | What it does |
| --- | --- |
| Role-based delegation | Runs bounded assignments in isolated pi worker processes with role-specific prompts and tool access. |
| Automatic execution | One `plan` call dispatches, checks, verifies, reworks and accepts; the root is woken only for decisions. |
| Task tracking | Records tasks, attempts, immutable revisions, evidence provenance, locks and dependencies in a versioned, crash-consistent ledger. |
| Evidence-based acceptance | Runs declared checks itself and binds every result to an exact revision; a task is accepted only with valid passing evidence for every criterion and no unresolved failure. |
| Independent verification | Supports read-only verification roles and requires non-implementor evidence for high-risk tasks. |
| Selective context | Keeps full worker transcripts in local run records and returns a compact result to the root. |

These mechanisms support the workflow; they do not guarantee correctness, faster completion, or lower cost. Results depend on the task, models, tools, and checks actually run.

## Quick start

### Requirements

- [pi](https://github.com/earendil-works/pi), installed and authenticated.
- Node.js 22.6 or newer for the package runtime.
- A project directory and the permissions required for the work.

### Install

Install the package for your user:

```sh
pi install git:github.com/brendonwang/orchestrator
```

To install from a local checkout, use `pi install /path/to/orchestrator`. Add `-l` to keep that installation local to the current project.

Start pi in the project where you want to use Orchestrator, then enter:

```text
/orchestrate <your goal>
```

For example:

```text
/orchestrate Find and fix the cause of the failing login test. Preserve existing behavior and report the checks you actually ran.
```

The extension also provides `/ledger` to inspect the current session's task ledger and `/roles` to see the roles and their resolved models, thinking settings, and tools.

### Check the installation

Run `/roles` and confirm the bundled roles appear. Then try `/orchestrate` with a small, read-only discovery request before using the package on important work. Check the worker activity and repository state directly; a worker's claim that a command ran is not itself verification evidence.

## How it works

An empty session initially exposes `plan`, `delegate` and `route`. Plan submission or a write assignment makes the project controls available. Consultations expose `status` and, when results remain outstanding, `consultations`. Existing projects keep their controls on resume.

| Tool | Responsibility |
| --- | --- |
| `plan` | Submit or amend a structured plan in one transaction (all validation errors are returned together), then execute it and wait. `run: "no"` validates a copy without saving changes, calling a routing model, or dispatching work. Submit the plan again to execute it. |
| `execute` | Start or continue automatic execution, optionally for some tasks and their prerequisites. `wait`: `all` (default), `any`, `none` (notified later). |
| `status` | Compact project state, or inspect one record: task, attempt (`d3`), revision (`T1@r2`), evidence (`T1.e4`), execution (`x2`); compare two revisions. |
| `resolve` | Root decisions on exceptions: `retry` (with guidance, a fresh worker, or a read-only advisor such as `role: "medium"`), `reopen`, `recheck`, `evidence`, `dismiss`, `publish`, `rollback`, `block`/`unblock`, `priority`, `accept`. |
| `finalize` | Accept every task whose gaps are closed, run the plan's final integration checks on the whole workspace, and close the project. |
| `cancel` | Atomically cancel tasks and their queued or running attempts. |
| `delegate` | Ad-hoc questions to role workers (discovery, design consult, hard reasoning; no ledger effect), or, with `write` and an optional `check`, one bounded assignment to one worker. |
| `consultations` | Collect pending consultation IDs with `action: "all"` or `"first"`, or use `"cancel"` after validation. |
| `route` | Routing advice when the route is not obvious: `direct`, `single`, `consult` or `orchestrate`, from the cost model below. |

After `plan`, the runtime performs every deterministic step without another root inference turn:

1. A task whose hard dependencies are satisfied becomes READY and is queued with an assignment generated from its record (goal, brief, write scope, pinned inputs, criteria).
2. Queued attempts start by priority (required work, user priority, critical path, then age) when a global, provider, model or role slot is free and every write lock can be acquired atomically. Queue wait and run time are recorded separately.
3. On completion the runtime records the worker's structured `COMPLETION` line, the commands it actually ran, the files it changed (and any change outside its scope), and creates an immutable revision of the task's outputs.
4. It runs each criterion's `check` command itself; the result is machine-observed evidence bound to that revision. Model-judged criteria are assessed by the implementor (routine) or by a non-author verifier (substantial and high risk). A verifier does one complete review per round and reports every defect, grouped by root cause, which goes back to the implementor as one consolidated rework brief. The same verifier session re-checks later revisions, briefed with its earlier findings and the files changed since. Behavior criteria are judged by demonstrated behavior. Missing tests are advisory `coverage:` notes, and criteria with `kind: "coverage"` are self-assessed below high risk.
5. Failures are reworked automatically (default 2 times, reusing the worker's context and including the failure output). Rate limits and provider errors back off and retry without using that budget.
6. A task with no remaining gaps is accepted automatically (routine and substantial by default). Accepting it immediately unlocks its dependents, so a consumer can start while unrelated work is still running.
7. The root is woken only for decisions: exhausted retries, escalations, high-risk acceptance, contradictions, drift, budget holds, or the end of the run.

### Root context and failure inspection

`plan`, `execute`, `resolve`, `status` and `finalize` accept `detail`. The default, `minimal`, reports changed tasks and decisions after execution. `status` shows a current snapshot. `diagnostic` adds evidence, and `full` exposes debugging records. Use `status` with `events: true` to request recent scheduler events. The CLI status display still shows progress.

For a blocked review, inspect the attempt named in the result.

```json
{"id":"d20","detail":"diagnostic"}
```

The report includes available locations, failing criteria, reproduction commands and worker observations. Reproduction commands are proposals until executed. A completed review uses `status: "success"` even when a criterion fails. The runtime can recover explicit FAIL verdicts from a legacy `failed` report while discarding its positive claims. Inconsistent reports require another review.

Prefer `resolve` with `action: "retry"` and targeted guidance. While a worker candidate awaits acceptance, root edits in its declared scope require `action: "takeover"`, the task id and a reason in `note`. After editing, call `recheck` to bind fresh evidence to the changed revision. This guard covers Pi's edit and write tools. Shell commands still require care.

Before dispatch, bare Python checks use `python3` when `python` is absent. The plan reports substitutions. Missing launchers interrupt checks without consuming a repair attempt. Fix the environment and unblock the task. Worker and check processes default to `PYTHONDONTWRITEBYTECODE=1`. Snapshots and worktree merges skip generated `__pycache__/*.pyc` files unless tracked or explicitly scoped.

### Economic routing

Orchestrator delegates only when delegation is expected to pay. It estimates `J = C_planning + C_execution + C_verification + C_recovery + lambda*T` for each strategy:

- Doing the work directly costs the root's serial turns, plus the context those turns leave behind for every later turn.
- Delegating costs worker startup and turns along the parallel critical path, the runtime's checks, verifiers where risk requires them, expected rework and root take-over, root wake-ups, and finalize.
- Defects that could escape model-judged acceptance are priced in through `defectCost`.

Estimates carry uncertainty and come from empirical profiles. These hold, per worker model and effort, seconds and cost per turn, startup time, first-attempt and rework success rates, and an actual-to-estimated calibration factor. Profiles of the root's own turns are kept as well. Priors are used until data exists.

- **Plan gate.** The first `plan` of a project is checked before anything is written. If doing the work directly is cheaper, the plan is refused with the estimate, unless the root overrides with `route: { strategy: "orchestrate", reason }`. The planning turn already spent is not counted (it is a sunk cost).
  - A difference under 10% of the direct cost counts as negligible.
  - When the estimate is uncertain, the `light` classifier is consulted, but only if the expected value of its answer exceeds the cost of asking it.
  - Diagnostic plan output also suggests merging small dependent tasks or splitting large tasks when slots are free.
- **Worker choice.** Among `implementers` × `efforts`, the runtime picks the cheapest configuration whose success probability meets the adequacy bar for the task's risk. Thinking effort is chosen separately from the model.
- **Retries.** After a failure, the runtime compares the forward-looking expected cost of retrying, of a stronger configuration, and of the root taking over. Spent cost never counts. When a retry has negative expected value, the task goes to the root with the reason.
- **Budgets.** Cost, token and time budgets are optional. The scheduler reserves estimated cost and tokens for running attempts before starting concurrent work. It also holds optional attempts to protect remaining required work and final checks. These are estimates. One required attempt can start alone while actual usage is below budget, and its actual usage can exceed the limit. Unfinished hard and staged prerequisites of required tasks get the same budget priority, even when listed as optional. Root charges and reported worker usage persist across restarts, including usage returned after cancellation. When a budget is reached, new attempts are held and the root receives the unfinished required work with its estimated remaining cost. `finalize` with `outcome: "FAILED"` then reports incomplete work explicitly.
- **Records.** Every routing decision and the project's estimated-versus-actual outcome are appended to `routes.jsonl` next to the profiles, for later evaluation.

By default, direct work creates no ledger. Set `budget.mode` to `"api-equivalent"` to persist and count all coordinator turns, even before the first plan. For example, `"budget": {"mode":"api-equivalent","cost":0.30}` counts $0.0548 of ordinary usage and $0.2756 of subscription usage as $0.3304. A positive cost limit holds new work when pricing is unknown. Configure `pricing` before the run when catalog rates are missing. Cash spend and subscription usage remain separate in reports. The default cost mode is `"cash"`. Reservations are estimates, and in-flight calls can exceed either limit.

### Consultation routing and results

`delegate` compares direct work, one worker and the requested batch. Use `size` for the work estimate and `coupling: "high"` for overlapping investigations. A shared input path or identical question also signals overlap. The coordinator sees the selected route, estimated cost and time, and the deferred dispatch numbers. Give `distinct` a short explanation of independent scopes to preserve parallelism, or set `independentReview: true` for user-requested reviews. Each dispatch can declare `requiredTools` such as `["bash"]`. The runtime checks the role and model before allocating a worker.

The default wait is `"all"`. For consultations only, `wait: "first"` returns one result and stable outstanding attempt IDs. For example, `consultations({"ids":["d2","d3"],"action":"all"})` collects both remaining results. Collection is once per result within the active session. Use `"cancel"` only after validating the answer you kept. This tool cannot cancel planned verification. Cancelled workers still contribute reported usage.

#### Bounded Sol consultations

Terra can explicitly ask Sol one unresolved question using `delegate`. Reuse existing evidence first. If evidence is missing, dispatch `{"role":"small-scout","task":"Locate the estimator and reproduce the failing case","prepareEvidence":true}` in a separate call. The scout returns source ranges and observations. The runtime extracts the exact text and a SHA-256 digest for each source. Terra can then submit a packet like this one.

```json
{
  "dispatches": [{
    "role": "large",
    "consultation": {
      "question": "Which terms must be excluded for an unbiased MMD estimator?",
      "observed": 0.0389099,
      "expected_range": [0.005, 0.025],
      "attempted": ["Reproduced with a fixed seed"],
      "evidence": [{"source": "estimator.py", "lines": [42, 58]}],
      "deliverable": {"formula": true, "implementation_guidance": true, "counterexample": true}
    }
  }]
}
```

Use a workspace file relative to the dispatch directory or `execution:<id>` for a recorded check's output tail. Supply inclusive one-based line ranges or an exact excerpt. Preserve the digest returned by the scout to catch changes before dispatch. A stale source requires fresh evidence.

A Sol consultation uses no tools or project context files. It returns JSON with `status: "decision"`, `decision`, `rationale`, `implementation_guidance`, `assumptions` and `validation`, or `status: "needs_evidence"` and a list of `requests`. In the latter case, gather only the requested originals, then explicitly resubmit the same question and deliverables with new evidence and the prior `worker` ID. Omit the ID for independent questions. Give the decision to Luna via an assignment or `resolve` retry with a `note`. A Sol role cannot serve as the automatic advisor or a free-form retry.

The optional `candidateCheck` runs once on the decision JSON as stdin. Use an authorized command that treats it as data. The legacy `"solEffort":"medium-first"` setting selects medium effort for checked Sol packets. A failed check returns control to Terra. Existing project budgets apply across all calls.

Implementation repairs reuse a compatible task worker and send changed requirements, inputs, guidance and failures. Isolated attempts recreate a clean worktree at the same worker path. A missing Pi session gets a full assignment. Use `fresh:true` to reset unhelpful context. Trial records include session reuse, consultation origin, packet bytes, evidence count, cache hit rate and usage without source excerpts.

Set `ORCHESTRATOR_USAGE_FILE` to a writable file outside the workspace for a trial. The runtime atomically replaces the JSON snapshot as work progresses and finalizes it on shutdown. It records token counts, model, effort, tool error counts, timestamps, estimates, elapsed and summed worker milliseconds, and both billing measures. Waiting time uses the union of synchronous orchestration waits. A partial snapshot or unpriced turn leaves accounting incomplete. Raw prompts, tool inputs, command output and credentials stay out of this export.

The usage export includes `rootContext` with peak and cumulative input tokens, tool-result text lengths, root edit/write counts and worker transcript read counts. Token totals include cache reads and writes. Text lengths count final Pi tool results in JavaScript string units. They exclude prompts, tool arguments and repeated context processing.

State stays under `.pi/orchestrator/<pi-session-id>/` in `ledger.json`, `journal.jsonl`, worker transcripts (`runs/`), check output (`checks/`) and worker sessions. Use full attempt inspection for log paths. Ordinary Pi reads of this session's worker JSONL return a compact diagnostic. For debugging, read at most 20 lines at a time with a 4,000-character content limit. In a monorepo, session state is relative to the directory where Pi started. Snapshots and Git worktree seeds exclude `.pi/orchestrator/` at any depth.

## Roles

The root session is the coordinator. Bundled worker roles are:

| Role | Use |
| --- | --- |
| `small` | General implementation, testing, integration, and bounded execution. The default implementer. |
| `small-scout` | Read-only discovery and independent checks. The default verifier. |
| `small-ops` | Bounded operational work and observation-heavy tool workflows. |
| `light` | Classifies ambiguous routes; has no tools and does not investigate or solve tasks. |
| `medium` | Bounded engineering, architecture, or contract consultation. |
| `large` | Difficult technical reasoning and recovery consultation. |
| `xlarge` | Exceptional reasoning or independent challenge, only when its model access is already authorized. |

Workers run without an extension and receive the tools listed in their role definition. Role prompts can be customized at user scope; project-provided role prompts are disabled by default.

## Task ledger

The ledger enforces these invariants mechanically:

- **Derived state.** A task's state (`WAITING`, `READY`, `QUEUED`, `RUNNING`, `CHECKING`, `SUBMITTED`, `VERIFYING`, `BLOCKED`, `FAILED`, `DONE`, `CANCELLED`) is computed from its dependencies, attempts and revisions, never set by hand.
- **Attempts.** Every execution is a recorded attempt with its own status (`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `EXPIRED`, `SUPERSEDED`) and owning runtime. Late, repeated, foreign or stale completions have no effect. Attempts, not tasks, own locks, and a lock is released only by its own attempt.
- **Revisions.** A candidate is an immutable revision whose identity hashes its output manifest (full sha256 of the task's write scope), its read inputs, its pinned dependency revisions, the contract version and the acceptance-spec version. Inputs are captured before implementation and checked at submission, acceptance and finalization. Files in both a read scope and an explicit write scope count as outputs. Changes to goals, briefs, risk, verifier, scopes, hard or staged dependencies, contract or criteria invalidate acceptance. Unreadable outputs block completion. If inputs drift during checks or after submission, the runtime allows two automatic restarts. Further drift blocks the task until root stabilizes the inputs and resumes it.
- **Evidence.** Each result names a stable criterion id and version and the exact revision, and has provenance: a recorded command execution (observed), a registered dispatch by the claimed worker (assessment), or the root. An applicable FAIL blocks acceptance until it is superseded or explicitly dismissed with a reason; an independent PASS does not hide it. High-risk tasks require one successful independent review with an active PASS for every criterion, including criteria with commands. A blocked, incomplete or failed review cannot authorize acceptance. A verifier must return a single verdict per criterion. Duplicate verdicts and unresolved `defect:` notes without a matching failure trigger a fresh review. A recheck withdraws the previous check passes before running commands. Each stable result is recorded immediately, and an incomplete suite blocks acceptance. Reopen an accepted task before dismissing its supporting evidence.
- **Dependencies.** Hard dependencies gate start. `T` requires acceptance. `T:path` requires a file or a nonempty directory captured in the accepted or early-published revision. A replacement, withdrawal or failing recheck invalidates the old publication. A successful recheck of the same revision preserves its consumers. Isolated workers receive pinned hard artifacts, including explicitly scoped ignored files. Soft dependencies only affect ordering. Staged dependencies (`after`) let a task be built against a specified interface before its producers are accepted. Its checks, verification and acceptance wait for them, and the unchanged candidate is then re-pinned to the accepted revisions. Reopening or changing a producer invalidates pinned consumers transitively (accepted ones reopen, running ones restart). A new revision with identical outputs is treated as compatible. Cycles introduced by a plan or amendment are rejected. At `finalize`, an accepted task whose files no longer match its accepted revision (for example after a root edit) loses that acceptance. The current files become a new candidate attributed to whoever changed them, and they are checked and verified again before the project can complete.
- **Project.** `COMPLETED` requires every required task `DONE`, current supporting evidence and passing final checks. Reopening a task or running final verification again withdraws the prior completion. A failed rerun leaves the project open. Wait for queued and running attempts, including optional work, to settle or cancel them before finalizing. Cancelling a required task leaves its requirement open. To replace it, submit the replacement and `"retire": [{"task":"A","reason":"Replaced by B"}]` in the same plan. You can include `"remove":["A"]` to cancel it in that transaction. Update any dependencies pointing to A. `FAILED` and `CANCELLED` need a reason. Submit a new plan to reopen either outcome.
- **Persistence.** The schema is versioned and v1 ledgers migrate automatically. State is validated on load, and corrupt state is quarantined. Journal entries are written before the atomic state rename and reconciled on load. A lockfile serializes transactions. A second runtime cannot take over the same session ledger while its local owner process is alive. Shutdown relinquishes ownership after draining workers. A new owner can recover interrupted work after the previous process exits.

Write scopes are enforced for the root (its `edit`/`write` calls inside a running worker's scope are blocked) and detected for workers (out-of-scope changes are flagged). For real isolation, set `isolate: true` on a task: it then runs in a private git worktree, and its changes merge back only if they stay in scope and apply cleanly. Conflicts are reworked against the current state. If the integrated outputs differ from the isolated worker’s snapshot, the runtime discards its self-assessment and evaluates the integrated files. Explicitly scoped Git-ignored files are seeded and included in the patch through a temporary index and object directory. Blocking a worker cancels its attempts. Once an isolated patch has claimed its integration locks, a block request reports that integration is already in progress.

## Configuration

The root session's current model is the default for workers. To run workers on OpenAI Codex models (pi's `openai-codex` provider), set `"preset": "codex"`. Each role then gets a model and thinking effort for its tier:

| Role | Model | Thinking |
| --- | --- | --- |
| `small` | `gpt-6-luna` | medium |
| `small-ops` | `gpt-6-luna` | low |
| `small-scout` | `gpt-6-luna` | high |
| `light` | `gpt-6-luna` | off |
| `medium` | `gpt-6.1-terra` | medium |
| `large` | `gpt-6.2-sol` | high |
| `xlarge` | `gpt-6.2-astra` | high |

Codex usage is accounted as subscription. Explicit `roles` overrides still win. The root stays pi's own session model; `gpt-6.1-terra` at medium thinking is recommended (`pi --model openai-codex/gpt-6.1-terra`). Set options in JSON (project overrides user):

- User: `~/.pi/agent/orchestrator.json`
- Project: `.pi/orchestrator.json`

```json
{
  "roles": { "small": { "model": "provider/model", "thinking": "medium" } },
  "concurrency": 4,
  "limits": { "provider": { "openai-codex": 3 }, "role": { "large": 1 } },
  "retries": 2,
  "autoAccept": "substantial",
  "verification": "risk",
  "implementer": "small",
  "verifier": "small-scout",
  "probes": "design",
  "escalateAfter": 2,
  "advisor": "medium",
  "timeoutSeconds": 0,
  "checkTimeoutSeconds": 300,
  "maxQueued": 64,
  "budget": { "cost": 0, "tokens": 0, "seconds": 0 },
  "lambda": 0.05,
  "mode": "balanced",
  "route": "auto",
  "gate": "enforce",
  "implementers": ["small"],
  "efforts": [],
  "pricing": { "provider/model": { "input": 1.25, "output": 10, "cacheRead": 0.125 } },
  "billing": { "openai-codex": "subscription" },
  "models": { "allow": ["openai-codex/*"], "deny": [] },
  "defectCost": 0.5
}
```

Verification options:

- `probes`. With `design` (the default), every substantial or high-risk task with model-judged behavior criteria gets a verifier-role worker that writes executable probes from the spec while the task is being implemented. The runtime runs them like checks: a failure goes back to the implementer as command output, with no model review round. A passing probe marked `decides` is runtime-observed evidence, so the criterion needs no separate verifier, except at high risk, which always gets one. With `regression`, only verifier counterexamples become probes; with `off`, nothing does. Under either `design` or `regression`, each verifier FAIL comes with a reproducing command, which is kept only if it actually fails on the reviewed revision. Probes apply only while the task specification, criterion version and declared input digest match.
- `escalateAfter`. When a criterion has failed on this many consecutive revisions, the runtime first checks whether retrying is economical, then consults `advisor` (default `medium`) once and adds its answer to the task's guidance, instead of repeating the same rework (`0` turns this off).
- Verifiers are told which check and probe results the runtime already has, so they don't rerun them. Workers continuing their own session get a compact assignment that carries only what changed.

The economic options:

- `lambda` is the value of time in $ per minute.
- `mode` is `balanced`, `quality` (a higher adequacy bar and more risk aversion) or `cost` (the cheapest adequate option).
- `route` forces `direct` or `orchestrate` for every session; `/route auto|direct|orchestrate` forces it for the current session only, and `/orchestrate <goal>` forces orchestration.
- `gate`:
  - `enforce` refuses unprofitable plans;
  - `advise` only reports;
  - `off` skips the gate.
- `efforts` lists the thinking levels the runtime may choose between. Empty means each role's own level.
- `pricing` is in $ per million tokens and replaces pi's catalog prices.
- `billing: "subscription"` accounts that provider's usage at its API-equivalent price, separately from spend.
- Usage with no known price is shown as unknown (`$…?`), never as zero.
- `models` restricts worker models. A deny rule always wins, and a project can narrow the user's allow list but never widen it.
- `profiles` sets where profiles and the routing log are kept (default `~/.pi/agent/orchestrator/`).

`verification` defaults to `risk`. Set it to `strict` to require independent evidence for every unchecked criterion in new or amended tasks, including routine tasks and coverage. High-risk work still needs an independent verifier and root approval.

`autoAccept` is `none`, `routine` or `substantial`; high-risk tasks are always accepted by the root through `finalize`. A non-zero `budget` (worker and root spend, tokens, or seconds since the first plan) holds new work once it is reached. Configuration changes take effect at the next tool call. Project-local role prompts in `.pi/orchestrator/agents/` are loaded only when `projectRoles` is enabled in user configuration, so a repository cannot enable its own prompts. Set `debugTools: true` to expose a raw `ledger` inspection tool.

Bundled role definitions are in [`agents/`](agents/). User overrides belong in `~/.pi/agent/orchestrator/agents/`. Keep model access and tool permissions within the authorization already available to your pi installation.

## Development and benchmarks

The package scripts are:

```sh
npm install
npm run typecheck
npm test
npm run bench
```

The benchmarks measure runtime overhead such as ledger operations, manifest capture, worker helpers, and end-to-end process startup. They do not measure model quality or prove that orchestration is better than direct execution. See [benchmark commands and suites](bench/README.md) and the [evaluation protocol](skills/orchestrator/references/benchmark.md) for agent-level comparisons.

## Compatibility and limits

- This development package targets pi. The tagged v1.0.x line documents the earlier skill packages.
- A worker runs as a local pi process. It receives no extensions, MCP servers, skills, or prompt templates; tool access comes from its role definition.
- The scheduler runs inside the root pi session. The ledger preserves execution intent, task focus and deferred rework briefs across restarts. Narrowing execution focus lets running attempts finish and pauses queued attempts outside the selection. Run `execute` without a task list to resume the whole plan. A retry counts when it enters the queue. Optional work held for budget reserves yields admission to required work. The next session process adopts queued work and retries interrupted tasks even when the queue was empty.
- Task checks and independent verifiers guard their declared inputs and outputs against overlapping orchestrated writes. The runtime compares snapshots between commands and stops on drift. Keep checks read-only. A command or an external process can still change and restore files within a single command interval.
- Session ownership is local to a single ledger on one host. Separate sessions in the same checkout still need separate worktrees for concurrent edits.
- On POSIX, timeout and cancellation signal the check’s process group. A subprocess that starts a separate session can outlive that group.
- Without `isolate`, write scopes are coordination plus after-the-fact detection, not a filesystem sandbox. Worktree isolation requires git.
- The cost objective is a planning policy, not a billing meter or guaranteed optimizer. Verify consequential behavior at the real integration boundary.

## Documentation

| Document | Purpose |
| --- | --- |
| [Orchestrator skill](skills/orchestrator/SKILL.md) | Root workflow: routing, planning, reacting to attention events. |
| [Scheduling](skills/orchestrator/references/scheduling.md) | Decomposition, readiness, prioritization, and resource decisions. |
| [Coordination protocol](skills/orchestrator/references/protocol.md) | Task lifecycle, dependencies, ownership, evidence, and context. |
| [Verification](skills/orchestrator/references/verification.md) | Risk-based test roles, evidence quality, freshness, and acceptance. |
| [Escalation](skills/orchestrator/references/escalation.md) | Routing, recovery, and stop conditions. |
| [Benchmark protocol](skills/orchestrator/references/benchmark.md) | Reproducible evaluation methodology. |
| [Changelog](CHANGELOG.md) | Recovered v1.0.x release notes. |
| [Import history](IMPORT-HISTORY.md) | Provenance of the recovered historical packages. |

## Release history

The repository contains tags for [v1.0.0](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.0) through [v1.0.3](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.3). Those releases cover the earlier skill-only line; the [changelog](CHANGELOG.md) summarizes their changes.

The current package manifest identifies this pi development preview as `1.1.0-pi.0`. It adds a pi extension with isolated workers and an enforced, session-scoped task ledger. It is not presented as a published v1.1 release.
