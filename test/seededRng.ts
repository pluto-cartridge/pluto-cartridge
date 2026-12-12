/** mulberry32: a small deterministic PRNG so every property-test failure names a reproducible seed. */
export function rng(seed: number) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (max: number) => Math.floor(next() * max);
	const bool = (p = 0.5) => next() < p;
	const pick = <T>(items: readonly T[]): T => items[int(items.length)];
	return { next, int, bool, pick };
}

export type Rng = ReturnType<typeof rng>;
