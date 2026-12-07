import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  areAdjacent,
  buildFakeBoard,
  colOf,
  getPuzzleForUtcDate,
  resolveActiveCandidate,
  rowOf,
  solvePuzzle,
} from '../../shared/puzzle';
import type { BankedPuzzle, SpoofCandidate } from '../../shared/puzzle';
import { createApi } from '../routes/api';
import { createCompetitionService, parseCompletionRecord } from './competitionService';
import type { Viewer } from './competitionService';
import {
  RETENTION_SECONDS,
  completionsKey,
  SABOTEUR_SELECTION_FIELD,
  leaderboardKey,
  saboteurKey,
  startsKey,
} from './keys';
import type { BlackoutRedis, SortedSetMember } from './redisTypes';
import { getNextUtcDate, getPreviousUtcDate, toUtcDateString } from './time';

// ---------------------------------------------------------------------------
// Strict in-memory Redis. Implements ONLY the BlackoutRedis subset, enforces
// key types, and yields before every command so concurrent callers interleave.
// ---------------------------------------------------------------------------

type Entry =
  | { kind: 'string'; value: string }
  | { kind: 'hash'; value: Map<string, string> }
  | { kind: 'zset'; value: Map<string, number> };

class StrictMemoryRedis implements BlackoutRedis {
  private readonly data = new Map<string, Entry>();
  private readonly ttls = new Map<string, number>();

  private async tick(): Promise<void> {
    await Promise.resolve();
  }

  private hash(key: string, create: boolean): Map<string, string> | undefined {
    const entry = this.data.get(key);
    if (entry === undefined) {
      if (!create) return undefined;
      const value = new Map<string, string>();
      this.data.set(key, { kind: 'hash', value });
      return value;
    }
    if (entry.kind !== 'hash') throw new Error(`WRONGTYPE ${key}`);
    return entry.value;
  }

  private zset(key: string, create: boolean): Map<string, number> | undefined {
    const entry = this.data.get(key);
    if (entry === undefined) {
      if (!create) return undefined;
      const value = new Map<string, number>();
      this.data.set(key, { kind: 'zset', value });
      return value;
    }
    if (entry.kind !== 'zset') throw new Error(`WRONGTYPE ${key}`);
    return entry.value;
  }

  private sorted(key: string): SortedSetMember[] {
    const set = this.zset(key, false);
    if (set === undefined) return [];
    return [...set.entries()]
      .map(([member, score]) => ({ member, score }))
      .sort((a, b) => a.score - b.score || (a.member < b.member ? -1 : a.member > b.member ? 1 : 0));
  }

  async get(key: string): Promise<string | undefined> {
    await this.tick();
    const entry = this.data.get(key);
    if (entry === undefined) return undefined;
    if (entry.kind !== 'string') throw new Error(`WRONGTYPE ${key}`);
    return entry.value;
  }

  async hGet(key: string, field: string): Promise<string | undefined> {
    await this.tick();
    return this.hash(key, false)?.get(field);
  }

  async hSetNX(key: string, field: string, value: string): Promise<number> {
    await this.tick();
    const hash = this.hash(key, true);
    if (hash === undefined || hash.has(field)) return 0;
    hash.set(field, value);
    return 1;
  }

  async hMGet(key: string, fields: string[]): Promise<(string | null)[]> {
    await this.tick();
    const hash = this.hash(key, false);
    return fields.map((field) => hash?.get(field) ?? null);
  }

  async zAdd(key: string, ...members: SortedSetMember[]): Promise<number> {
    await this.tick();
    if (members.length === 0) throw new Error('ZADD needs at least one member');
    const set = this.zset(key, true);
    if (set === undefined) throw new Error('unreachable');
    let added = 0;
    for (const { member, score } of members) {
      if (member === '' || !Number.isFinite(score)) throw new Error(`Bad ZADD member ${member}/${score}`);
      if (!set.has(member)) added++;
      set.set(member, score);
    }
    return added;
  }

