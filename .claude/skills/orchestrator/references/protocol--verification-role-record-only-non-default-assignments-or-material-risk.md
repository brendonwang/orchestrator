### Verification role record (only non-default assignments or material risk)

Use the risk matrix in `verification.md`. Routine roles are implicit from the implementor and root Terra; no mandatory extra worker or record. For substantial/high-risk criteria, assign roles and record provenance once per task or criterion group, with criterion-specific overrides as needed. Example (illustrative):

```
T07 / auth checks | risk: high
implementors: luna-1, luna-2
required: independent_design, independent_verify
designer: luna-3 | suite: auth.acceptance@2 | design provenance: independent spec-derived
verifier: luna-3 | assignment: independent verify | actual evidence: E017
acceptor: root Terra | decision: pending
```

The designer may be the verifier if eligible; an implementation author is not an independent verifier of that implementation even if renamed, reassigned or moved to a new task. Track actual actor/session and contribution history; a new independent context may be required, not just a different task ID. On role/risk/candidate changes, recheck design provenance and verifier eligibility, preserve unaffected sufficient observations, and obtain missing required checks. Record criterion groups and assignments separately from immutable evidence observations; the evidence record's `verifier` identifies the actual actor. A test author's identity is not a verification result. A pending or failed verification does not grant acceptance. For the future scheduler, keep role constraints versioned with acceptance gates; normalize only when automation needs it, using the existing assignment history/evidence references rather than duplicating provenance or inventing a new worker class.

