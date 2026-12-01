# Changelog

Recovered v1.0.x releases, newest first.

# Orchestrator v1.0 compact — historical variant

## Changes from the initial Codex bundle
- Compacts the entrypoint and six agent prompts to reduce eager reference loading and repeated instructions.
- Moves detailed role defaults, native capabilities and integration/objective details into references for conditional retrieval.
- Preserves V1.0 policies, native agent roles and model defaults. Host-native context overhead is not controlled by the skill.

This is the original compact V1.0 variant, not a separate numbered patch. It is published as a historical prerelease for identification and does not supersede the stable 1.0.x tags.


# Orchestrator v1.0.0 — initial Codex release

## Highlights
- Introduces native Codex multi-agent orchestration with Terra as root supervisor, Luna execution, Luna Light routing, Luna Scout evidence gathering, Sol advisory reasoning and Astra escalation.
- Ships six native agent definitions, setup instructions, escalation, scheduling, verification and benchmark references.
- Establishes policy-guided cost/latency optimization, dependency-aware coordination and verification; no separate scheduler or runtime service.

## Installation and compatibility
Codex only; see `ORCHESTRATOR-README.md` and `references/codex-setup.md` inside the skill. The original archive labels this release V1.0; `v1.0.0` is the normalized Git tag, not an original internal VERSION file.
