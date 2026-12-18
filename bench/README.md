# Benchmarks

Performance benchmarks for the orchestrator runtime. They measure the cost of the machinery itself (ledger, persistence, snapshots, worker spawning), not model quality. For comparing orchestrated agents against plain agents, see `skills/orchestrator/references/benchmark.md`.

```sh
npm run bench                       # all suites (~1–2 min)
npm run bench -- --quick            # smaller sizes, ~20 s
npm run bench -- ledger snapshot    # only suites whose name matches
npm run bench -- --grep chain       # only cases whose name matches
npm run bench -- --json results.json
npm run bench -- --time 3000        # target ms per case (default 1000; quick 300)
```

| Suite | File | What it measures |
|---|---|---|
| ledger (pure) | `ledger.bench.ts` | `ops.add` at scale (independent, chain, fan-out), full task lifecycle, accept/promote, list/show formatting |
| ledger (file) | `ledger-file.bench.ts` | `Ledger.mutate` (clone + full JSON rewrite + journal) by ledger size, concurrent mutations, cold load |
| snapshot (git) | `snapshot.bench.ts` | `snapshot()` on clean, dirty, untracked-heavy and large-diff repos; runs on every implement dispatch and every accept |
| worker helpers | `worker.bench.ts` | JSON event folding, `compact`, `parseRole`/`loadRoles`, `buildArgs` |
| e2e | `e2e.bench.ts` | Real `pi` root and worker processes driven by the faux provider: startup, 1/4/8 workers, concurrency 1 vs 4, the full implement→verify→accept loop. Skipped if `node_modules/.bin/pi` is missing |

The e2e suite picks role names from `agents/*.md` by capability (the first mutating role implements, the first read-only role with tools consults), so it keeps working after roles are renamed. It fails a case if any tool returns an error or a delegate dispatch never ran a worker.

To compare before and after a change, save `--json` output on each side and diff the `medianMs` values. Numbers on a laptop vary by about 10%; treat smaller differences as noise.

## Live benchmark (real models)

`bench/live/` runs coding tasks with real models and compares a single Terra agent (`baseline`), a single Sol agent (`sol`), and the orchestrator (`orchestrated`). Each tier gets the model from the recommended Codex mapping (`bench/live/tiers.codex.json`). This uses real model quota; runs are sequential.

```sh
npm run bench:live -- --list                           # tasks, category, suite, expected delegation
npm run bench:live -- --dry-run                        # show the tier mapping and pi commands, no model calls
npm run bench:live                                     # every task x {baseline, sol, orchestrated} x 1 trial
npm run bench:live -- --suite delegation               # only tasks that warrant delegation (the meaningful comparison)
npm run bench:live -- --suite smoke                    # the three small tasks, quick sanity
npm run bench:live -- --tasks layered-feature --trials 3
npm run bench:live -- --variants orchestrated --keep   # keep every workdir
npm run bench:live -- --ablation --trials 3            # baseline, reviewed, unreviewed, orchestrated
npm run bench:live -- --tiers my-tiers.json            # a different tier mapping
```

### Tasks

| Task | Category | Suites | Expected workers | What it stresses |
|---|---|---|---|---|
| `small-fix` | direct | smoke | at most 0 | Off-by-one with a visible failing test. Delegating here is waste (over-delegation is flagged). |
| `integration-bug` | integration | smoke | none | One bug report whose cause spans two modules. |
| `parallel-features` | parallel | smoke, delegation | at least 2 | Two small independent modules from a spec. |
| `multi-module-suite` | parallel | delegation | at least 3 | Five independent modules (semver, glob, LRU+TTL, template engine, cron) from a precise spec, then a barrel and CLI that need all of them, plus tests the agent must write. 16 hidden criteria. |
| `layered-feature` | feature | delegation | at least 2 | Cross-layer feature in an existing app: schema v1 to v2 migration, service rules, API routes, CLI, docs. Layers depend on a shared contract, so planning and contract definition matter. 13 hidden criteria. |
| `multi-bug-triage` | triage | delegation | at least 2 | Six independent seeded bugs in six modules, a 350-line noisy test run, and a hidden regression suite that rejects input-specific special cases and checks unchanged behavior. 14 hidden criteria. |

The first three are small enough that one capable agent finishes in a single pass, so a sensible root may not delegate (in earlier runs, `small-fix` and `integration-bug` never did). The three `delegation` tasks are sized so that parallel work, independent verification or keeping noisy output out of the root context has a real payoff.

### Consultation workloads

The default sweep excludes the consultation suite. The synthetic `embedding-mmd` and `ontology-relations` cases exercise the same handoff on each revision. Run `npm run bench:live -- --suite consultation --variants orchestrated --trials 3` with identical fixtures, tiers and settings on both revisions. Check model access and billing before running live trials. Compare passing criteria, total usage per success including Luna preparation and repairs, and Sol uncached input per question. Count follow-ups under the initial worker. Inspect packet and evidence counts to confirm that the intended handoffs occurred.

### Scoring and reports

- Each task is scored by a hidden `check/check.mjs` the agent never sees. New checks print per-criterion results through `tasks/_lib/criteria.mjs`, so a run reports `passed/total` criteria and the names of the failed ones, not only pass/fail. A run passes only if every criterion passes.
- `baseline` uses one Terra model (`tiers.root`); `sol` uses one Sol model (`tiers.roles.large`). Both receive the same prompt and run without extensions, MCP or context files. `orchestrated` uses the Terra root plus the configured role mappings, and loads the extension and skill. Two ablation variants separate the value of orchestration from the value of extra review. `reviewed` is the baseline followed by one independent reviewer pass (the `small-scout` tier with read-only tools) and, if the reviewer reports defects, one root fix pass. `unreviewed` is the orchestrator with `verification: "off"`: tasks are routine, and no probes or independent reviews run. Run all four against the same hidden checks with several `--trials` before drawing conclusions.
- Per run: result, wall time, worker count, peak concurrent workers (`par`), criteria score, turns and tokens, with root and worker transcripts summed. Cost shows only when pi knows the price; on a subscription it reads `-`.
- Delegation, read from the runtime's own `ledger.json`: tasks registered and DONE, dispatches by purpose (implement, verify, consult) and role, rework attempts, revisions that wrote outside their scope. Each run is checked against its task's `expect` bounds and flagged `NO/LOW DELEGATION` or `OVER-DELEGATED`.
- The summary gives per task and variant the pass rate, criteria percentage, medians, and a per-variant total with tokens per success (cost per success when every run is priced) how many delegation expectations were met, and the objective J = C + λT per success (`--lambda`, default $0.05/min). Do not compare a cheap failed run with an expensive passing one as equivalent.
- Each task carries a `task.json` (title, category, suites, `expect`, `timeoutMin`). `--timeout <min>` overrides every task's limit.
- Results go to `bench/live/results/<timestamp>.json`. Workdirs of failed runs are kept and printed, including `root.jsonl` and the worker transcripts under `.pi/orchestrator/`.
- One trial is anecdotal. Use `--trials 3` or more before drawing conclusions, and report the sample size.