  async zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: { by: 'rank'; reverse?: boolean }
  ): Promise<SortedSetMember[]> {
    await this.tick();
    if (options !== undefined && options.by !== 'rank') throw new Error('Only rank ranges are used');
    const all = this.sorted(key);
    const ordered = options?.reverse ? [...all].reverse() : all;
    const norm = (n: number): number => (n < 0 ? ordered.length + n : n);
    const from = Math.max(0, norm(Number(start)));
    const to = Math.min(ordered.length - 1, norm(Number(stop)));
    return from > to ? [] : ordered.slice(from, to + 1);
  }

  async zRank(key: string, member: string): Promise<number | undefined> {
    await this.tick();
    const index = this.sorted(key).findIndex((row) => row.member === member);
    return index === -1 ? undefined : index;
  }

  async zScore(key: string, member: string): Promise<number | undefined> {
    await this.tick();
    return this.zset(key, false)?.get(member);
  }

  async zCard(key: string): Promise<number> {
    await this.tick();
    return this.zset(key, false)?.size ?? 0;
  }

  async incrBy(key: string, value: number): Promise<number> {
    await this.tick();
    if (!Number.isInteger(value)) throw new Error('ERR value is not an integer');
    const entry = this.data.get(key);
    if (entry !== undefined && entry.kind !== 'string') throw new Error(`WRONGTYPE ${key}`);
    const current = entry === undefined ? 0 : Number(entry.value);
    if (!Number.isInteger(current)) throw new Error('ERR value is not an integer or out of range');
    const next = current + value;
    this.data.set(key, { kind: 'string', value: String(next) });
    return next;
  }

  async expire(key: string, seconds: number): Promise<void> {
    await this.tick();
    if (!Number.isInteger(seconds) || seconds <= 0) throw new Error(`Bad TTL ${seconds}`);
    if (this.data.has(key)) this.ttls.set(key, seconds);
  }

  // ----- test-only inspection helpers (not part of BlackoutRedis) -----
  seedString(key: string, value: string): void {
    this.data.set(key, { kind: 'string', value });
  }
  ttlOf(key: string): number | undefined {
    return this.ttls.get(key);
  }
  hashSize(key: string): number {
    return this.hash(key, false)?.size ?? 0;
  }
  hashValue(key: string, field: string): string | undefined {
    return this.hash(key, false)?.get(field);
  }
  zsetEntries(key: string): SortedSetMember[] {
    return this.sorted(key);
  }
  hasKey(key: string): boolean {
    return this.data.has(key);
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const DAY_ONE = '2026-12-06';
const NOON = Date.UTC(2026, 11, 6, 12, 0, 0);

type Identity = { userId: string | undefined; username: string | undefined };

function createHarness(startMs: number = NOON, step = 0) {
  const redis = new StrictMemoryRedis();
  const clock = { ms: startMs };
  const now = (): number => {
    const value = clock.ms;
    clock.ms += step;
    return value;
  };
  const service = createCompetitionService({ redis, now });
  const identity: Identity = { userId: undefined, username: undefined };
  const app = new Hono().route(
    '/api',
    createApi({
      redis,
      now,
      getUserId: () => identity.userId,
      getUsername: async () => identity.username,
    })
  );
  return { redis, clock, service, identity, app };
}

function viewer(userId: string, username = `name-${userId}`): Viewer {
  return { userId, username };
}

function loginAs(identity: Identity, userId: string | undefined, username?: string): void {
  identity.userId = userId;
  identity.username = username;
}

function solutionFor(banked: BankedPuzzle): number[] {
  const result = solvePuzzle(banked.basePuzzle, { maxSolutions: 2, maxNodes: 500_000 });
  const solution = result.solutions[0];
  if (result.solutionCount !== 1 || result.capped || solution === undefined) {
    throw new Error(`${banked.id} is not uniquely solvable`);
  }
  return solution;
}

function activeCandidate(banked: BankedPuzzle): SpoofCandidate {
  return resolveActiveCandidate(banked, null);
}

function firstOther(routes: readonly number[][], solution: readonly number[]): number[] {
  const other = routes.find((route) => route.join(',') !== solution.join(','));
  if (other === undefined) throw new Error('Expected a second route');
  return other;
}

/** Fully adjacent route that crosses a blocked edge (solve with blocked edges removed). */
function blockedEdgeRoute(banked: BankedPuzzle, solution: readonly number[]): number[] {
  const relaxed = { ...banked.basePuzzle, blockedEdges: [] };
  return firstOther(solvePuzzle(relaxed, { maxSolutions: 10 }).solutions, solution);
}

/** Fully adjacent route avoiding blocked edges whose checkpoints are visited out of order. */
function wrongOrderRoute(banked: BankedPuzzle, solution: readonly number[]): number[] {
  const relaxed = { ...banked.basePuzzle, checkpoints: [] };
  return firstOther(solvePuzzle(relaxed, { maxSolutions: 10 }).solutions, solution);
}

/** A route that visits the decoy cell in the spoofed checkpoint's slot. */
function fakeSlotRoute(banked: BankedPuzzle, candidate: SpoofCandidate): number[] {
  const fakeBoard = buildFakeBoard(banked.basePuzzle, candidate);
  if (fakeBoard === undefined) throw new Error('missing fake board');
  // The forced-fake board itself has no solution (that is the point of the spoof), so relax
  // it until a route exists: first without blocked edges, then with only the decoy checkpoint.
  const relaxations = [
    { ...fakeBoard, blockedEdges: [] },
    { ...fakeBoard, blockedEdges: [], checkpoints: [{ number: 1, cell: candidate.fakeCell }] },
  ];
  for (const relaxed of relaxations) {
    const route = solvePuzzle(relaxed, { maxSolutions: 1 }).solutions[0];
    if (route !== undefined && route.includes(candidate.fakeCell)) return route;
  }
  throw new Error('no relaxed decoy route found');
}

/** Same route but a diagonal step: swap two cells that sit on a corner of the route. */
function diagonalRoute(solution: readonly number[]): number[] {
  for (let i = 0; i <= 32; i++) {
    const a = solution[i];
    const b = solution[i + 1];
    const c = solution[i + 2];
    if (a === undefined || b === undefined || c === undefined) continue;
    if (Math.abs(rowOf(a) - rowOf(c)) === 1 && Math.abs(colOf(a) - colOf(c)) === 1) {
      return [...solution.slice(0, i + 1), c, b, ...solution.slice(i + 3)];
    }
  }
  throw new Error('No corner found');
}

function revisitRoute(solution: readonly number[]): number[] {
  const route = [...solution];
  route[10] = route[9] ?? 0;
  return route;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const value: unknown = await res.json();
  if (typeof value !== 'object' || value === null) throw new Error('Expected a JSON object');
  return Object.fromEntries(Object.entries(value));
}

function postJson(app: Hono, path: string, body?: unknown, raw?: string): Response | Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ?? JSON.stringify(body ?? {}),
  });
}

// Matches decoy internals and any real candidate id value (e.g. "GRID-04-N2-C3").
// The field name `selectedCandidateId` is allowed: it is null for non-champions.
const LEAK_PATTERN = /fakeCell|genuineCell|isFake|isGenuine|solution|GRID-\d+-N\d+-C\d+/i;

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('time helpers', () => {
  it('formats UTC dates from timestamps', () => {
    expect(toUtcDateString(Date.UTC(2026, 11, 6, 23, 59, 59, 999))).toBe('2026-12-06');
    expect(toUtcDateString(Date.UTC(2026, 11, 7, 0, 0, 0, 0))).toBe('2026-12-07');
    expect(toUtcDateString(0)).toBe('1970-01-01');
  });

  it('moves to previous and next dates across month, year, and leap-day boundaries', () => {
    expect(getNextUtcDate('2026-12-31')).toBe('2027-01-01');
    expect(getPreviousUtcDate('2027-01-01')).toBe('2026-12-31');
    expect(getNextUtcDate('2028-02-28')).toBe('2028-02-29');
    expect(getNextUtcDate('2028-02-29')).toBe('2028-03-01');
    expect(getPreviousUtcDate('2028-03-01')).toBe('2028-02-29');
    expect(getNextUtcDate(getPreviousUtcDate('2026-12-06'))).toBe('2026-12-06');
  });

  it('rejects invalid input', () => {
    expect(() => toUtcDateString(Number.NaN)).toThrow(RangeError);
    expect(() => toUtcDateString(Date.UTC(10000, 0, 1))).toThrow(RangeError);
    expect(() => getNextUtcDate('2026-02-30')).toThrow(RangeError);
    expect(() => getPreviousUtcDate('nope')).toThrow(RangeError);
  });
});

