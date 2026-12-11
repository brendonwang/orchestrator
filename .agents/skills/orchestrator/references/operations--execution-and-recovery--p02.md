| Failure signature | Required response |
|---|---|
| Invalid tool parameter or command syntax | Read actual schema/help, correct the invocation, verify target; no repeated unsupported calls. |
| Missing/stale tab or disconnected session | Discover known target/session with authorized tools; safely reattach/reopen if allowed; do not create a second job or reset state by default. |
| Stale view or inconsistent observation | Refresh minimal relevant state; use stable identifiers; reconcile actual state before acting. |
| Transient timeout/network failure | Determine whether action happened, then safely retry/back off if warranted. |
| Specified dependency missing, ordinary environment mismatch | Inspect authorized environment and fix with specified dependencies/settings when permitted; verify environment and run. |
| Tool truly unavailable, inaccessible session or missing approval | After bounded capability check/safe alternative, report BLOCKED or AUTH_REQUEST; route to capable authorized executor or user. |
| Correct target but application, protected notebook source, verifier, shared contract or substantive behavior defective | Reproduce and isolate, rule out routine causes, capture affected paths/versions and observations; HELP_REQUEST to Terra for Luna/appropriate owner. Preserve protected source and acceptance. |
| Mechanical edit has unexpected semantic diff or merge conflict | Stop affected edit safely, preserve unrelated work and evidence; request engineering/ownership decision. No broad autofix, reset or speculative conflict resolution. |
| Uncertain external side effect or unexpected consequential change | Stop affected action; inspect safely, preserve evidence, report urgently; no duplicate or destructive recovery. |
| Recovery exhausted without progress | Report FAILED for failed attempt if no useful continuation, or BLOCKED for a specific resolvable prerequisite; Terra adjudicates and records history. |

Follow existing risk/test-first/independence and evidence-binding rules. Routine Ops checks may be self-verified; high-risk independent checks must be genuinely independent. Preserve PASS/FAIL/PARTIAL/NOT_RUN per criterion. A recovered session or a returned agent does not prove the workflow succeeded. For external operations bind evidence to the observed target/session, source or artifact revision, time/state and relevant environment/conditions; redact secrets. Protect against unobserved changes before acceptance.

