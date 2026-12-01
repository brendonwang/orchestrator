# Benchmark Orchestrator against ordinary Codex

Use only when measuring performance or asked for evaluation. No automatic telemetry service exists in V1.0.

Compare on identical initial repository snapshots, requirements, acceptance tests, tool permissions, runtime and service tier. Use isolated working copies and the same authorized external resources. Include ordinary single-agent Codex (appropriate Sol or Astra), Luna-first Orchestrator, and optionally ordinary multi-agent Codex. Test a mix of small edits, independent feature work, hard reasoning, and integration/bug recovery. Run multiple comparable trials when feasible; disclose small samples and variability.

Capture model/effort substitutions, native thread/turn counts if exposed, input/cached/output/reasoning usage when metered (avoid double-counting reasoning tokens already included in output), wall-clock, external compute/storage/tool cost, verification outcomes, rework, context duplication, and escalation outcomes. Distinguish actual billed cost from estimates using applicable rates and unknown quota consumption. Record optional lambda and calculate J only if C and T have meaningful consistent units. Do not compare successful cheap runs with failed expensive runs as equivalent deliverables; include pass rate and cost per successful completion. Record failures, unverified criteria, and test environment limits.

Evaluate Luna Light against deterministic routing alone, low effort versus none, and medium/high Luna on representative tasks. Measure avoided wasted attempts, false escalations, missed hard tasks, extra triage cost, and completion quality. Keep provisional defaults until measurements justify changes; do not silently tune user lambda or promote every uncertain task. No claim of savings until measured.
