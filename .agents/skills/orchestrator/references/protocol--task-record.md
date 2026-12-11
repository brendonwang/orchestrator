## Task record

```
T07 | goal/deliverable | required/optional | XS/S/M/L/XL | owner/session
hard deps: ...; soft deps: ...; integration deps: ...
produces: ...; consumed: ... (tracked artifact IDs/versions, omit if none)
read: ...; write: ...; contract/version: ...
acceptance: observable checks; verification risk/mode: ...
test roles: designer/suite provenance, assigned verifier, independence requirements; acceptor: root Terra (implicit defaults for routine)
state: WAITING/READY/RUNNING/SUBMITTED/VERIFYING/BLOCKED/FAILED/DONE/CANCELLED
attempt: ...; candidate snapshot/epoch: ...; evidence IDs/artifacts: ...; next: ...
acceptance review: pending criteria/checks/approvals, actual verifier(s), accepted candidate/evidence IDs
```

Use CHECKPOINTING/SUSPENDED only when a real safe stop/resume is supported. An independent or integration test can be a separate required task. Permit downstream provisional work using a declared assumption; require revalidation at integration. Parent closes only when mandatory children and its own acceptance pass. Keep only material status updates, not every shell command.

