# tinylib specification

All modules are ES modules with named exports. No dependencies. Invalid input throws the stated error class.

## src/semver.mjs
- `parse(v)` -> `{major, minor, patch, pre}` (`pre` is an array of identifiers, `[]` if none). Accepts `MAJOR.MINOR.PATCH` with optional `-pre.release` (dot-separated, `[0-9A-Za-z-]+`). Numeric parts have no leading zeros (`0` is fine, `01` is not). Anything else (`"1.2"`, `"v1.2.3"`, `""`, non-string) throws `TypeError`.
- `compare(a, b)` -> `-1 | 0 | 1` by semver precedence of two version strings. A pre-release is lower than its release (`1.0.0-rc.1 < 1.0.0`). Pre-release identifiers compare left to right: numeric ones numerically, numeric < alphanumeric, alphanumeric by ASCII order, and when all shared identifiers are equal the longer list is greater.
- `satisfies(version, range)` -> boolean. A range is one or more space-separated comparators (all must hold): `1.2.3` or `=1.2.3` (exact), `>`, `>=`, `<`, `<=` plus a version, `^x.y.z` (`>=x.y.z`, below the next increment of the left-most non-zero part: `^1.2.3` -> `<2.0.0`, `^0.2.3` -> `<0.3.0`, `^0.0.3` -> `<0.0.4`), `~x.y.z` (`>=x.y.z <x.(y+1).0`). A version with a pre-release tag satisfies a range only if a comparator in the range is an exact match (bare or `=`) of that same version string; otherwise false. An unparseable range or version throws `TypeError`.

## src/glob.mjs
`globMatch(pattern, path)` -> boolean, whole-string match, `/`-separated paths, dotfiles are ordinary.
- `*` matches any run of characters except `/` (including empty); `?` matches exactly one character except `/`.
- `**` matches any run of characters including `/`. The sequence `**/` matches zero or more whole directories, so `src/**/x.js` matches `src/x.js` and `src/a/b/x.js`.
- `[abc]`, `[a-z]` character classes; `[!abc]` negation. Classes never match `/`.
- `{a,b,c}` alternatives (no nesting; alternatives may contain wildcards).
- `\` escapes the next character literally.
- Every other character is literal (regex metacharacters such as `.`, `+`, `(` must not be interpreted).

## src/lru.mjs
`class LruCache`, constructor `({ max, ttlMs = Infinity, now = Date.now })`; `max` must be a positive integer else `RangeError`.
- `set(key, value, { ttlMs } = {})` stores and marks most recently used; the per-call `ttlMs` overrides the default; returns `this`. Exceeding `max` evicts the least recently used live entry.
- `get(key)` returns the value or `undefined` and marks the key most recently used. `has(key)` does not change recency.
- An entry whose age is `>= ttl` is expired: it is invisible to `get`, `has`, `size`, `keys` and is removed when touched; expired entries never count toward `max` (they are purged before eviction is decided).
- `delete(key)` -> boolean. `clear()`. `size` getter counts live entries. `keys()` -> array, least to most recently used, live only.

## src/template.mjs
`render(template, data)` -> string.
- `{{path}}` HTML-escapes (`& < > " '` -> `&amp; &lt; &gt; &quot; &#39;`); `{{{path}}}` is raw. `path` is dot notation with numeric array indexes (`user.tags.0`). Missing or `null`/`undefined` values render as an empty string; other values via `String()`.
- Filters: `{{path | upper}}`, `lower`, `trim`, chained left to right (`{{name | trim | upper}}`), applied before escaping. Unknown filter -> `Error`.
- `{{#each path}}...{{/each}}` iterates an array (non-array or missing renders nothing). Inside: `{{this}}` is the item, `{{@index}}` the zero-based index, other paths resolve against the item first, then against the enclosing scope.
- `{{#if path}}...{{else}}...{{/if}}` (`{{else}}` optional). Falsy: missing, `null`, `false`, `0`, `""`, `[]`. Blocks nest arbitrarily.
- Unclosed or mismatched blocks, and unterminated `{{`, throw `SyntaxError`.

## src/cron.mjs
Five-field cron: `minute hour day-of-month month day-of-week` (UTC). Fields support `*`, numbers, lists `1,5`, ranges `1-5`, steps `*/15` and `1-10/2`. Ranges: minute 0-59, hour 0-23, dom 1-31, month 1-12, dow 0-6 (7 is also accepted as Sunday = 0).
- `parseCron(expr)` -> `{ minute, hour, dom, month, dow }`, each a sorted array of integers, plus `domStar` and `dowStar` booleans (true when that field was exactly `*`). Wrong field count, out-of-range values, `*/0`, reversed ranges throw `SyntaxError`.
- `matches(expr, date)` -> boolean on the UTC fields of `date` (seconds ignored). If both dom and dow are restricted (neither is `*`), the day matches when either matches; otherwise both must match.
- `nextRun(expr, from)` -> the first `Date` strictly after `from` (seconds and ms zero) that matches; throws `RangeError` if none within 5 years (e.g. `0 0 31 2 *`).

## src/index.mjs
`export * as semver`, `export * as glob`, `export * as cron`, plus `export { LruCache }` and `export { render }`.

## bin/tool.mjs
`node bin/tool.mjs <command> ...args`, result on stdout, newline-terminated, exit 0:
- `semver compare A B` -> `-1`, `0` or `1`; `semver satisfies VERSION RANGE` -> `true`/`false`.
- `glob PATTERN PATH` -> `true`/`false`.
- `cron next EXPR ISO_DATE` -> ISO string of `nextRun`.
- `render TEMPLATE_FILE DATA_JSON_FILE` -> rendered output (no added newline besides the final one).
Invalid input or unknown command: message on stderr, exit 2.
