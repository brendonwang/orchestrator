import { ConflictError, NotFoundError, ValidationError } from "./errors.mjs";

export function createService(store, { now = Date.now } = {}) {
	const must = (doc, sku) => doc.items[sku] ?? (() => { throw new NotFoundError(`no such item: ${sku}`); })();
	return {
		now,
		addItem({ sku, name, qty }) {
			if (typeof sku !== "string" || !sku) throw new ValidationError("sku required");
			if (typeof name !== "string" || !name) throw new ValidationError("name required");
			if (!Number.isInteger(qty) || qty < 0) throw new ValidationError("qty must be a non-negative integer");
			const doc = store.load();
			if (doc.items[sku]) throw new ConflictError(`item exists: ${sku}`);
			doc.items[sku] = { sku, name, qty };
			store.save(doc);
			return doc.items[sku];
		},
		getItem(sku) {
			return must(store.load(), sku);
		},
		list() {
			return Object.values(store.load().items);
		},
		adjust(sku, delta) {
			if (!Number.isInteger(delta)) throw new ValidationError("delta must be an integer");
			const doc = store.load();
			const item = must(doc, sku);
			if (item.qty + delta < 0) throw new ConflictError("insufficient stock");
			item.qty += delta;
			store.save(doc);
			return item;
		},
	};
}
