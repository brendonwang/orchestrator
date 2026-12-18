/**
 * Shared scorer for hidden checks. Each criterion is [name, fn(repo)]; a throw
 * (or rejected promise) fails it. Prints one JSON line on stdout for the runner
 * ({criteria:[{name,pass,error?}]}) and exits non-zero unless all pass.
 */
export async function score(repo, criteria) {
	const out = [];
	for (const [name, fn] of criteria) {
		try {
			await fn(repo);
			out.push({ name, pass: true });
		} catch (err) {
			out.push({ name, pass: false, error: String(err?.message ?? err).split("\n")[0].slice(0, 240) });
		}
	}
	console.log(JSON.stringify({ criteria: out }));
	const failed = out.filter((c) => !c.pass);
	for (const f of failed) console.error(`FAIL ${f.name}: ${f.error}`);
	process.exit(failed.length ? 1 : 0);
}
