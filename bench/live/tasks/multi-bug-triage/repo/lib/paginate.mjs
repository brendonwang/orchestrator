/** Page through items. Pages are 1-based; out-of-range pages clamp to the nearest valid page. */
export function paginate(items, page = 1, size = 10) {
	if (!Number.isInteger(size) || size < 1) throw new RangeError("size must be a positive integer");
	const pages = Math.max(1, Math.floor(items.length / size));
	const p = Math.min(Math.max(1, page), pages);
	const start = (p - 1) * size;
	return { items: items.slice(start, start + size), page: p, pages, hasNext: p < pages };
}
