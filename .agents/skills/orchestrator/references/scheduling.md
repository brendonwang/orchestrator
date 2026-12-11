# Scheduling and context policy

Sections: [Prioritization](#prioritization) | [Operational routing](#operational-routing) | [Dependency targets and readiness gates](#dependency-targets-and-readiness-gates) | [Evidence freshness and future scheduler](#evidence-freshness-and-future-scheduler) | [Adaptive decomposition](#adaptive-decomposition) | [Worker affinity and lifecycle](#worker-affinity-and-lifecycle) | [Wait, spawn or interrupt](#wait-spawn-or-interrupt) | [Examples](#examples) | [Integration ownership and objective details](#integration-ownership-and-objective-details).

Terra applies these heuristics with native tools in Codex or Claude Code. There is no automatic queue runner. Use only as much bookkeeping as materially improves execution.

**Section index (v1.0.8).** The policy body is split into the files below. Read only the required parts, not the whole directory. The introduction above still applies. A parent section includes its child sections when required; follow applicable mandatory triggers.

## Prioritization
[Read](scheduling--prioritization.md)

## Operational routing
[Read](scheduling--operational-routing.md)

## Dependency targets and readiness gates
[Read](scheduling--dependency-targets-and-readiness-gates.md)

### Validate the blocking graph
[Read](scheduling--validate-the-blocking-graph.md)

### Example: database layer and API
[Read](scheduling--example-database-layer-and-api.md)

## Evidence freshness and future scheduler
[Part 1](scheduling--evidence-freshness-and-future-scheduler--p01.md) | [Part 2](scheduling--evidence-freshness-and-future-scheduler--p02.md) | [Part 3](scheduling--evidence-freshness-and-future-scheduler--p03.md)

## Adaptive decomposition
[Read](scheduling--adaptive-decomposition.md)

### Marginal decomposition rule
[Read](scheduling--marginal-decomposition-rule.md)

### Planning procedure
[Read](scheduling--planning-procedure.md)

### Example: authentication
[Read](scheduling--example-authentication.md)

## Worker affinity and lifecycle
[Read](scheduling--worker-affinity-and-lifecycle.md)

### Ops routing, batching and warm reuse
[Read](scheduling--ops-routing-batching-and-warm-reuse.md)

## Wait, spawn or interrupt
[Read](scheduling--wait-spawn-or-interrupt.md)

## Examples
[Read](scheduling--examples.md)

## Integration ownership and objective details
[Read](scheduling--integration-ownership-and-objective-details.md)

### Feasible plans first
[Read](scheduling--feasible-plans-first.md)

### Optional work admission
[Read](scheduling--optional-work-admission.md)

