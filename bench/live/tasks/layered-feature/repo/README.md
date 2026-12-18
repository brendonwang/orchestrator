# inventory
A tiny inventory app with a JSON file store, a service layer, a request/response API and a CLI.

- `src/store.mjs`   file-backed store (`openStore(path)`)
- `src/service.mjs` business rules (`createService(store, opts)`)
- `src/api.mjs`     `handle(service, { method, path, query, body })` -> `{ status, body }`
- `src/errors.mjs`  `ValidationError`, `NotFoundError`, `ConflictError`
- `cli.mjs`         `node cli.mjs <db.json> <command> ...`

## CLI
    add <sku> <name> <qty>
    list
    adjust <sku> <delta>
    show <sku>

## API
    POST /items                {sku, name, qty}      -> 201 item
    GET  /items                                      -> 200 [item]
    GET  /items/:sku                                 -> 200 item | 404
    POST /items/:sku/adjust    {delta}               -> 200 item | 404 | 409 | 400
