import { ConflictError, NotFoundError, ValidationError } from "./errors.mjs";

const STATUS = new Map([[ValidationError, 400], [NotFoundError, 404], [ConflictError, 409]]);

/** Route table: [method, pattern, handler(service, params, req)]. Patterns use :name segments. */
const routes = [
	["POST", "/items", (s, _p, req) => [201, s.addItem(req.body ?? {})]],
	["GET", "/items", (s) => [200, s.list()]],
	["GET", "/items/:sku", (s, p) => [200, s.getItem(p.sku)]],
	["POST", "/items/:sku/adjust", (s, p, req) => [200, s.adjust(p.sku, (req.body ?? {}).delta)]],
];

function match(pattern, path) {
	const a = pattern.split("/");
	const b = path.split("/");
	if (a.length !== b.length) return null;
	const params = {};
	for (let i = 0; i < a.length; i++) {
		if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
		else if (a[i] !== b[i]) return null;
	}
	return params;
}

export function handle(service, req) {
	let pathMatched = false;
	for (const [method, pattern, fn] of routes) {
		const params = match(pattern, req.path);
		if (!params) continue;
		pathMatched = true;
		if (method !== req.method) continue;
		try {
			const [status, body] = fn(service, params, req);
			return { status, body };
		} catch (err) {
			for (const [cls, status] of STATUS) if (err instanceof cls) return { status, body: { error: err.message } };
			throw err;
		}
	}
	return pathMatched ? { status: 405, body: { error: "method not allowed" } } : { status: 404, body: { error: "not found" } };
}
