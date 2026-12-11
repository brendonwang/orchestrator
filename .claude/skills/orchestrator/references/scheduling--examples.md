## Examples

- UI and API: Terra fixes a small interface contract; independent workers implement UI and API and a fresh Luna designs acceptance checks in disjoint test paths. Mock the interface only for provisional work. Integrator runs actual interface checks after both are ready; if v2 changes, revalidate affected work without stopping unrelated tasks.
- Difficult algorithm: Luna scout locates constraints/baseline; if a novel algorithm is clearly required, ask Sol immediately rather than waste multiple implementation attempts. Sol can ask Luna for small counterexamples or brute-force oracle. Implementation and verification return to Luna.
- ML: delegate data audits, bounded reproducible experiments, metrics and reporting; use Sol for leakage/split design or disputed inference. Compare total compute plus inference cost, not just model tokens. Use representative experiments before costly runs, with agreed stopping criteria. Respect authorization for external compute.

