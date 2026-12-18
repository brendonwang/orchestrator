const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Call fn(attempt) until it resolves. `retries` is the number of retries after the first attempt.
 * Delay before retry k (k = 1, 2, ...) is baseMs * 2^(k-1). Rethrows the last error.
 */
export async function retry(fn, { retries = 3, baseMs = 100, sleep = realSleep } = {}) {
	let last;
	for (let attempt = 1; attempt <= retries; attempt++) {
		try {
			return await fn(attempt);
		} catch (err) {
			last = err;
			if (attempt < retries) await sleep(baseMs * attempt ** 2);
		}
	}
	throw last;
}
