const DEFAULT_PORT = { "http:": "80", "https:": "443" };

/** Canonical form for de-duplication. */
export function normalizeUrl(input) {
	const u = new URL(input);
	u.hash = "";
	if (u.port === DEFAULT_PORT[u.protocol] || u.port) u.port = "";
	const params = [...u.searchParams.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	u.search = "";
	for (const [k, v] of params) u.searchParams.append(k, v);
	let s = u.toString();
	if (u.pathname.length > 1 && u.pathname.endsWith("/")) s = s.replace(/\/(\?|$)/, "$1");
	return s;
}
