### Example: database layer and API

```
T01 | Implement database layer | required | L | luna-1
produces: db.schema, db.runtime
acceptance: schema defined; CRUD works; persistence tests pass; transactions safe
state: RUNNING

T02 | Implement API | required | M | luna-2
hard deps: artifact:db.schema
integration deps: artifact:db.runtime
consumed: db.schema@1 (after dispatch)
acceptance: API contract and real database integration tests pass
```

Declare `db.schema` with independent schema/contract checks and `db.runtime` with working database criteria. When `db.schema@1` is ACCEPTED, accessible and reconciled into the canonical ledger, T02 may start while T01 implements CRUD and verifies persistence/concurrency. If the schema is only assumed, T02 can start only under an explicit soft dependency and must reconcile; it cannot claim accepted-schema evidence. T02 cannot be DONE until `db.runtime` is accepted and real integration passes. If T01's transaction test fails but does not affect schema validity, T02's schema-dependent implementation may continue; acceptance still waits for runtime. A faulty schema invalidates only affected uses and derived outputs, requiring targeted revalidation. If T01 instead requires T02's independent API evidence before its own final acceptance, check the actual gate graph: `start(T01) -> publish(schema) -> start(T02) -> publish(api.evidence) -> accept(T01)` is feasible when API evidence itself does not require T01 acceptance; if it does, the real cycle must be resolved. This is one producer task, not artificial separate schema/CRUD worker assignments.

