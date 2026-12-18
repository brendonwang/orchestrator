import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const SCHEMA_VERSION = 1;

/** File-backed store. `load()` returns the whole document; `save(doc)` replaces it atomically. */
export function openStore(path) {
	return {
		path,
		load() {
			if (!existsSync(path)) return { version: SCHEMA_VERSION, items: {} };
			const doc = JSON.parse(readFileSync(path, "utf8"));
			if (doc.version !== SCHEMA_VERSION) throw new Error(`unsupported schema version ${doc.version}`);
			return doc;
		},
		save(doc) {
			const tmp = `${path}.tmp`;
			writeFileSync(tmp, JSON.stringify(doc, null, 2));
			renameSync(tmp, path);
		},
	};
}
