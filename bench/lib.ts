/**
 * Minimal benchmark harness: auto-calibrated batches, per-sample setup,
 * median/p95 reporting and optional JSON output. No dependencies.
 */
import { performance } from "node:perf_hooks";

export interface Case<S = void> {
	name: string;
	/** Runs before every sample, outside the timed region. Forces batch size 1. */
	before?: () => S | Promise<S>;
	fn: (state: S) => unknown | Promise<unknown>;
	/** Runs after every sample, outside the timed region. */
	after?: (state: S) => unknown | Promise<unknown>;
	/** Override sample count bounds for slow cases. */
	minSamples?: number;
	maxSamples?: number;
}

export interface Stats {
	group: string;
	name: string;
	samples: number;
	batch: number;
	meanMs: number;
	medianMs: number;
	p95Ms: number;
	minMs: number;
	opsPerSec: number;
}

export interface Options {
	/** Target wall time per case in ms. */
	timeMs: number;
	filter?: RegExp;
}

const isPromise = (v: unknown): v is Promise<unknown> => !!v && typeof (v as Promise<unknown>).then === "function";

async function call<S>(c: Case<S>, s: S): Promise<void> {
	const r = c.fn(s);
	if (isPromise(r)) await r;
}

/** Pick a batch size so that one timed sample takes at least ~1ms (timer resolution). */
async function calibrate(c: Case<unknown>): Promise<number> {
	if (c.before) return 1;
	let batch = 1;
	for (;;) {
		const t0 = performance.now();
		for (let i = 0; i < batch; i++) await call(c, undefined);
		const dt = performance.now() - t0;
		if (dt >= 1 || batch >= 1 << 20) return batch;
		batch *= dt < 0.1 ? 10 : 2;
	}
}

export async function measure<S>(group: string, c: Case<S>, opts: Options): Promise<Stats> {
	const cc = c as Case<unknown>;
	const batch = await calibrate(cc);
	const minSamples = c.minSamples ?? 5;
	const maxSamples = c.maxSamples ?? 200;
	const times: number[] = [];
	const deadline = performance.now() + opts.timeMs;
	// Warmup: one untimed sample.
	{
		const s = await cc.before?.();
		await call(cc, s);
		await cc.after?.(s);
	}
	while (times.length < minSamples || (times.length < maxSamples && performance.now() < deadline)) {
		const s = await cc.before?.();
		const t0 = performance.now();
		for (let i = 0; i < batch; i++) await call(cc, s);
		times.push((performance.now() - t0) / batch);
		await cc.after?.(s);
	}
	times.sort((a, b) => a - b);
	const mean = times.reduce((a, b) => a + b, 0) / times.length;
	const q = (p: number) => times[Math.min(times.length - 1, Math.floor(p * times.length))];
	return {
		group,
		name: c.name,
		samples: times.length,
		batch,
		meanMs: mean,
		medianMs: q(0.5),
		p95Ms: q(0.95),
		minMs: times[0],
		opsPerSec: 1000 / q(0.5),
	};
}

export interface Suite {
	group: string;
	/** Return the cases; may do expensive one-time setup. */
	cases: (quick: boolean) => Promise<Case<any>[]> | Case<any>[];
	/** One-time teardown after all cases ran. */
	teardown?: () => Promise<void> | void;
	/** Reason to skip the whole suite, if any. */
	skip?: () => string | undefined;
}

export function fmtMs(ms: number): string {
	if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
	if (ms >= 1) return `${ms.toFixed(2)} ms`;
	if (ms >= 0.001) return `${(ms * 1000).toFixed(2)} µs`;
	return `${(ms * 1e6).toFixed(0)} ns`;
}

export function fmtOps(n: number): string {
	if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M/s`;
	if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k/s`;
	return `${n.toFixed(n < 10 ? 2 : 0)}/s`;
}
