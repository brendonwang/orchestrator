## Tracked artifacts and dependency targets

Keep execution units separate from prerequisite units. Register only outputs that materially unlock other work, establish shared contracts, or justify independent verification/recovery boundaries. Treat verified decisions, proofs, migration milestones and other non-file conditions as logical artifacts; no separate milestone subsystem. Ordinary files and local intermediate results need no record. A task may produce several independently accepted artifacts while remaining RUNNING.

Use the existing three dependency fields with typed targets:

```
hard deps: T03, artifact:db.schema
soft deps: artifact:auth.contract (assume v2 response fields)
integration deps: artifact:db.runtime, T09
produces: db.schema, db.runtime
consumed: db.schema@1
```

A bare task ID (or `task:T03`) targets that task's DONE condition; `artifact:<id>` targets a canonically reconciled, accepted version of a declared artifact. An explicit `artifact:<id>@<version>` requires that exact version. Declare a producer or an already verified external source for each target, even if its output is not yet available. For a logical target without an exact version requirement, resolve a usable accepted version on consumption and record the exact version; never silently switch an existing consumer to a newer version. Each hard gate must be satisfied before starting/resuming affected work; soft gates permit provisional work only with recorded assumptions and an explicit reconciliation check before acceptance; integration gates must be satisfied before DONE, along with actual integration evidence. Soft does not mean already satisfied. A hard artifact gate does not depend on the producer reaching DONE.

