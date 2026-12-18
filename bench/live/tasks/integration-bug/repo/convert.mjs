import { parseCsv } from "./csv.mjs";

/** Columns that look numeric but must stay strings. */
export const KEEP_AS_STRING = new Set(["zip"]);

export function coerce(column, value) {
	if (KEEP_AS_STRING.has(column)) return value;
	if (/^-?\d+(\.\d+)?$/.test(value)) return value;
	return value;
}

export function csvToObjects(text) {
	const [header, ...rows] = parseCsv(text);
	return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, coerce(h, r[i] ?? "")])));
}
