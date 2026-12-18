# Feature: stock reservations with expiry

A reservation holds part of an item's stock for a limited time. Held stock is not available to other reservations or to downward adjustments until the reservation is released, committed or expires.

## Storage (`src/store.mjs`)
- Schema version becomes **2**: `{ version: 2, items: {...}, reservations: { [id]: Reservation }, nextReservationId: <int> }`. A new, empty database starts at version 2 with `reservations: {}` and `nextReservationId: 1`.
- `load()` migrates a version-1 file (`{version:1, items}`) transparently to version 2 (items untouched, no reservations, `nextReservationId: 1`) and the next `save()` persists version 2. Any other version throws `Error`.
- `Reservation` = `{ id: "r<N>", sku, qty, expiresAt (ms since epoch), status }` with `status` one of `active | released | expired | committed`.

## Service (`src/service.mjs`; clock is `service.now()`, injectable through `createService(store, { now })`)
- `reserve(sku, qty, ttlMs)` -> Reservation (`expiresAt = now() + ttlMs`, status `active`, ids `r1`, `r2`, ... never reused). `qty` and `ttlMs` must be positive integers (`ValidationError`); unknown sku -> `NotFoundError`; `qty > available(sku)` -> `ConflictError`.
- `available(sku)` = item qty minus the qty of its *live* reservations. A reservation is live when `status === "active"` and `expiresAt > now()`.
- `release(id)`: active and unexpired -> status `released`. `commit(id)`: active and unexpired -> status `committed` and the item's qty decreases by the reservation qty. Unknown id -> `NotFoundError`. A reservation that is not live (already released/committed/expired, or past `expiresAt`) -> `ConflictError`; if it was active but past `expiresAt` it must be recorded as `expired` when the operation is rejected.
- `expireDue()` -> number of active reservations whose `expiresAt <= now()`, which are now marked `expired`.
- `listReservations({ status } = {})` -> reservations, optionally filtered by status (the status a reservation currently has in the store; no implicit expiry).
- `adjust(sku, delta)` must not take `qty` below the stock held by live reservations (`ConflictError`, as for insufficient stock). `getItem(sku)` and `list()` return items with an extra numeric `available` field.

## API (`src/api.mjs`)
- `POST /items/:sku/reservations` body `{ qty, ttlMs }` -> 201 Reservation (400/404/409 as above).
- `POST /reservations/:id/release` and `POST /reservations/:id/commit` -> 200 Reservation (404/409 as above).
- `GET /reservations` with optional `req.query.status` -> 200 `[Reservation]`; an unknown status value -> 400.
- Existing routes keep their behavior; item responses include `available`.

## CLI (`cli.mjs`)
`reserve <sku> <qty> <ttlMs>`, `release <id>`, `commit <id>`, `expire` (prints `{"expired": N}`), `reservations [status]`. Output is one line of JSON, errors as before (exit 1).

## Docs
Update `README.md`: document the new CLI commands and API routes, and add a "Reservations" section explaining liveness and expiry.
