# Benchmark Orchestrator against ordinary native agents

Use only when measuring performance or asked for evaluation. No automatic telemetry service exists in this release.

Compare on identical initial repository snapshots, requirements, acceptance tests, tool permissions, runtime and service tier. Use isolated working copies and the same authorized external resources. Within each host, include an ordinary single-agent baseline (appropriate model/effort), Luna-first Orchestrator, and optionally ordinary native multi-agent execution. For cross-host comparisons, keep acceptance and environment fixed and report host, resolved model IDs and effort. Do not assume equal effort labels or subscription quotas are comparable. Test a mix of small edits, independent feature work, hard reasoning, and integration/bug recovery. Run multiple comparable trials when feasible; disclose small samples and variability.

Capture model/effort substitutions, native thread/turn counts if exposed, input/cached/output/reasoning usage when metered (avoid double-counting reasoning tokens already included in output), wall-clock, external compute/storage/tool cost, verification outcomes, rework, context duplication, and escalation outcomes. Distinguish actual billed cost from estimates using applicable rates and unknown quota consumption. Record optional lambda and calculate J only if C and T have meaningful consistent units. Do not compare successful cheap runs with failed expensive runs as equivalent deliverables; include pass rate and cost per successful completion. Record failures, unverified criteria, and test environment limits.

Evaluate Luna Light against deterministic routing alone, low effort versus none where supported (Claude Code low versus no triage or medium), and medium/high Luna on representative tasks. Measure avoided wasted attempts, false escalations, missed hard tasks, extra triage cost, and completion quality. Keep provisional defaults until measurements justify changes; do not silently tune user lambda or promote every uncertain task. No claim of savings until measured.

**Section index (v1.0.8).** The policy body is split into the files below. Read only the required parts, not the whole directory. The introduction above still applies. A parent section includes its child sections when required; follow applicable mandatory triggers.

## Operational delegation evaluation
[Read](benchmark--operational-delegation-evaluation.md)

### V1.0.4 operational autonomy regression scenarios
[Read](benchmark--v1-0-4-operational-autonomy-regression-scenarios.md)

## Task granularity evaluation
[Read](benchmark--task-granularity-evaluation.md)

## Progressive-loading evaluation
[Read](benchmark--progressive-loading-evaluation.md)

## Objective and optional-work evaluation
[Read](benchmark--objective-and-optional-work-evaluation.md)

## Artifact-level dependency evaluation
[Read](benchmark--artifact-level-dependency-evaluation.md)

## Execution versus acceptance evaluation
[Read](benchmark--execution-versus-acceptance-evaluation.md)

## Evidence binding and incremental revalidation evaluation
[Read](benchmark--evidence-binding-and-incremental-revalidation-evaluation.md)

## Verification responsibility evaluation
[Read](benchmark--verification-responsibility-evaluation.md)

## Publication reconciliation and context evaluation
[Read](benchmark--publication-reconciliation-and-context-evaluation.md)

## V1.0.5 capability routing and Ops expansion regression scenarios
[Read](benchmark--v1-0-5-capability-routing-and-ops-expansion-regression-scenarios.md)

## V1.0.6 root waiting regression
[Read](benchmark--v1-0-6-root-waiting-regression.md)

## V1.0.7 control-plane regression
[Read](benchmark--v1-0-7-control-plane-regression.md)

