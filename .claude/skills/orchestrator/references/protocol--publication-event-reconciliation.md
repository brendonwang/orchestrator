### Publication event reconciliation

Separate **local publication authority**, **canonical event reconciliation**, and **substantive evidence review**. A valid routine publication needs no new Terra approval; the root must nevertheless reconcile its event into L2 before a dependent hard gate is satisfied. A worker receiving a direct message may prepare authorized independent/soft work, not treat an unreconciled publication as a hard-gate release. Do not mark the producer DONE or turn reconciliation into a second verification job.

Use a compact delta (event identity may be implicit in the native message plus artifact/version and attempt):

```
artifact.accepted P017 | db.schema@1 | T01/a1 | luna-1
location: immutable revision/path or logical record
use: schema contract | evidence: E015 | approvals: as required
```

At the next supported native event, before releasing consumers, Terra checks for exact replay first (no new effect), then:

1. Identify the event and actual sender/assignment. Compare task and attempt to the current ledger, including authorization at publication and any superseding assignment. Require a declared output, matching owner or explicitly authorized publisher, valid scope, and required publication authority/approvals. A stale attempt cannot release a gate on its own; if useful, adopt its independently valid immutable output explicitly under current authority after reconciliation and record the basis.
2. Match the exact artifact/version, immutable content/location, scoped use, prerequisites and referenced evidence/approval identities to current records. Check for supersession, invalidation, relevant binding changes, version conflicts, and access by intended authorized consumers. An accepted historical version is not necessarily the currently required version. Check only facts needed for the gate; reuse known access and identities where valid. Missing or uncertain facts hold only the affected gate; obtain a compact correction or evidence, not a duplicate review by default.
3. Reconcile an authorized, consistent publication into the canonical artifact index and readiness view. Deduplicate exact replay using event identity or the equivalent immutable publication record; it has no further state effect, even after invalidation. A conflicting duplicate, version collision, missing predecessor or out-of-order delta cannot overwrite a newer record or resurrect invalidated acceptance. Hold affected readiness where applicability is uncertain and resolve against authoritative records; do not roll back known-good unrelated outputs. Never equate arrival order with version/authority order.
4. Release only consumers whose exact hard gates, access and safe write/resource conditions now hold. Pin their consumed versions. Notify affected dependents once; preserve integration gates. Batch nonurgent events and reuse the same native processing turn when possible. A producer can continue independently; if delivery is unavailable mid-turn, use a useful checkpoint/resume rather than polling.

This is metadata/authority reconciliation of an already authorized decision, including basic evidence presence, provenance and current binding checks, not judging every routine test again. Obtain missing substantive review or independent verification from the appropriate authorized actor when required, or when evidence is missing, contradictory, stale or insufficient, or material risk demands it; reuse sufficient existing checks. Consequential shared contracts still need root Terra's substantive acceptance and all required evidence; no publication event can bypass that authority. At dispatch/resume and final acceptance, recheck the actual relevant state; absence of change notifications is not proof of validity. Use existing ledger/message identities in V1.0.5, not a mandatory event store, schema, ACK round trip or separate inference turn.

