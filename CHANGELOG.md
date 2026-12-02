# Changelog

Recovered v1.0.x releases, newest first.

# Orchestrator v1.0.3 — operational delegation

## Highlights
- Adds Luna Ops as a tool-capable, low-effort operational execution tier for Codex and Claude Code.
- Delegates repeated browser/GUI actions, screenshots, noisy logs and multi-step setup as cohesive jobs instead of routing each click through Terra.
- Accounts for total marginal execution cost, future root-context cost, handoff cost and elapsed time when choosing direct execution versus delegation.
- Retains Luna Light as a tool-disabled classification tier; prefers authorized deterministic CLI/API paths and compact state summaries where practical.
- Keeps verbose observations in worker context/evidence artifacts and returns compact verified outcomes to Terra.

## Compatibility and limits
Existing acceptance, ownership and evidence policies remain unchanged. Actual tool and session access depends on the host; use authorized fallbacks. No automatic scheduler or dashboard is introduced. See `ORCHESTRATOR-README.md` for the native installation and operational delegation guidance.


# Orchestrator v1.0.2 — stronger coordination and acceptance semantics

## Highlights
- Adds the marginal decomposition rule, feasibility-first planning and explicit admission criteria for optional work.
- Introduces task- and versioned-artifact-level dependencies, scoped early publication, pinned versions and targeted invalidation.
- Separates execution, submission, active verification and acceptance (`SUBMITTED`, `VERIFYING`, `DONE`); Terra owns final acceptance.
- Binds evidence to tested implementation, criterion revision, input versions, method and relevant runtime conditions; includes an optional JSON evidence schema.
- Clarifies independent test design, verification, acceptance authority and risk-based role reuse.
- Reconciles publication events into Terra's canonical ledger before releasing hard dependencies; fences stale or conflicting events.
- Defines L1 active context, L2 authoritative project state and L3 history/evidence for selective loading and compaction recovery.

## Scope
The scheduler ingestion and event semantics are design guidance only; V1.0.2 does not introduce an automatic scheduler, database, event bus or daemon. The recovered intermediate revisions keep their original `1.0.2` metadata and are preserved under dated snapshot tags.


# Orchestrator v1.0.1 — native cross-host support

## Highlights
- Adds native Claude Code support alongside Codex, including six Claude agent Markdown definitions and a Claude setup guide.
- Separates logical roles from provider-specific models and tool names; the two hosts run separately, not as a cross-provider model pool.
- Keeps the public skill name `orchestrator` and adds internal `VERSION` metadata.
- Documents host capabilities and authorized fallbacks, including avoiding unauthorized extra billing.
- Preserves policy-guided scheduling, escalation, test-first verification and Terra-owned acceptance.

## Packaging note
The recovered original is a skill-only ZIP. The Git source tree additionally materializes its identical skill files and native agent definitions into the Codex and Claude install directories. The original ZIP is retained as a release asset, alongside a reconstructed install bundle.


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
