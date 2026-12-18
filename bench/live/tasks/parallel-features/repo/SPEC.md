# Spec

## `src/slugify.mjs`
Export `slugify(text)`:
- lowercase; strip diacritics (`"Crème Brûlée"` → `"creme-brulee"`);
- every run of characters other than `a-z0-9` becomes a single `-`;
- no leading or trailing `-`;
- empty or all-symbol input returns `""`.

## `src/duration.mjs`
Export `parseDuration(text)` returning milliseconds (number):
- accepts one or more `<integer><unit>` parts with optional spaces between parts: `"1h30m"`, `"2d 4h"`, `"250ms"`;
- units: `ms`, `s`, `m`, `h`, `d`;
- throws `SyntaxError` for empty input, unknown units, missing numbers, or repeated units (`"1h1h"`).

Export `formatDuration(ms)`: the inverse, largest units first, omitting zero parts, `"0ms"` for 0: `formatDuration(5400000)` → `"1h30m"`.
