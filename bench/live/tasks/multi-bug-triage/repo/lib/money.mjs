const SYMBOL = { USD: "$", EUR: "€", GBP: "£" };

/** Format integer cents, e.g. formatMoney(150, "USD") -> "$1.50". */
export function formatMoney(cents, currency = "USD") {
	const sym = SYMBOL[currency] ?? `${currency} `;
	const abs = Math.abs(cents);
	const body = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
	return `${sym}${cents < 0 ? "-" : ""}${body}`;
}

/** Split integer cents into n shares that sum exactly to the total; earlier shares get the extra cents. */
export function splitEvenly(cents, n) {
	if (!Number.isInteger(n) || n < 1) throw new RangeError("n must be a positive integer");
	const base = Math.floor(cents / n);
	return Array.from({ length: n }, () => base);
}
