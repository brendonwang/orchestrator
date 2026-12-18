/** Parse CSV text into an array of string arrays (RFC 4180-ish). */
export function parseCsv(text) {
	return text
		.split(/\r?\n/)
		.filter((line) => line.length)
		.map((line) => line.split(","));
}
