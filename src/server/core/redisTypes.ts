/**
 * The exact subset of the Devvit Web `redis` client (`@devvit/web/server`,
 * @devvit/redis 0.15.4) that BLACKOUT uses. The live `redis` object is
 * assigned to this type in `routes/api.ts`, so the compiler proves the
 * signatures match; tests supply a strict in-memory implementation.
 *
 * Atomic primitives used:
 * - `hSetNX`: set a hash field only if absent (1 = set, 0 = already present).
 * - `zAdd`: upsert a sorted-set member.
 */
export type SortedSetMember = {
  member: string;
  score: number;
};

export type BlackoutRedis = {
  get(key: string): Promise<string | undefined>;
  hGet(key: string, field: string): Promise<string | undefined>;
  hSetNX(key: string, field: string, value: string): Promise<number>;
  hMGet(key: string, fields: string[]): Promise<(string | null)[]>;
  zAdd(key: string, ...members: SortedSetMember[]): Promise<number>;
  /** Inclusive rank range; ascending score (lowest first) unless `reverse`. */
  zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: { by: 'rank'; reverse?: boolean }
  ): Promise<SortedSetMember[]>;
  /** 0-based ascending rank, or undefined when the member is absent. */
  zRank(key: string, member: string): Promise<number | undefined>;
  zScore(key: string, member: string): Promise<number | undefined>;
  zCard(key: string): Promise<number>;
  /** Atomically adds `value` to an integer string key (created at 0) and returns the result. */
  incrBy(key: string, value: number): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
};