describe('redis keys', () => {
  it('are namespaced by UTC date', () => {
    expect(startsKey(DAY_ONE)).toBe('blackout:v1:2026-12-06:starts');
    expect(completionsKey(DAY_ONE)).toBe('blackout:v1:2026-12-06:completions');
    expect(leaderboardKey(DAY_ONE)).toBe('blackout:v1:2026-12-06:lb');
    expect(saboteurKey(DAY_ONE)).toBe('blackout:v1:2026-12-06:saboteur');
    expect(RETENTION_SECONDS).toBe(1_209_600);
  });
});

describe('parseCompletionRecord', () => {
  it('accepts a valid record and rejects malformed ones', () => {
    const record = { startedAtMs: 1, completedAtMs: 2, elapsedMs: 1, username: 'a' };
    expect(parseCompletionRecord(JSON.stringify(record))).toEqual(record);
    expect(parseCompletionRecord(undefined)).toBeUndefined();
    expect(parseCompletionRecord(null)).toBeUndefined();
    expect(parseCompletionRecord('{not json')).toBeUndefined();
    expect(parseCompletionRecord('42')).toBeUndefined();
    expect(parseCompletionRecord(JSON.stringify({ ...record, elapsedMs: 'x' }))).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Service (direct)
// ---------------------------------------------------------------------------

describe('competitionService: getDailyState', () => {
  it('serves an unauthenticated viewer the public puzzle with no player state', async () => {
    const { service } = createHarness();
    const state = await service.getDailyState(null);
    expect(state.utcDate).toBe(DAY_ONE);
    expect(state.serverNowMs).toBe(NOON);
    expect(state.authenticated).toBe(false);
    expect(state.username).toBeNull();
    expect(state.player).toBeNull();
    expect(state.leaderboard).toEqual([]);
    expect(state.totalSolvers).toBe(0);
    expect(state.puzzle.puzzleId).toBe(getPuzzleForUtcDate(DAY_ONE).id);
    expect(state.puzzle.gridSize).toBe(6);
    expect(state.puzzle.checkpoints).toHaveLength(5);
  });

  it('never leaks decoy flags, candidate ids, or solutions', async () => {
    const { service } = createHarness();
    const state = await service.getDailyState(viewer('t2_a'));
    expect(JSON.stringify(state)).not.toMatch(LEAK_PATTERN);
    expect(Object.keys(state.puzzle).sort()).toEqual(
      ['blockedEdges', 'checkpoints', 'end', 'gridSize', 'puzzleId', 'start', 'utcDate']
    );
  });

  it('uses the Saboteur-selected candidate when stored, otherwise the verified fallback', async () => {
    const banked = getPuzzleForUtcDate(DAY_ONE);
    const other = banked.candidates.find((c) => c.candidateId !== banked.defaultCandidateId);
    if (other === undefined) throw new Error('need a second candidate');
    const fallback = activeCandidate(banked);
    const has = (cp: readonly { number: number; cell: number }[], c: SpoofCandidate): boolean =>
      cp.some((x) => x.number === c.spoofedNumber && x.cell === c.fakeCell);

    // The selection is the JSON record stored in hash field `selection`.
    const record = (candidateId: string, targetUtcDate = DAY_ONE): string =>
      JSON.stringify({
        candidateId,
        selectedByUserId: 't2_champ',
        selectedByUsername: 'champ',
        selectedAtMs: NOON - 1,
        targetUtcDate,
      });

    const selected = createHarness();
    await selected.redis.hSetNX(saboteurKey(DAY_ONE), SABOTEUR_SELECTION_FIELD, record(other.candidateId));
    const withOther = await selected.service.getDailyState(null);
    expect(has(withOther.puzzle.checkpoints, other)).toBe(true);
    expect(has(withOther.puzzle.checkpoints, fallback)).toBe(false);
    expect(withOther.sabotageAttribution).toEqual({ mode: 'CHAMPION', saboteurUsername: 'champ' });

    const unusable = [
      'tampered',
      '',
      '__proto__',
      '{"candidateId":',
      record('not-a-real-candidate'),
      record(other.candidateId, '2026-12-05'),
    ];
    for (const bad of unusable) {
      const h = createHarness();
      await h.redis.hSetNX(saboteurKey(DAY_ONE), SABOTEUR_SELECTION_FIELD, bad);
      const state = await h.service.getDailyState(null);
      expect(has(state.puzzle.checkpoints, fallback)).toBe(true);
      expect(has(state.puzzle.checkpoints, other)).toBe(false);
      expect(state.sabotageAttribution).toEqual({ mode: 'FALLBACK', saboteurUsername: null });
    }
  });

  it('reflects start and completion for the authenticated player', async () => {
    const { service, clock } = createHarness();
    const banked = getPuzzleForUtcDate(DAY_ONE);
    const before = await service.getDailyState(viewer('t2_a', 'alice'));
    expect(before.authenticated).toBe(true);
    expect(before.username).toBe('alice');
    expect(before.player).toEqual({ startedAtMs: null, completed: false, elapsedMs: null, completedAtMs: null, rank: null });

    await service.startRun(viewer('t2_a', 'alice'));
    clock.ms += 12_345;
    await service.submitRoute(viewer('t2_a', 'alice'), { path: solutionFor(banked) });
    const after = await service.getDailyState(viewer('t2_a', 'alice'));
    expect(after.player).toEqual({
      startedAtMs: NOON,
      completed: true,
      elapsedMs: 12_345,
      completedAtMs: NOON + 12_345,
      rank: 1,
    });
    expect(after.totalSolvers).toBe(1);
  });
});

describe('competitionService: startRun', () => {
  it('is idempotent: restarting never resets startedAtMs', async () => {
    const { service, clock, redis } = createHarness();
    const first = await service.startRun(viewer('t2_a'));
    expect(first).toEqual({ status: 'ok', utcDate: DAY_ONE, startedAtMs: NOON, alreadyStarted: false, serverNowMs: NOON });

    clock.ms = NOON + 60_000;
    const second = await service.startRun(viewer('t2_a'));
    expect(second.alreadyStarted).toBe(true);
    expect(second.startedAtMs).toBe(NOON);
    expect(second.serverNowMs).toBe(NOON + 60_000);

    const state = await service.getDailyState(viewer('t2_a'));
    expect(state.player?.startedAtMs).toBe(NOON);
    expect(redis.hashSize(startsKey(DAY_ONE))).toBe(1);
    expect(redis.ttlOf(startsKey(DAY_ONE))).toBe(1_209_600);
  });

  it('keeps one start per player under concurrent calls', async () => {
    const { service, redis } = createHarness(NOON, 7);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => service.startRun(viewer('t2_a')))
    );
    expect(results.filter((r) => !r.alreadyStarted)).toHaveLength(1);
    expect(new Set(results.map((r) => r.startedAtMs)).size).toBe(1);
    expect(redis.hashSize(startsKey(DAY_ONE))).toBe(1);
  });

  it('tracks players independently', async () => {
    const { service, clock } = createHarness();
    await service.startRun(viewer('t2_a'));
    clock.ms += 5_000;
    const b = await service.startRun(viewer('t2_b'));
    expect(b.alreadyStarted).toBe(false);
    expect(b.startedAtMs).toBe(NOON + 5_000);
  });
});

describe('competitionService: submitRoute', () => {
  const banked = getPuzzleForUtcDate(DAY_ONE);
  const solution = solutionFor(banked);

  it('rejects a submission when the run was never started', async () => {
    const { service, redis } = createHarness();
    const result = await service.submitRoute(viewer('t2_a'), { path: solution });
    expect(result).toMatchObject({ ok: false, httpStatus: 400, body: { status: 'error', code: 'NOT_STARTED' } });
    expect(redis.hasKey(leaderboardKey(DAY_ONE))).toBe(false);
    expect(redis.hasKey(completionsKey(DAY_ONE))).toBe(false);
  });

  it('rejects every kind of invalid route and leaves the leaderboard and completion untouched', async () => {
    const { service, redis } = createHarness();
    const player = viewer('t2_a');
    await service.startRun(player);

    const candidate = activeCandidate(banked);
    const cases: { name: string; path: number[]; reason: string }[] = [
      { name: 'partial', path: solution.slice(0, 35), reason: 'WRONG_LENGTH' },
      { name: 'too long', path: [...solution, 0], reason: 'WRONG_LENGTH' },
      { name: 'diagonal', path: diagonalRoute(solution), reason: 'NOT_ADJACENT' },
      { name: 'revisit', path: revisitRoute(solution), reason: 'DUPLICATE_CELL' },
      { name: 'blocked edge', path: blockedEdgeRoute(banked, solution), reason: 'BLOCKED_EDGE' },
      { name: 'wrong checkpoint order', path: wrongOrderRoute(banked, solution), reason: 'CHECKPOINT_ORDER' },
      { name: 'out of bounds', path: [...solution.slice(0, 35), 99], reason: 'OUT_OF_BOUNDS' },
    ];
    for (const { name, path, reason } of cases) {
      const result = await service.submitRoute(player, { path });
      expect(result.ok, name).toBe(false);
      if (!result.ok) {
        expect(result.httpStatus, name).toBe(400);
        expect(result.body, name).toMatchObject({ status: 'error', code: 'INVALID_ROUTE', reason });
      }
    }

    // Using the decoy node in place of the genuine checkpoint is also rejected.
    const fake = await service.submitRoute(player, { path: fakeSlotRoute(banked, candidate) });
    expect(fake.ok).toBe(false);
    if (!fake.ok) expect(fake.body).toMatchObject({ code: 'INVALID_ROUTE' });

    expect(redis.hasKey(leaderboardKey(DAY_ONE))).toBe(false);
    expect(redis.hasKey(completionsKey(DAY_ONE))).toBe(false);
    const state = await service.getDailyState(player);
    expect(state.player?.completed).toBe(false);
    expect(state.player?.startedAtMs).toBe(NOON);
    expect(state.totalSolvers).toBe(0);

    // The timer was not stopped: a valid route still completes afterwards.
    const ok = await service.submitRoute(player, { path: solution });
    expect(ok.ok).toBe(true);
  });

  it('computes elapsed time only from the server start and clock, and applies the 14-day TTL', async () => {
    const { service, clock, redis } = createHarness();
    const player = viewer('t2_a', 'alice');
    await service.startRun(player);
    clock.ms = NOON + 41_250;
    const result = await service.submitRoute(player, { path: solution });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toMatchObject({
      status: 'completed',
      utcDate: DAY_ONE,
      elapsedMs: 41_250,
      completedAtMs: NOON + 41_250,
      rank: 1,
      totalSolvers: 1,
    });
    expect(result.body.leaderboard).toEqual([{ rank: 1, username: 'alice', elapsedMs: 41_250, isCurrentUser: true }]);
    for (const key of [startsKey(DAY_ONE), completionsKey(DAY_ONE), leaderboardKey(DAY_ONE)]) {
      expect(redis.ttlOf(key), key).toBe(1_209_600);
    }
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toEqual([{ member: 't2_a', score: 41_250 }]);
  });

  it('never reports a zero elapsed time', async () => {
    const { service } = createHarness();
    const player = viewer('t2_a');
    await service.startRun(player);
    const result = await service.submitRoute(player, { path: solution });
    expect(result.ok && result.body.elapsedMs).toBe(1);
  });

  it('keeps the first official record on a repeated submit', async () => {
    const { service, clock, redis } = createHarness();
    const player = viewer('t2_a');
    await service.startRun(player);
    clock.ms = NOON + 20_000;
    const first = await service.submitRoute(player, { path: solution });
    clock.ms = NOON + 90_000;
    const second = await service.submitRoute(player, { path: solution });
    expect(first.ok && first.body.status).toBe('completed');
    expect(second.ok && second.body.status).toBe('already_completed');
    if (first.ok && second.ok) {
      expect(second.body.elapsedMs).toBe(20_000);
      expect(second.body.completedAtMs).toBe(first.body.completedAtMs);
      expect(second.body.rank).toBe(1);
      expect(second.body.totalSolvers).toBe(1);
    }
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toEqual([{ member: 't2_a', score: 20_000 }]);
  });

  it('records exactly one completion under concurrent submits', async () => {
    for (const parallel of [2, 5]) {
      const { service, redis } = createHarness(NOON, 11);
      const player = viewer('t2_a');
      await service.startRun(player);
      const results = await Promise.all(
        Array.from({ length: parallel }, () => service.submitRoute(player, { path: solution }))
      );
      const bodies = results.flatMap((r) => (r.ok ? [r.body] : []));
      expect(bodies).toHaveLength(parallel);
      expect(bodies.filter((b) => b.status === 'completed')).toHaveLength(1);
      expect(bodies.filter((b) => b.status === 'already_completed')).toHaveLength(parallel - 1);
      expect(new Set(bodies.map((b) => b.elapsedMs)).size).toBe(1);
      expect(new Set(bodies.map((b) => b.completedAtMs)).size).toBe(1);
      expect(bodies.every((b) => b.totalSolvers === 1 && b.rank === 1)).toBe(true);
      expect(redis.hashSize(completionsKey(DAY_ONE))).toBe(1);
      expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toHaveLength(1);
    }
  });

  it('repairs a missing leaderboard entry from the official record (crash between claim and write)', async () => {
    const { service, redis, clock } = createHarness();
    const player = viewer('t2_a');
    await service.startRun(player);
    clock.ms = NOON + 8_000;
    // Simulate a request that claimed the completion but died before zAdd.
    await redis.hSetNX(
      completionsKey(DAY_ONE),
      't2_a',
      JSON.stringify({ startedAtMs: NOON, completedAtMs: NOON + 3_000, elapsedMs: 3_000, username: 'name-t2_a' })
    );
    expect(redis.hasKey(leaderboardKey(DAY_ONE))).toBe(false);
    const result = await service.submitRoute(player, { path: solution });
    expect(result.ok && result.body.status).toBe('already_completed');
    expect(result.ok && result.body.elapsedMs).toBe(3_000);
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toEqual([{ member: 't2_a', score: 3_000 }]);
  });

  it('ranks multiple players fastest-first with accurate ranks and current-user flags', async () => {
    const { service, clock } = createHarness();
    const players = [
      { id: 't2_slow', name: 'slow', elapsed: 30_000 },
      { id: 't2_fast', name: 'fast', elapsed: 10_000 },
      { id: 't2_mid', name: 'mid', elapsed: 20_000 },
    ];
    for (const p of players) await service.startRun(viewer(p.id, p.name));
    for (const p of players) {
      clock.ms = NOON + p.elapsed;
      const r = await service.submitRoute(viewer(p.id, p.name), { path: solution });
      expect(r.ok).toBe(true);
    }
    // Final standings, whatever order the submissions arrived in.
    const finalRanks: Record<string, number | null | undefined> = {};
    for (const p of players) {
      finalRanks[p.id] = (await service.getDailyState(viewer(p.id, p.name))).player?.rank;
    }
    expect(finalRanks).toEqual({ t2_fast: 1, t2_mid: 2, t2_slow: 3 });

    const state = await service.getDailyState(viewer('t2_mid', 'mid'));
    expect(state.totalSolvers).toBe(3);
    expect(state.leaderboard).toEqual([
      { rank: 1, username: 'fast', elapsedMs: 10_000, isCurrentUser: false },
      { rank: 2, username: 'mid', elapsedMs: 20_000, isCurrentUser: true },
      { rank: 3, username: 'slow', elapsedMs: 30_000, isCurrentUser: false },
    ]);
    expect(state.player?.rank).toBe(2);
    expect(JSON.stringify(state)).not.toContain('t2_');
  });

  it('orders equal times deterministically with distinct, consistent ranks', async () => {
    const { service, clock } = createHarness();
    for (const id of ['t2_b', 't2_a', 't2_c']) await service.startRun(viewer(id, id));
    clock.ms = NOON + 5_000;
    for (const id of ['t2_c', 't2_a', 't2_b']) await service.submitRoute(viewer(id, id), { path: solution });
    const state = await service.getDailyState(viewer('t2_b', 't2_b'));
    expect(state.leaderboard.map((e) => e.username)).toEqual(['t2_a', 't2_b', 't2_c']);
    expect(state.leaderboard.map((e) => e.rank)).toEqual([1, 2, 3]);
    expect(state.player?.rank).toBe(2);
  });

  it('caps the leaderboard at 25 rows but counts every solver', async () => {
    const { service, clock } = createHarness();
    const ids = Array.from({ length: 30 }, (_, i) => `t2_p${String(i).padStart(2, '0')}`);
    for (const id of ids) await service.startRun(viewer(id, id));
    for (const [i, id] of ids.entries()) {
      clock.ms = NOON + 1_000 + i;
      await service.submitRoute(viewer(id, id), { path: solution });
    }
    const state = await service.getDailyState(viewer('t2_p29', 't2_p29'));
    expect(state.totalSolvers).toBe(30);
    expect(state.leaderboard).toHaveLength(25);
    expect(state.leaderboard[0]?.username).toBe('t2_p00');
    expect(state.leaderboard.some((e) => e.isCurrentUser)).toBe(false);
    expect(state.player?.rank).toBe(30);
  });

  it('rolls over at 00:00:00Z: new puzzle and leaderboard, stale submits rejected, history retained', async () => {
    const lastMoment = Date.UTC(2026, 11, 6, 23, 59, 59, 900);
    const { service, clock, redis } = createHarness(lastMoment);
    const player = viewer('t2_a', 'alice');
    await service.startRun(player);
    clock.ms = lastMoment + 50;
    const day1 = await service.submitRoute(player, { path: solution });
    expect(day1.ok && day1.body.status).toBe('completed');

    clock.ms = Date.UTC(2026, 11, 7, 0, 0, 0, 100);
    const next = await service.getDailyState(player);
    expect(next.utcDate).toBe('2026-12-07');
    expect(next.puzzle.puzzleId).not.toBe(getPuzzleForUtcDate(DAY_ONE).id);
    expect(next.puzzle.puzzleId).toBe(getPuzzleForUtcDate('2026-12-07').id);
    expect(next.leaderboard).toEqual([]);
    expect(next.totalSolvers).toBe(0);
    expect(next.player?.startedAtMs).toBeNull();
    expect(next.player?.completed).toBe(false);

    const stale = await service.submitRoute(player, { path: solution, utcDate: DAY_ONE });
    expect(stale).toMatchObject({ ok: false, httpStatus: 409, body: { code: 'DAY_ROLLOVER', currentUtcDate: '2026-12-07' } });
    const notStarted = await service.submitRoute(player, { path: solution });
    expect(notStarted).toMatchObject({ ok: false, httpStatus: 400, body: { code: 'NOT_STARTED' } });

    // Yesterday's data is still there.
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toHaveLength(1);
    expect(redis.hashSize(completionsKey(DAY_ONE))).toBe(1);
    expect(redis.ttlOf(leaderboardKey(DAY_ONE))).toBe(1_209_600);
    expect(redis.hasKey(leaderboardKey('2026-12-07'))).toBe(false);
  });

  it('ignores a client-supplied date that matches today and accepts it', async () => {
    const { service } = createHarness();
    const player = viewer('t2_a');
    await service.startRun(player);
    const result = await service.submitRoute(player, { path: solution, utcDate: DAY_ONE });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// HTTP (Hono createApi)
// ---------------------------------------------------------------------------

describe('HTTP API', () => {
  const banked = getPuzzleForUtcDate(DAY_ONE);
  const solution = solutionFor(banked);

  it('GET /api/state works for an unauthenticated viewer', async () => {
    const { app } = createHarness();
    const res = await app.request('/api/state');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body).toMatchObject({
      utcDate: DAY_ONE,
      authenticated: false,
      username: null,
      player: null,
      leaderboard: [],
      totalSolvers: 0,
    });
    expect(body).toHaveProperty('puzzle.checkpoints');
    expect(JSON.stringify(body)).not.toMatch(LEAK_PATTERN);
  });

  it('GET /api/state for a logged-in user returns player state and the username from the server', async () => {
    const { app, identity } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    const body = await readJson(await app.request('/api/state'));
    expect(body).toMatchObject({
      authenticated: true,
      username: 'alice',
      player: { startedAtMs: null, completed: false, rank: null },
    });
  });

  it('falls back to "operator" when the username lookup yields nothing or fails', async () => {
    const { app, identity } = createHarness();
    loginAs(identity, 't2_a', undefined);
    expect(await readJson(await app.request('/api/state'))).toMatchObject({ username: 'operator' });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = new Hono().route(
      '/api',
      createApi({
        redis: new StrictMemoryRedis(),
        now: () => NOON,
        getUserId: () => 't2_a',
        getUsername: () => Promise.reject(new Error('reddit down')),
      })
    );
    expect(await readJson(await failing.request('/api/state'))).toMatchObject({ username: 'operator' });
  });

  it('POST /api/start and /api/submit return 401 AUTH_REQUIRED when logged out', async () => {
    const { app } = createHarness();
    for (const path of ['/api/start', '/api/submit']) {
      const res = await postJson(app, path, { path: solution });
      expect(res.status, path).toBe(401);
      expect(await readJson(res)).toMatchObject({ status: 'error', code: 'AUTH_REQUIRED' });
    }
  });

  it('POST /api/start is idempotent over HTTP', async () => {
    const { app, identity, clock } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    const first = await readJson(await postJson(app, '/api/start'));
    expect(first).toEqual({ status: 'ok', utcDate: DAY_ONE, startedAtMs: NOON, alreadyStarted: false, serverNowMs: NOON });
    clock.ms = NOON + 30_000;
    const second = await readJson(await postJson(app, '/api/start'));
    expect(second).toMatchObject({ startedAtMs: NOON, alreadyStarted: true, serverNowMs: NOON + 30_000 });
  });

  it('POST /api/submit rejects malformed payloads with 400 INVALID_PAYLOAD', async () => {
    const { app, identity } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    const bad: { name: string; body?: unknown; raw?: string }[] = [
      { name: 'invalid JSON', raw: '{not json' },
      { name: 'empty body', raw: '' },
      { name: 'null', body: null },
      { name: 'array body', body: [1, 2, 3] },
      { name: 'missing path', body: {} },
      { name: 'path not array', body: { path: 'abc' } },
      { name: 'path has string', body: { path: [0, '1', 2] } },
      { name: 'path has float', body: { path: [0, 1.5, 2] } },
      { name: 'path has null', body: { path: [0, null] } },
      { name: 'path too long', body: { path: new Array<number>(1001).fill(0) } },
      { name: 'utcDate not a string', body: { path: solution, utcDate: 20261206 } },
      { name: 'utcDate null', body: { path: solution, utcDate: null } },
    ];
    for (const { name, body, raw } of bad) {
      const res = await postJson(app, '/api/submit', body, raw);
      expect(res.status, name).toBe(400);
      expect(await readJson(res), name).toMatchObject({ status: 'error', code: 'INVALID_PAYLOAD' });
    }
  });

  it('POST /api/submit without starting returns 400 NOT_STARTED', async () => {
    const { app, identity } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    const res = await postJson(app, '/api/submit', { path: solution });
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({ code: 'NOT_STARTED' });
  });

  it('POST /api/submit returns 400 INVALID_ROUTE with reason and message, and changes nothing', async () => {
    const { app, identity, redis } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    await postJson(app, '/api/start');
    const routes: { path: number[]; reason: string }[] = [
      { path: solution.slice(0, 20), reason: 'WRONG_LENGTH' },
      { path: diagonalRoute(solution), reason: 'NOT_ADJACENT' },
      { path: revisitRoute(solution), reason: 'DUPLICATE_CELL' },
      { path: blockedEdgeRoute(banked, solution), reason: 'BLOCKED_EDGE' },
      { path: wrongOrderRoute(banked, solution), reason: 'CHECKPOINT_ORDER' },
      { path: fakeSlotRoute(banked, activeCandidate(banked)), reason: '' },
    ];
    for (const { path, reason } of routes) {
      const res = await postJson(app, '/api/submit', { path });
      expect(res.status).toBe(400);
      const body = await readJson(res);
      expect(body).toMatchObject({ status: 'error', code: 'INVALID_ROUTE' });
      expect(typeof body['reason']).toBe('string');
      expect(typeof body['message']).toBe('string');
      if (reason !== '') expect(body['reason']).toBe(reason);
    }
    expect(redis.hasKey(leaderboardKey(DAY_ONE))).toBe(false);
    expect(redis.hasKey(completionsKey(DAY_ONE))).toBe(false);
    const state = await readJson(await app.request('/api/state'));
    expect(state).toMatchObject({ totalSolvers: 0, player: { completed: false, startedAtMs: NOON } });
  });

  it('completes, reports rank, then answers 200 already_completed with the original record', async () => {
    const { app, identity, clock } = createHarness();
    loginAs(identity, 't2_a', 'alice');
    await postJson(app, '/api/start');
    clock.ms = NOON + 25_000;
    const first = await postJson(app, '/api/submit', { path: solution, utcDate: DAY_ONE });
    expect(first.status).toBe(200);
    expect(await readJson(first)).toMatchObject({
      status: 'completed',
      utcDate: DAY_ONE,
      elapsedMs: 25_000,
      completedAtMs: NOON + 25_000,
      rank: 1,
      totalSolvers: 1,
      leaderboard: [{ rank: 1, username: 'alice', elapsedMs: 25_000, isCurrentUser: true }],
    });

    clock.ms = NOON + 600_000;
    const again = await postJson(app, '/api/submit', { path: solution });
    expect(again.status).toBe(200);
    expect(await readJson(again)).toMatchObject({
      status: 'already_completed',
      elapsedMs: 25_000,
      completedAtMs: NOON + 25_000,
      rank: 1,
      totalSolvers: 1,
    });
  });

  it('ignores client-supplied time and identity fields', async () => {
    const { app, identity, clock, redis } = createHarness();
    loginAs(identity, 't2_real', 'realname');
    await postJson(app, '/api/start', { startedAtMs: 1, userId: 't2_other', username: 'evil' });
    clock.ms = NOON + 50_000;
    const res = await postJson(app, '/api/submit', {
      path: solution,
      elapsedMs: 1,
      startedAtMs: Date.now(),
      completedAtMs: 5,
      userId: 't2_other',
      username: 'evil',
      isValid: true,
      rank: 1,
    });
    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      status: 'completed',
      elapsedMs: 50_000,
      leaderboard: [{ username: 'realname', elapsedMs: 50_000 }],
    });
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toEqual([{ member: 't2_real', score: 50_000 }]);
    expect(redis.hashValue(startsKey(DAY_ONE), 't2_real')).toBe(String(NOON));
    expect(redis.hashValue(startsKey(DAY_ONE), 't2_other')).toBeUndefined();
  });

  it('records one completion for concurrent HTTP submits', async () => {
    const { app, identity, redis } = createHarness(NOON, 3);
    loginAs(identity, 't2_a', 'alice');
    await postJson(app, '/api/start');
    const responses = await Promise.all([
      postJson(app, '/api/submit', { path: solution }),
      postJson(app, '/api/submit', { path: solution }),
      postJson(app, '/api/submit', { path: solution }),
    ]);
    const bodies = await Promise.all(responses.map(readJson));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(bodies.filter((b) => b['status'] === 'completed')).toHaveLength(1);
    expect(new Set(bodies.map((b) => b['elapsedMs'])).size).toBe(1);
    expect(bodies.every((b) => b['totalSolvers'] === 1)).toBe(true);
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toHaveLength(1);
  });

  it('ranks several HTTP players and flags the current user', async () => {
    const { app, identity, clock } = createHarness();
    const roster = [
      { id: 't2_a', name: 'alice', elapsed: 40_000 },
      { id: 't2_b', name: 'bob', elapsed: 15_000 },
    ];
    for (const p of roster) {
      loginAs(identity, p.id, p.name);
      await postJson(app, '/api/start');
    }
    for (const p of roster) {
      loginAs(identity, p.id, p.name);
      clock.ms = NOON + p.elapsed;
      await postJson(app, '/api/submit', { path: solution });
    }
    loginAs(identity, 't2_a', 'alice');
    const state = await readJson(await app.request('/api/state'));
    expect(state).toMatchObject({
      totalSolvers: 2,
      player: { completed: true, rank: 2, elapsedMs: 40_000 },
      leaderboard: [
        { rank: 1, username: 'bob', elapsedMs: 15_000, isCurrentUser: false },
        { rank: 2, username: 'alice', elapsedMs: 40_000, isCurrentUser: true },
      ],
    });
  });

  it('handles UTC rollover over HTTP: 409 DAY_ROLLOVER, fresh board, retained history', async () => {
    const lastMoment = Date.UTC(2026, 11, 6, 23, 59, 59, 900);
    const { app, identity, clock, redis } = createHarness(lastMoment);
    loginAs(identity, 't2_a', 'alice');
    await postJson(app, '/api/start');
    clock.ms = lastMoment + 40;
    expect((await postJson(app, '/api/submit', { path: solution })).status).toBe(200);

    clock.ms = Date.UTC(2026, 11, 7, 0, 0, 0, 50);
    const stale = await postJson(app, '/api/submit', { path: solution, utcDate: DAY_ONE });
    expect(stale.status).toBe(409);
    expect(await readJson(stale)).toMatchObject({ status: 'error', code: 'DAY_ROLLOVER', currentUtcDate: '2026-12-07' });

    const state = await readJson(await app.request('/api/state'));
    expect(state).toMatchObject({ utcDate: '2026-12-07', totalSolvers: 0, leaderboard: [] });
    expect(redis.zsetEntries(leaderboardKey(DAY_ONE))).toHaveLength(1);
  });

  it('honors the Saboteur key without exposing it', async () => {
    const { app, redis } = createHarness();
    const other = banked.candidates.find((c) => c.candidateId !== banked.defaultCandidateId);
    if (other === undefined) throw new Error('need a second candidate');
    await redis.hSetNX(
      saboteurKey(DAY_ONE),
      SABOTEUR_SELECTION_FIELD,
      JSON.stringify({
        candidateId: other.candidateId,
        selectedByUserId: 't2_champ',
        selectedByUsername: 'champ',
        selectedAtMs: NOON - 1,
        targetUtcDate: DAY_ONE,
      })
    );
    const text = await (await app.request('/api/state')).text();
    expect(text).not.toMatch(LEAK_PATTERN);
    expect(text).not.toContain(other.candidateId);
    expect(text).not.toContain(other.label);
    const body = await readJson(new Response(text));
    expect(body).toHaveProperty('puzzle.checkpoints');
    const checkpoints = JSON.stringify(body['puzzle']);
    expect(checkpoints).toContain(JSON.stringify({ number: other.spoofedNumber, cell: other.fakeCell }));
  });

  it('returns a generic 500 INTERNAL_ERROR when Redis fails, without leaking details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken: BlackoutRedis = {
      get: () => Promise.reject(new Error('secret connection string')),
      hGet: () => Promise.reject(new Error('boom')),
      hSetNX: () => Promise.reject(new Error('boom')),
      hMGet: () => Promise.reject(new Error('boom')),
      zAdd: () => Promise.reject(new Error('boom')),
      zRange: () => Promise.reject(new Error('boom')),
      zRank: () => Promise.reject(new Error('boom')),
      zScore: () => Promise.reject(new Error('boom')),
      zCard: () => Promise.reject(new Error('boom')),
      incrBy: () => Promise.reject(new Error('boom')),
      expire: () => Promise.reject(new Error('boom')),
    };
    const app = new Hono().route(
      '/api',
      createApi({ redis: broken, now: () => NOON, getUserId: () => 't2_a', getUsername: async () => 'alice' })
    );
    const res = await app.request('/api/state');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('INTERNAL_ERROR');
    expect(text).not.toContain('secret');
  });

});

describe('geometry sanity for test helpers', () => {
  it('diagonalRoute really creates a diagonal step', () => {
    const solution = solutionFor(getPuzzleForUtcDate(DAY_ONE));
    const route = diagonalRoute(solution);
    const bad = route.findIndex((cell, i) => i > 0 && !areAdjacent(route[i - 1] ?? -1, cell));
    expect(bad).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Pass A: average solve time, scaled city, solve callout, and no vote feature
// ---------------------------------------------------------------------------

describe('competitionService: average, scaled city, and callout', () => {
  async function solve(h: ReturnType<typeof createHarness>, userId: string, elapsedMs: number) {
    const start = h.clock.ms;
    h.clock.ms = start;
    await h.service.startRun(viewer(userId));
    h.clock.ms = start + elapsedMs;
    const banked = getPuzzleForUtcDate(DAY_ONE);
    const result = await h.service.submitRoute(viewer(userId), { path: solutionFor(banked) });
    h.clock.ms = start;
    if (!result.ok) throw new Error(JSON.stringify(result.body));
    return result.body;
  }

  it('exposes null average, null callout and the Day 1 city goals before anyone solves', async () => {
    const h = createHarness();
    const state = await h.service.getDailyState(viewer('t2_a'));
    expect(state.averageElapsedMs).toBeNull();
    expect(state.solveCallout).toBeNull();
    expect(state.city).toMatchObject({ nextStageAt: 1, fullPowerTarget: 10, scalingMode: 'DAY_1_BASELINE' });
  });

  it('keeps the average exact across solvers and unchanged by a repeat submit', async () => {
    const h = createHarness();
    expect((await solve(h, 't2_a', 30_000)).averageElapsedMs).toBe(30_000);
    expect((await solve(h, 't2_b', 45_000)).averageElapsedMs).toBe(37_500);
    expect((await solve(h, 't2_c', 61_000)).averageElapsedMs).toBe(45_333);
    const again = await solve(h, 't2_a', 500_000);
    expect(again.status).toBe('already_completed');
    expect(again.elapsedMs).toBe(30_000);
    expect(again.averageElapsedMs).toBe(45_333);
    const state = await h.service.getDailyState(viewer('t2_b'));
    expect(state.averageElapsedMs).toBe(45_333);
    expect(state.totalSolvers).toBe(3);
  });

  it('returns the same callout from submit and from a later state read', async () => {
    const h = createHarness();
    await solve(h, 't2_a', 30_000);
    const body = await solve(h, 't2_b', 200_000);
    expect(body.solveCallout.tier).toBe('SCENIC_ROUTE');
    const state = await h.service.getDailyState(viewer('t2_b'));
    expect(state.solveCallout).toEqual(body.solveCallout);
  });
});

describe('source hygiene: the vote feature is gone', () => {
  const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
  const FORBIDDEN = new RegExp(['verd' + 'ict', 'vo' + 'te', 'GRID_' + 'LIED', 'OPERATOR_' + 'ERROR'].join('|'), 'i');

  function listFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? listFiles(full) : [full];
    });
  }

  // The frozen puzzle engine uses "verdict" for solver results; it never meant the community vote.
  it('leaves no verdict or vote reference in any non-test source or style file', () => {
    const files = listFiles(srcRoot).filter((file) => /\.(ts|tsx|css|html)$/.test(file) && !/\.test\.ts$/.test(file) && !file.includes(join('shared', 'puzzle')));
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.filter((file) => FORBIDDEN.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('registers no /vote route', async () => {
    const h = createHarness();
    loginAs(h.identity, 't2_a', 'alice');
    for (const method of ['POST', 'GET']) {
      const res = await h.app.request('/api/' + 'vo' + 'te', { method });
      expect(res.status).toBe(404);
    }
  });
});
