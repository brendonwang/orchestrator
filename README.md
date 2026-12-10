# Orchestrator

**Intelligent, cost-aware multi-agent orchestration for Codex and Claude Code.**

Orchestrator turns a single coding-agent session into a coordinated team of specialized agents. A root supervisor decomposes substantial work, delegates implementation and research to economical workers, escalates difficult reasoning only when it is useful, and verifies results against explicit acceptance criteria.

The goal is not to maximize the number of agents. It is to complete the user's task correctly while minimizing the total cost of execution, coordination, rework, and elapsed time.

Orchestrator runs natively inside your existing agent harness. It is an instruction-driven skill with native agent definitions, not a separate API client, server, or runtime.

**Current published release:** [v1.0.3](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.3) · [All releases](https://github.com/brendonwang/orchestrator/releases) · [Changelog](CHANGELOG.md)

## Contents

- [Why Orchestrator?](#why-orchestrator)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [How orchestration works](#how-orchestration-works)
- [Cost and scheduling](#cost-and-scheduling)
- [Dependencies and coordination](#dependencies-and-coordination)
- [Verification and acceptance](#verification-and-acceptance)
- [Context management](#context-management)
- [Escalation and recovery](#escalation-and-recovery)
- [Example workflows](#example-workflows)
- [Configuration](#configuration)
- [Evaluation and benchmarking](#evaluation-and-benchmarking)
- [Compatibility and limitations](#compatibility-and-limitations)
- [Troubleshooting](#troubleshooting)
- [Repository structure and documentation](#repository-structure-and-documentation)
- [Release history and roadmap](#release-history-and-roadmap)

## Why Orchestrator?

A strong single agent is capable of solving many tasks, but substantial projects often mix very different types of work: architecture, implementation, repository exploration, debugging, testing, integration, and repetitive tool operations. Using the same expensive reasoning tier for every step can be inefficient. Conversely, indiscriminately spawning cheaper agents can introduce coordination overhead, duplicate context, inconsistent interfaces, and expensive rework.

Orchestrator addresses this trade-off through:

| Capability | Approach |
| --- | --- |
| Economical routing | Assign work to the least costly adequate reasoning and execution tier; escalate when evidence warrants it. |
| Adaptive task decomposition | Split independent deliverables only when the expected benefit outweighs handoffs and integration costs. |
| Parallel execution | Run independent, ready tasks concurrently when useful and supported by the host. |
| Dependency-aware coordination | Track both whole-task dependencies and specific accepted versions of shared artifacts. |
| Test-first development | Define observable acceptance criteria before implementation and assign independent test roles when risk warrants them. |
| Evidence-based completion | Distinguish worker submission from verified, accepted completion. |
| Selective context | Keep the root focused on decisions and blockers; pass scoped assignments and load relevant policies on demand. |
| Operational delegation | Move noisy, iterative tool workflows to capable lower-cost workers without spawning an agent for every action. |

These are operating policies, not guarantees of savings or correctness. Their effectiveness depends on the host, models, task, and actual execution.

### When to use it

Orchestrator is designed for substantial software development, nontrivial debugging, research, machine learning experiments, and projects with independently testable components. It is especially useful when execution and high-level reasoning can be separated, or when an independent check materially improves confidence.

A straightforward edit, short question, single predictable command, or small self-contained task usually does not justify a multi-agent workflow. Orchestrator explicitly accounts for delegation overhead and allows bounded direct execution.

## Quick start

### 1. Prerequisites

- An authenticated installation of **Codex** or **Claude Code** with native skills and subagent support.
- A trusted project directory and the permissions needed for your task.
- Access to the configured models and reasoning effort settings, or suitable authorized alternatives.

No separate Orchestrator runtime, API key, package manager, MCP server, or database is required. The host supplies the actual model execution and tools.

### 2. Install

Download and extract [orchestrator-v1.0.3.zip](https://github.com/brendonwang/orchestrator/releases/download/v1.0.3/orchestrator-v1.0.3.zip) into a temporary directory, or obtain the corresponding tagged source:

```sh
git clone --branch v1.0.3 https://github.com/brendonwang/orchestrator.git orchestrator-install
```

Copy the appropriate skill and native agent definitions into your **target project**. The source tree and dual-host archive already contain these layouts:

| Host | Skill destination | Native agent definitions |
| --- | --- | --- |
| Codex | `.agents/skills/orchestrator/` | `.codex/agents/*.toml` |
| Claude Code | `.claude/skills/orchestrator/` | `.claude/agents/*.md` |

Merge the relevant directories rather than replacing an entire existing `.agents`, `.codex`, or `.claude` directory. Review naming conflicts and back up any existing Orchestrator definitions first. Install only the host you intend to use.

For a personal installation, the corresponding directories can instead be placed under your home directory (for example, `~/.agents/skills/orchestrator/` and `~/.codex/agents/` for Codex). Avoid duplicate definitions at personal and project scope.

**Installing only the skill is not sufficient to register its custom native agents.** Copy the complete skill and the agent definitions, then restart the host if they are not discovered.

Detailed instructions: [Codex setup](.agents/skills/orchestrator/references/codex-setup.md) · [Claude Code setup](.claude/skills/orchestrator/references/claude-setup.md)

### 3. Start Orchestrator

From the target project's directory, start the selected host.

#### Codex

```sh
codex -m gpt-6.1-terra -c 'model_reasoning_effort="medium"'
```

Then submit:

```text
$orchestrator Implement the requested feature, using independent
verification where required. Preserve existing behavior and report
the actual test results.
```

#### Claude Code

```sh
claude --model sonnet --effort medium
```

Then submit:

```text
/orchestrator Implement the requested feature, using independent
verification where required. Preserve existing behavior and report
the actual test results.
```

The root session acts as Terra. **Do not start a second Terra coordinator** or launch Claude Code with `--agent terra`; that native agent is a bounded technical consultant.

The configured model names are release defaults, not an entitlement or a requirement to purchase access. If a model or effort is unavailable, select an authorized alternative and disclose the substitution.

### 4. Smoke-test the installation

Before using Orchestrator on an important project, verify that the skill and custom native agents are actually discovered.

For example, ask it to use one read-only Luna Scout to locate the project's test command and return its source path without modifying files. Inspect the host's native agent activity and check the repository state. Then try two independent changes with a real integration test in a disposable fixture.

A model's claim that it spawned an agent or passed a test is not equivalent to an observed native invocation or test result. See the host-specific setup references for the complete smoke checks.

## Architecture

Orchestrator separates decision authority from execution. The root session (Terra) owns the overall plan, shared contracts, resource assignments, and final acceptance. Specialized agents work on bounded responsibilities.

```mermaid
flowchart TD
    U["User goal and constraints"] --> T["Terra · root supervisor"]
    T --> LL["Luna Light · route classification"]
    T --> LO["Luna Ops · operational execution"]
    T --> L1["Luna · implementation and tests"]
    T --> L2["Luna · parallel or independent verification"]
    T --> LS["Luna Scout · evidence gathering"]
    T --> S["Sol · difficult reasoning"]
    S -. "Exceptional consultation" .-> A["Astra · hardest reasoning"]
    S -. "Scoped evidence request" .-> LS
    L1 --> E["Submitted artifacts and evidence"]
    L2 --> E
    LO --> E
    E --> V["Terra · evidence review and acceptance"]
    V --> R["Accepted result or targeted rework"]
```

The diagram represents logical responsibilities and permitted routes, not a fixed sequence or a requirement to spawn every role. The host's actual nesting and messaging capabilities determine whether requests go directly or are relayed through Terra.

### Agent roles

| Role | Responsibility |
| --- | --- |
| **Terra** | Root supervisor. Owns planning, task boundaries, shared architecture decisions, dependencies, escalation, integration, and acceptance. |
| **Luna** | General execution worker. Implements scoped tasks, writes tests, diagnoses routine bugs, runs experiments, and integrates changes. Multiple instances can work concurrently. |
| **Luna Light** | Cheap classifier for genuinely ambiguous routing decisions. Does not implement, investigate with tools, or recursively delegate. |
| **Luna Ops** | Tool-capable operational worker for cohesive, low-reasoning workflows such as repetitive commands, setup, browser interactions, and noisy observations when the tools are available. |
| **Luna Scout** | Read-only investigator. Locates relevant files, documents, facts, and evidence without modifying project state. |
| **Sol** | Advanced reasoning advisor. Handles difficult algorithms, architecture trade-offs, methodology, and unresolved technical questions. Returns actionable decisions and validation plans. |
| **Astra** | Exceptional reasoning consultant, normally requested through Sol when lower tiers are insufficient and existing authorization permits it. |

A native Terra consultant definition is also supplied, but it is not another supervisor. Workers do not recursively run the root orchestration workflow.

## How orchestration works

1. **Define the outcome.** Establish requirements, constraints, observable acceptance criteria, and applicable risk.
2. **Choose an execution plan.** Identify distinct deliverables, dependencies, work scopes, and the necessary verification. Scout important unknowns only when useful.
3. **Dispatch ready work.** Give each worker a compact assignment with its objective, inputs, contract, write scope, acceptance criteria, and escalation conditions.
4. **Execute concurrently where beneficial.** Workers implement, investigate, test, and publish usable scoped outputs. Terra advances other work rather than waiting on unrelated tasks.
5. **Resolve blockers.** Attempt bounded recovery or obtain precisely scoped higher-tier reasoning. Keep unaffected work moving.
6. **Submit and verify.** Bind test results and observations to the actual candidate and required acceptance criteria. Run independent checks where needed.
7. **Accept and integrate.** Terra accepts only work with sufficient current evidence, reconciles integration and remaining requirements, closes unused workers, and reports the result and limitations.

The root maintains responsibility for the whole project even when execution is distributed.

## Cost and scheduling

Orchestrator's policy objective is to minimize the expected value of:

$$
J = \mathbb{E}[C + \lambda T]
$$

where:

- \(C\) is total execution cost, including inference, compute, storage, external tools, handoffs, context overhead, and rework;
- \(T\) is elapsed project time in minutes;
- \(\lambda\) is the user's value of reducing elapsed time, expressed in cost units per minute.

The optimization is **subject to required acceptance criteria, user constraints, permissions, and native capability limits**. Required tests or quality cannot be traded away for a cheaper result.

The provisional default is `lambda=0.05` (USD per minute when meaningful monetary estimates exist). Specify `lambda=0` for a cost-first policy, or another value to express a stronger or weaker time preference. If reliable prices are unavailable, the comparison remains qualitative rather than inventing a cost measurement.

### Task decomposition

Parallelism is a means, not an objective. Terra compares the expected marginal cost and latency of a split against a cohesive implementation, including the cost of planning, duplication, communication, conflicts, integration, verification, and recovery.

Bundle small or tightly coupled changes. Split work when independent execution, earlier artifact availability, or lower-cost specialization offers a material improvement. Do not create extra tasks merely to fill available worker slots.

### Ready work and resource allocation

Priority is guided by the critical path, tasks that unlock dependent work, required implementation and verification, and justified optional work. Reuse a relevant worker's context when it helps; use fresh workers when independence or a new perspective matters.

For repeated or observation-heavy operations, account for the effect of large tool results on future root turns. Prefer one bounded Luna Ops assignment over repeated Terra interactions or per-action spawning. A single compact, predictable command can remain a direct action.

The v1.0.x scheduler is **model-guided**. There is no deterministic scheduling engine, automatic cost optimizer, or enforced task queue in this release.

See [Scheduling policy](.agents/skills/orchestrator/references/scheduling.md).

## Dependencies and coordination

A large task may produce something useful before the entire task is finished. Orchestrator supports task-level dependencies and tracked, versioned artifact dependencies so consumers can use accepted intermediate outputs without artificially splitting every producer.

| Dependency | Meaning |
| --- | --- |
| Hard | The required task must be DONE, or the required artifact version must be accepted, accessible, and reconciled before the consumer starts or resumes. |
| Soft | Work may proceed under explicitly declared assumptions or mocks; those assumptions must later be reconciled. |
| Integration | Local execution may proceed, but final acceptance waits for the required integration evidence. |

For example, a backend worker can publish an accepted API contract while continuing to implement the service. A frontend worker may then build against that exact contract version. Both still require the appropriate integration checks before the combined feature is accepted.

Terra owns the canonical project state and consequential shared contracts. Publication and dispatch are separate: even an authorized routine artifact publication must be reconciled for ownership, attempt, version, evidence, and consumer access before releasing a hard dependency.

Consumers pin the artifact versions they use. When an artifact changes, only affected dependencies and evidence are invalidated; unrelated accepted outputs are preserved. A producer's later failure does not automatically invalidate every previously accepted artifact.

Write scopes have one owner at a time. Independent tasks use disjoint resources or appropriate authorized worktrees; overlapping changes need explicit integration ownership. These policies do not create filesystem locks or independent sandbox ACLs.

See [Coordination protocol](.agents/skills/orchestrator/references/protocol.md).

## Verification and acceptance

Orchestrator treats implementation, test design, actual verification, and acceptance as distinct responsibilities.

### Risk-based test ownership

| Work risk | Test design | Actual verification | Acceptance |
| --- | --- | --- | --- |
| Trivial / routine | Implementing Luna | Implementing Luna | Root Terra |
| Substantial | Independent Luna | Integrator or designated Luna | Root Terra |
| High-risk | Independent designer | Independent verifier relative to implementation | Root Terra |

An eligible independent test designer can also perform verification; the policy does not require a third worker merely for separation's sake.

Define acceptance before implementation, reproduce bugs first when feasible, and use meaningful checks rather than tests that simply mirror the implementation. Preserve protected tests, verify real runtime boundaries when required, and do not treat successful mocks or static inspection as evidence of an untested live integration.

### Task lifecycle

```mermaid
stateDiagram-v2
    [*] --> WAITING
    WAITING --> READY: Required dependencies satisfied
    READY --> RUNNING: Assigned
    RUNNING --> SUBMITTED: Worker submits evidence
    SUBMITTED --> VERIFYING: Additional checks needed
    SUBMITTED --> DONE: Sufficient evidence accepted
    VERIFYING --> DONE: Checks accepted
    RUNNING --> BLOCKED: Dependency or access issue
    BLOCKED --> READY: Blocker resolved
    RUNNING --> FAILED: Attempt fails
    FAILED --> READY: Authorized retry
    VERIFYING --> READY: Rework required
    DONE --> READY: Affected acceptance invalidated
    DONE --> [*]
```

Illustrative lifecycle; cancellation, checkpoints, and additional transitions are covered in the protocol. A worker finishing its turn does not mean the task is DONE.

Only root Terra can accept a task as DONE or reopen accepted work. Routine evidence should be reviewed, not automatically re-executed by Terra.

### Evidence binding

Acceptance evidence records the relevant criterion and its revision, the actual tested candidate, input or contract versions, method, environment and other material conditions, and observed result. Results may be PASS, FAIL, NOT_RUN, or PARTIAL.

Changing the implementation can invalidate previous evidence even if the interface did not change. Reuse still-applicable results and rerun only affected checks; uncertain freshness prevents acceptance of the affected claim.

The release includes an optional [JSON evidence schema](.agents/skills/orchestrator/assets/evidence.schema.json) for structured records. It does not automatically capture or enforce evidence.

See [Verification policy](.agents/skills/orchestrator/references/verification.md).

## Context management

Orchestrator uses three logical context levels to reduce the amount of irrelevant history carried into decisions and worker assignments.

| Level | Contents |
| --- | --- |
| L1 — active context | Current decisions, ready work, immediate blockers, and relevant facts. |
| L2 — authoritative project state | Task records, accepted contracts, dependency versions, decisions, ownership, and evidence references. |
| L3 — history and evidence | Detailed attempts, test outputs, logs, and other supporting artifacts retrieved when needed. |

Workers receive compact assignments and pointers to relevant files or evidence, rather than a copy of the entire root conversation. Raw operational logs and screenshots stay with the worker or in accessible evidence artifacts unless needed for a decision.

The skill uses progressive policy loading: core invariants always apply, conditional sections must be read before relevant actions, and supporting examples are optional. After context compaction, Terra reconstructs its active view from the authoritative state instead of treating conversation memory as the source of truth.

These are logical context-management policies implemented through the host's existing capabilities and records. They do not modify the host's native context injection or caching, and there is no separate context service.

## Escalation and recovery

Orchestrator escalates the smallest unresolved problem rather than handing an entire failing task to a more expensive model.

```text
Original Luna -> Fresh Luna -> Terra -> Sol -> Astra (exceptional)
                                    |
                                    v
                        Luna implements and verifies
```

By default, the original Luna tries up to two materially different recovery approaches. A fresh Luna investigates once if a new perspective is useful, followed by Terra's assessment and escalation to Sol for genuinely difficult reasoning. Astra is reserved for exceptional unresolved or high-impact questions through Sol.

Clearly futile stages may be skipped. A novel algorithm or proof that controls a costly implementation path can go directly to Sol. Missing tools, data, credentials, hardware, permissions, or user approval are resource blockers, not reasons to upgrade reasoning models.

Each escalation carries a compact record of the objective, constraints, verified evidence, attempted approaches, unresolved question, and decision authority. The resulting recommendation returns to the responsible execution worker for actual validation.

See [Escalation policy](.agents/skills/orchestrator/references/escalation.md).

## Example workflows

### Full-stack feature

```text
$orchestrator Add user-selectable notification preferences to this
application. Preserve existing preferences, update the API and UI,
and verify persistence, validation, and the complete user flow.
```

A possible plan is to inspect the existing application, agree on a data and API contract, dispatch independent backend and frontend work, develop specification-derived tests, then run real integration checks. The plan may instead remain cohesive if splitting would create more overhead than value.

### Difficult debugging

```text
$orchestrator Investigate the intermittent race condition in the
job queue. Reproduce it, identify the underlying cause, implement
a fix, and verify it with a regression test.
```

Luna handles the initial investigation and reproduction. If the cause remains unresolved, Terra may request a fresh investigation or a targeted Sol consultation. The fix requires actual regression evidence, not merely an explanation of the suspected cause.

### Research or machine learning

```text
$orchestrator Compare these two modeling approaches on the same
dataset and evaluation split. Record reproducible configurations,
measure results against the specified metric, and explain limitations.
```

Luna can implement experiments and evaluate results while Terra coordinates shared data and methodology. Scout can locate relevant existing work, and Sol can resolve a genuinely difficult methodological decision. An experiment is reported as completed only when the required evidence exists.

For Claude Code, replace `$orchestrator` with `/orchestrator` in the examples.

## Configuration

### Default model mapping

| Logical role | Codex model | Effort | Claude Code alias | Effort |
| --- | --- | --- | --- | --- |
| Luna Light | `gpt-6-luna` | none | `haiku` | low |
| Luna Ops | `gpt-6-luna` | low | `haiku` | low |
| Luna | `gpt-6-luna` | medium | `haiku` | medium |
| Luna Scout | `gpt-6-luna` | high | `haiku` | high |
| Terra | `gpt-6.1-terra` | medium | `sonnet` | medium |
| Sol | `gpt-6.2-sol` | high | `opus` | high |
| Astra | `gpt-6.2-astra` | high | `fable` | high |

These defaults describe the shipped configuration, not a measured equivalence between providers or a guarantee of availability. Codex role names use underscores (`luna_light`, `luna_ops`, `luna_scout`); Claude Code uses hyphens.

Edit the installed native agent definitions to customize worker models or effort. Select the root model through the host, since installing a skill does not switch it automatically. An optional [Codex configuration example](.agents/skills/orchestrator/assets/codex/config.example.toml) is supplied; review and merge only desired fields.

Use existing authorized models and tools. Fable is an exceptional consultation tier only when existing usage authorization is confirmed; no automatic paid-credit activation, premium fallback, or permission expansion occurs.

### User preferences

You can specify your priorities directly in the task prompt:

```text
$orchestrator Implement this feature. lambda=0.
Use the existing test suite and preserve backwards compatibility.
```

You may also specify deliverables, forbidden paths, desired verification, resource or approval constraints, and a preference for speed or cost. These remain constraints on the execution plan, not reasons to weaken required correctness.

## Evaluation and benchmarking

Orchestrator is designed to reduce unnecessary high-tier reasoning, context processing, and rework. Those benefits must be measured rather than assumed.

Compare against ordinary native single-agent execution and, where appropriate, a fixed multi-agent baseline. Use identical initial snapshots, acceptance requirements, tool permissions, runtime conditions, and comparable model settings. Include representative tasks of varying complexity and repeat trials where feasible.

Record acceptance/pass rate, actual wall-clock time, input/cached/output token usage where exposed, model and effort, tool and compute costs, rework, handoff overhead, and verification results. Compare costs for equivalent accepted deliverables, include failed attempts, and distinguish actual billed cost from estimates or unmeasured subscription usage.

This release ships evaluation guidance, not an automatic telemetry collector or a verified universal performance advantage. See the [Benchmark protocol](.agents/skills/orchestrator/references/benchmark.md) for experiment designs covering routing, task granularity, operational delegation, context loading, dependencies, and acceptance.

## Compatibility and limitations

- **Native hosts:** Codex and Claude Code are separate supported execution environments. They do not form a combined cross-provider model pool.
- **Availability:** Model aliases, reasoning efforts, native subagent limits, nested calls, messaging, resume, and tool access vary by client and account.
- **Scheduling:** v1.0.x is instruction-driven. There is no automatic scheduler, event bus, durable queue, background daemon, database, hard lease manager, or task dashboard.
- **Security:** Orchestrator respects native sandbox and approval settings. Its write scopes and role policies are not independent security boundaries. It does not install or grant new GUI/MCP access.
- **Cost:** The objective is a planning policy, not a guaranteed optimizer or an exact billing meter.
- **Reliability:** Agents can make errors. Acceptance requires appropriate evidence, and integration or real-runtime checks cannot be replaced by unverified claims.

The published release's static packaging checks are documented in [ORCHESTRATOR-README.md](ORCHESTRATOR-README.md). An authenticated live Codex or Claude Code session was not run as part of that release's build verification. Perform the host-specific smoke tests locally.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| Skill is not discovered | Correct project or personal skill directory; duplicate definitions; host version; restart after installation. |
| Custom roles are missing | Copy the native TOML or Markdown definitions in addition to the skill; check native agent discovery. |
| A model or effort is unavailable | Inspect local model availability and environment overrides; use an authorized alternative and disclose it. |
| A worker cannot use a required tool | Confirm actual tool exposure, allowlists, session access, and permissions; choose a capable authorized worker or minimal direct fallback. |
| Workers modify overlapping files | Reconcile write ownership and snapshots before integration; use disjoint paths or authorized worktrees where suitable. |
| A task is reported complete without tests | Inspect the actual test output and evidence; mark the criterion NOT_RUN or PARTIAL until the required verification exists. |
| Orchestration is slow or expensive | Check whether tasks are too fine-grained, unnecessary agents are spawned, context is duplicated, or root interactions are excessively noisy. Compare with direct execution on equivalent acceptance. |

For platform-specific commands, limitations, and diagnostic steps, use the [Codex setup](.agents/skills/orchestrator/references/codex-setup.md) or [Claude Code setup](.claude/skills/orchestrator/references/claude-setup.md) guide.

## Repository structure and documentation

```text
orchestrator/
├── .agents/skills/orchestrator/   # Codex skill
│   ├── SKILL.md                   # Root policy and entrypoint
│   ├── VERSION
│   ├── assets/                    # Native agents, example config, evidence schema
│   └── references/                # Conditional policies and setup guides
├── .codex/agents/                  # Codex native agent definitions
├── .claude/
│   ├── agents/                    # Claude Code native agent definitions
│   └── skills/orchestrator/       # Matching skill and references
├── docs/releases/                 # Versioned release notes
├── ORCHESTRATOR-README.md          # Detailed release/install notes
├── CHANGELOG.md
├── IMPORT-HISTORY.md
├── archive-manifest.json
└── README.md
```

| Document | Purpose |
| --- | --- |
| [Skill entrypoint](.agents/skills/orchestrator/SKILL.md) | Core workflow, objective, invariants, and conditional loading triggers |
| [Scheduling](.agents/skills/orchestrator/references/scheduling.md) | Decomposition, readiness, prioritization, cost, and resource decisions |
| [Protocol](.agents/skills/orchestrator/references/protocol.md) | Task state, artifact versions, ownership, checkpoints, and context |
| [Verification](.agents/skills/orchestrator/references/verification.md) | Test ownership, evidence validity, integration, and acceptance |
| [Escalation](.agents/skills/orchestrator/references/escalation.md) | Routing, recovery, escalation packets, and stop conditions |
| [Benchmark](.agents/skills/orchestrator/references/benchmark.md) | Evaluation methodology and reproducibility |
| [Codex setup](.agents/skills/orchestrator/references/codex-setup.md) | Installation, configuration, smoke checks, and native capabilities |
| [Claude Code setup](.claude/skills/orchestrator/references/claude-setup.md) | Installation, aliases, tool restrictions, lifecycle, and smoke checks |
| [Release notes](docs/releases/) | Version-specific changes |
| [Import history](IMPORT-HISTORY.md) | Recovered archive provenance |

The two installed skill copies are intended to remain identical. When modifying shared policy, keep both copies and corresponding installed/asset agent definitions synchronized.

## Release history and roadmap

| Version | Major changes |
| --- | --- |
| [v1.0.0](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.0) | Initial native Codex orchestration, tiered routing, scheduling, and verification. |
| [v1.0.1](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.1) | Native Claude Code support and host-independent logical roles. |
| [v1.0.2](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.2) | Versioned artifact dependencies, acceptance semantics, evidence binding, and selective context. |
| [v1.0.3](https://github.com/brendonwang/orchestrator/releases/tag/v1.0.3) | Luna Ops and improved routing of observation-heavy operational workflows. |

The historical compact v1.0 variant and intermediate snapshots are preserved separately; see the [changelog](CHANGELOG.md) and [import history](IMPORT-HISTORY.md).

The v1.0.x series establishes the coordination and acceptance policies. Its references also describe scheduler-ready dependency, event reconciliation, and evidence ingestion semantics as foundations for future programmatic scheduling.

An automatic scheduler, automated telemetry, stronger machine-enforced state and dependency management, and further context optimization are potential directions beyond the shipped instruction-driven architecture. They should not be treated as features of the current release.

---

**Orchestrator:** delegate execution, preserve strategic reasoning, and accept results on evidence.
