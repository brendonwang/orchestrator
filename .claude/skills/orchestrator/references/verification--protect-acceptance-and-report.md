## 6. Protect acceptance and report

Report compact bound evidence, not a full implementation or raw transcript. Terra checks criteria/provenance/current bindings and requests a targeted excerpt or minimal reproduction only for unresolved consequential evidence; broaden as needed for mandatory coverage. No blanket root source review or extra tests after sufficient current evidence; a material change or newly identified risk still requires affected revalidation. Use the one-authoritative-receipt delivery policy in core.

Apply the same risk/independence and evidence-boundary rules to early tracked artifact acceptance, scoped to its declared use. An accepted interface/schema is not proof of working integration or producer-task completion. Record exact consumed versions and revalidate affected evidence after invalidation or incompatible updates (see the artifact section of `protocol.md`).

Implementor may change its own local tests if correcting a demonstrable error; never weaken assertions or delete failures to obtain green. Shared acceptance criteria and independently authored tests have a designated owner. Implementor proposes correction with specification evidence; independent owner or Terra validates and authorizes before modification, record rationale/version. The user alone authorizes reduced requirements. Prevent racing writes and preserve baseline evidence. Verification is complete only when required criteria have actual evidence at the right boundary. An integration task rechecks all affected contracts and cross-component behavior; task-local success is insufficient. Submit bound evidence against the actual tested implementation snapshot, criterion and relevant conditions (section 7); Terra adjudicates acceptance without routinely rerunning tests. An implementation submission enters SUBMITTED, with VERIFYING used during additional active acceptance checks. Only root Terra marks DONE or reopens it, after considering required independent verification, valid dependencies and approvals (see task lifecycle in `protocol.md`). Missing or failed required evidence never becomes PASS by supervisor opinion. Before publication, task acceptance and final integration/delivery, confirm evidence still applies to the intended candidate, including changes outside tracked interfaces. A material subsequent change requires affected evidence to be revalidated; preserve sufficient unaffected evidence.

```
Criterion/revision | required boundary | bound evidence ID or inline binding | PASS/FAIL/NOT_RUN/PARTIAL | evidence path
...
Plausible defects checked (actual tests or clearly labeled analysis)
Test designer/suite provenance; actual verifier; required independence and limitations (if applicable)
Unverified requirements / reason / next check
```

Report passing tests only if actually executed. Distinguish static review, predicted detection and executed mutation testing. Do not fabricate coverage, costs, or runtime observations. Stop redundant verification once evidence is adequate; increase depth when defects would be expensive or consequential. Route unresolved failures through the escalation pipeline.

