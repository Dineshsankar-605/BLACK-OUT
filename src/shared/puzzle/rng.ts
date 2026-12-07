/** Deterministic seeded PRNG (Mulberry32) plus helpers. No `Math.random`. */

export type Rng = {
  /** Uniform float in `[0, 1)`. */
  next: () => number;
  /** Uniform integer in `[0, maxExclusive)`. */
  nextInt: (maxExclusive: number) => number;
};

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    nextInt: (maxExclusive: number): number =>
      Math.floor(next() * maxExclusive),
  };
}

/** Derives a well-mixed sub-seed from `(seed, salt)`. Deterministic. */
export function deriveSeed(seed: number, salt: number): number {
  let h = ((seed >>> 0) ^ Math.imul((salt >>> 0) + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Returns a new array with the items in a seeded random order. Input is not mutated. */
export function seededShuffle<T>(items: readonly T[], rng: Rng): T[] {
  const pool = [...items];
  const result: T[] = [];
  while (pool.length > 0) {
    pool.splice(rng.nextInt(pool.length), 1).forEach((item) => {
      result.push(item);
    });
  }
  return result;
}
