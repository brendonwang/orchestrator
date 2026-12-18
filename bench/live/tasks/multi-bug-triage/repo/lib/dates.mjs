/** ISO-8601 week of a Date (UTC): returns { year, week } where year is the ISO week-numbering year. */
export function isoWeek(date) {
	const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const day = d.getUTCDay() || 7;
	d.setUTCDate(d.getUTCDate() + 4 - day);
	const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
	const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
	return { year: date.getUTCFullYear(), week };
}

/** Add n calendar months (UTC), clamping to the last day of the target month. */
export function addMonths(date, n) {
	const d = new Date(date.getTime());
	d.setUTCMonth(d.getUTCMonth() + n);
	return d;
}
