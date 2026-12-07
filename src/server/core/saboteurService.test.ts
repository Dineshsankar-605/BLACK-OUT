import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPuzzleForUtcDate, solvePuzzle } from '../../shared/puzzle';
import type { BankedPuzzle, SpoofCandidate } from '../../shared/puzzle';
import { createApi } from '../routes/api';
import { createCommunityService } from './communityService';
import { createCompetitionService } from './competitionService';
import type { Viewer } from './competitionService';
import {
  RETENTION_SECONDS,
  SABOTEUR_SELECTION_FIELD,
  leaderboardKey,
  saboteurKey,
} from './keys';
import type { BlackoutRedis, SortedSetMember } from './redisTypes';
import {
  createSaboteurService,
  parseSelectionRecord,
  toSaboteurOptions,
} from './saboteurService';
import { SABOTEUR_CUTOFF_LEAD_MS, getSaboteurCutoffMs, startOfUtcDayMs } from './time';

// ---------------------------------------------------------------------------
// Strict in-memory Redis (BlackoutRedis subset only). Yields before every
// command so concurrent callers interleave. Duplicated on purpose: test files
// must not import each other.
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

  // ----- test-only inspection helpers -----
  ttlOf(key: string): number | undefined {
    return this.ttls.get(key);
  }
  hashSize(key: string): number {
    return this.hash(key, false)?.size ?? 0;
  }
  hashValue(key: string, field: string): string | undefined {
    return this.hash(key, false)?.get(field);
  }
  hasKey(key: string): boolean {
    return this.data.has(key);
  }
}

// ---------------------------------------------------------------------------
// Harness and helpers
// ---------------------------------------------------------------------------

const DAY1 = '2026-12-06';
const DAY2 = '2026-12-07';
const DAY3 = '2026-12-08';
const DAY1_NOON = Date.UTC(2026, 11, 6, 12, 0, 0);
const DAY2_NOON = Date.UTC(2026, 11, 7, 12, 0, 0);
/** 23:55:00.000 UTC on Day 2: the cutoff for sabotaging Day 3. */
const DAY2_CUTOFF = Date.UTC(2026, 11, 7, 23, 55, 0, 0);
const DAY3_MORNING = Date.UTC(2026, 11, 8, 10, 0, 0);

type Identity = { userId: string | undefined; username: string | undefined };

function createHarness(startMs: number = DAY1_NOON, step = 0) {
  const redis = new StrictMemoryRedis();
  const clock = { ms: startMs };
  const now = (): number => {
    const value = clock.ms;
    clock.ms += step;
    return value;
  };
  const community = createCommunityService({ redis, now });
  const saboteur = createSaboteurService({ redis, now });
  const service = createCompetitionService({ redis, now, community, saboteur });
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
  return { redis, clock, saboteur, service, identity, app };
}

type Harness = ReturnType<typeof createHarness>;

function viewer(userId: string, username: string): Viewer {
  return { userId, username };
}

const CHAMP = viewer('t2_champ', 'playerA');
const SECOND = viewer('t2_second', 'playerB');
const OTHER = viewer('t2_other', 'playerC');

function loginAs(identity: Identity, who: Viewer | null): void {
  identity.userId = who?.userId;
  identity.username = who?.username;
}

function dateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function solutionForDate(utcDate: string): number[] {
  const banked = getPuzzleForUtcDate(utcDate);
  const result = solvePuzzle(banked.basePuzzle, { maxSolutions: 2, maxNodes: 500_000 });
  const solution = result.solutions[0];
  if (result.solutionCount !== 1 || result.capped || solution === undefined) {
    throw new Error(`${banked.id} is not uniquely solvable`);
  }
  return solution;
}

function candidateAt(puzzle: BankedPuzzle, index: number): SpoofCandidate {
  const candidate = puzzle.candidates[index];
  if (candidate === undefined) throw new Error(`No candidate at ${index}`);
  return candidate;
}

function hasDecoy(
  checkpoints: readonly { number: number; cell: number }[],
  candidate: SpoofCandidate
): boolean {
  return checkpoints.some((c) => c.number === candidate.spoofedNumber && c.cell === candidate.fakeCell);
}

/** Direct (service-level) solve at `startMs`; sets the clock. */
async function solveAs(h: Harness, who: Viewer, elapsedMs: number, startMs: number): Promise<void> {
  h.clock.ms = startMs;
  await h.service.startRun(who);
  h.clock.ms = startMs + elapsedMs;
  const result = await h.service.submitRoute(who, { path: solutionForDate(dateOf(startMs)) });
  if (!result.ok) throw new Error(`solve failed for ${who.username}: ${JSON.stringify(result.body)}`);
}

/** HTTP solve at `startMs`; asserts a 200. */
async function httpSolve(h: Harness, who: Viewer, elapsedMs: number, startMs: number): Promise<void> {
  loginAs(h.identity, who);
  h.clock.ms = startMs;
  await postJson(h.app, '/api/start');
  h.clock.ms = startMs + elapsedMs;
  const res = await postJson(h.app, '/api/submit', { path: solutionForDate(dateOf(startMs)) });
  expect(res.status).toBe(200);
}

/** Day 1: playerA wins (40 s), playerB is second (90 s). */
async function playDayOne(h: Harness): Promise<void> {
  await solveAs(h, CHAMP, 40_000, DAY1_NOON);
  await solveAs(h, SECOND, 90_000, DAY1_NOON);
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

/** Narrows an unknown JSON value to an object, throwing otherwise (no casts). */
function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a JSON object');
  }
  return Object.fromEntries(Object.entries(value));
}

/** Reads `puzzle.checkpoints` from a parsed state body, validating every entry. */
function readCheckpoints(puzzle: unknown): { number: number; cell: number }[] {
  const raw = asRecord(puzzle)['checkpoints'];
  if (!Array.isArray(raw)) throw new Error('checkpoints missing');
  return raw.map((item: unknown) => {
    const entry = asRecord(item);
    const number = entry['number'];
    const cell = entry['cell'];
    if (typeof number !== 'number' || typeof cell !== 'number') throw new Error('bad checkpoint');
    return { number, cell };
  });
}

function selectionRecord(candidateId: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    candidateId,
    selectedByUserId: 't2_champ',
    selectedByUsername: 'playerA',
    selectedAtMs: DAY2_NOON,
    targetUtcDate: DAY3,
    ...overrides,
  });
}

/** Real candidate id values and decoy internals must not appear for non-champions. */
function expectNoSabotageLeak(text: string, nextPuzzle: BankedPuzzle): void {
  for (const candidate of nextPuzzle.candidates) {
    expect(text).not.toContain(candidate.candidateId);
    expect(text).not.toContain(candidate.label);
  }
  expect(text).not.toMatch(/fakeCell|genuineCell|isFake|isGenuine|solution|basePuzzle|spoofedNumber/i);
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Time and storage format
// ---------------------------------------------------------------------------

describe('Saboteur cutoff and storage', () => {
  it('puts the cutoff 5 minutes before the target day starts (23:55:00.000Z the day before)', () => {
    expect(SABOTEUR_CUTOFF_LEAD_MS).toBe(300_000);
    expect(startOfUtcDayMs(DAY3)).toBe(Date.UTC(2026, 11, 8, 0, 0, 0, 0));
    expect(getSaboteurCutoffMs(DAY3)).toBe(DAY2_CUTOFF);
    expect(getSaboteurCutoffMs(DAY3)).toBe(startOfUtcDayMs(DAY3) - 5 * 60 * 1000);
    expect(() => getSaboteurCutoffMs('2026-02-30')).toThrow(RangeError);
  });

  it('uses the "selection" field of the target date hash', () => {
    expect(SABOTEUR_SELECTION_FIELD).toBe('selection');
    expect(saboteurKey(DAY3)).toBe('blackout:v1:2026-12-08:saboteur');
  });

  it('parses only well-formed selection records', () => {
    const good = selectionRecord('GRID-01-N1-C2');
    expect(parseSelectionRecord(good)).toEqual({
      candidateId: 'GRID-01-N1-C2',
      selectedByUserId: 't2_champ',
      selectedByUsername: 'playerA',
      selectedAtMs: DAY2_NOON,
      targetUtcDate: DAY3,
    });
    for (const bad of [undefined, '', 'x', '[]', '42', '{"candidateId":1}', selectionRecord('a', { selectedAtMs: 'soon' })]) {
      expect(parseSelectionRecord(bad)).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Champion identification and state
// ---------------------------------------------------------------------------

describe('saboteurService: champion and state', () => {
  it('reports NO_CHAMPION when yesterday had no verified solvers', async () => {
    const h = createHarness();
    expect(await h.saboteur.getPreviousChampion(DAY1)).toBeNull();
    const state = await h.service.getDailyState(viewer('t2_x', 'someone'));
    expect(state.saboteur).toEqual({
      previousUtcDate: '2026-12-05',
      targetUtcDate: DAY2,
      championUsername: null,
      isCurrentUserChampion: false,
      status: 'NO_CHAMPION',
      cutoffAtMs: getSaboteurCutoffMs(DAY2),
      canSelect: false,
      selectedCandidateId: null,
      options: [],
    });
  });

  it("finds yesterday's #1 and their display name", async () => {
    const h = createHarness();
    await playDayOne(h);
    expect(await h.saboteur.getPreviousChampion(DAY2)).toEqual({
      previousUtcDate: DAY1,
      userId: 't2_champ',
      username: 'playerA',
      elapsedMs: 40_000,
    });
    // Two days later the Day 1 leaderboard is no longer "yesterday".
    expect(await h.saboteur.getPreviousChampion(DAY3)).toBeNull();
  });

  it('falls back to "operator" when the champion has no stored username', async () => {
    const h = createHarness();
    await h.redis.zAdd(leaderboardKey(DAY1), { member: 't2_ghost', score: 1_000 });
    expect(await h.saboteur.getPreviousChampion(DAY2)).toMatchObject({ userId: 't2_ghost', username: 'operator' });
  });

  it('gives an exact #1 tie to the earliest submission, not the lowest user id', async () => {
    const h = createHarness();
    // t2_z finishes first in real time; t2_a sorts first by id but finishes 20 s later.
    await solveAs(h, viewer('t2_z', 'zed'), 30_000, DAY1_NOON);
    await solveAs(h, viewer('t2_a', 'ay'), 30_000, DAY1_NOON + 20_000);
    expect(await h.saboteur.getPreviousChampion(DAY2)).toEqual({
      previousUtcDate: DAY1,
      userId: 't2_z',
      username: 'zed',
      elapsedMs: 30_000,
    });
  });

  it('breaks a #1 tie the same way the leaderboard does', async () => {
    const h = createHarness();
    await solveAs(h, viewer('t2_b', 'bee'), 30_000, DAY1_NOON);
    await solveAs(h, viewer('t2_a', 'ay'), 30_000, DAY1_NOON);
    const board = await h.service.getDailyState(null);
    expect(board.leaderboard[0]?.username).toBe('ay');
    expect(await h.saboteur.getPreviousChampion(DAY2)).toMatchObject({ userId: 't2_a', username: 'ay' });
  });

  it('shows the champion all 3 verified options for tomorrow, before the cutoff', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const state = await h.service.getDailyState(CHAMP);
    const next = getPuzzleForUtcDate(DAY3);
    expect(state.saboteur).toMatchObject({
      previousUtcDate: DAY1,
      targetUtcDate: DAY3,
      championUsername: 'playerA',
      isCurrentUserChampion: true,
      status: 'OPEN',
      cutoffAtMs: DAY2_CUTOFF,
      canSelect: true,
      selectedCandidateId: null,
    });
    expect(state.saboteur.options).toHaveLength(3);
    expect(state.saboteur.options).toEqual(toSaboteurOptions(next));
    expect(state.saboteur.options.map((o) => o.candidateId)).toEqual(next.candidates.map((c) => c.candidateId));
    for (const option of state.saboteur.options) {
      expect(Object.keys(option).sort()).toEqual(['candidateId', 'fakeCell', 'label', 'spoofedNumber']);
    }
    // No board data for tomorrow anywhere in the Saboteur block.
    expect(JSON.stringify(state.saboteur)).not.toMatch(/basePuzzle|genuine|solution|isFake|"checkpoints"|blockedEdges/i);
  });

  it('gives non-champions, other players and logged-out viewers no options and no selection', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    for (const who of [SECOND, OTHER, null]) {
      const state = await h.service.getDailyState(who);
      expect(state.saboteur).toMatchObject({
        championUsername: 'playerA',
        isCurrentUserChampion: false,
        status: 'OPEN',
        canSelect: false,
        selectedCandidateId: null,
        options: [],
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Selection (service)
// ---------------------------------------------------------------------------

describe('saboteurService: submitSaboteurSelection', () => {
  const next = getPuzzleForUtcDate(DAY3);

  it('lets the champion lock one verified candidate before the cutoff', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const todayBefore = await h.service.getDailyState(CHAMP);
    const chosen = candidateAt(next, 1);

    const result = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: chosen.candidateId });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toMatchObject({
      status: 'selected',
      targetUtcDate: DAY3,
      selectedCandidateId: chosen.candidateId,
      saboteur: { status: 'LOCKED', canSelect: false, selectedCandidateId: chosen.candidateId, isCurrentUserChampion: true },
    });

    // Persisted exactly as documented, with the 14-day TTL.
    const stored = parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD));
    expect(stored).toEqual({
      candidateId: chosen.candidateId,
      selectedByUserId: 't2_champ',
      selectedByUsername: 'playerA',
      selectedAtMs: DAY2_NOON,
      targetUtcDate: DAY3,
    });
    expect(h.redis.ttlOf(saboteurKey(DAY3))).toBe(RETENTION_SECONDS);

    // Today's live puzzle is never mutated mid-day.
    const todayAfter = await h.service.getDailyState(CHAMP);
    expect(todayAfter.puzzle).toEqual(todayBefore.puzzle);
    expect(todayAfter.sabotageAttribution).toEqual(todayBefore.sabotageAttribution);
    expect(h.redis.hasKey(saboteurKey(DAY2))).toBe(false);
  });

  it('rejects everyone who is not yesterday\'s champion with NOT_CHAMPION and stores nothing', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const id = candidateAt(next, 0).candidateId;
    for (const who of [SECOND, OTHER]) {
      const result = await h.saboteur.submitSaboteurSelection(who, { candidateId: id });
      expect(result).toMatchObject({ ok: false, httpStatus: 403, body: { status: 'error', code: 'NOT_CHAMPION' } });
    }
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
  });

  it('rejects everyone with NOT_CHAMPION when there is no champion', async () => {
    const h = createHarness();
    const result = await h.saboteur.submitSaboteurSelection(CHAMP, {
      candidateId: candidateAt(getPuzzleForUtcDate(DAY2), 0).candidateId,
    });
    expect(result).toMatchObject({ ok: false, httpStatus: 403, body: { code: 'NOT_CHAMPION' } });
    expect(h.redis.hasKey(saboteurKey(DAY2))).toBe(false);
  });

  it('rejects tampered and foreign candidate ids with INVALID_CANDIDATE and persists nothing', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const real = candidateAt(next, 0).candidateId;
    const bad = [
      'cell-0',
      'c99',
      ' ',
      real.toLowerCase(),
      `${real} `,
      `${real}x`,
      candidateAt(getPuzzleForUtcDate(DAY2), 0).candidateId, // today's puzzle
      candidateAt(getPuzzleForUtcDate('2026-12-09'), 0).candidateId, // a different puzzle
      '__proto__',
    ];
    for (const candidateId of bad) {
      const result = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId });
      expect(result, candidateId).toMatchObject({ ok: false, httpStatus: 400, body: { code: 'INVALID_CANDIDATE' } });
    }
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
    // The champion can still make a valid choice afterwards.
    const ok = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: real });
    expect(ok.ok && ok.body.status).toBe('selected');
  });

  it('rejects a stale utcDate with DAY_ROLLOVER before any other check', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const id = candidateAt(next, 0).candidateId;
    for (const who of [CHAMP, SECOND]) {
      const result = await h.saboteur.submitSaboteurSelection(who, { candidateId: id, utcDate: DAY1 });
      expect(result).toMatchObject({ ok: false, httpStatus: 409, body: { code: 'DAY_ROLLOVER', currentUtcDate: DAY2 } });
    }
    const ok = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: id, utcDate: DAY2 });
    expect(ok.ok).toBe(true);
  });

  it('keeps the first choice: later selections return already_selected with the original', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const first = candidateAt(next, 1);
    const second = candidateAt(next, 2);
    await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: first.candidateId });
    h.clock.ms = DAY2_NOON + 60_000;
    const again = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: second.candidateId });
    expect(again.ok && again.body).toMatchObject({
      status: 'already_selected',
      selectedCandidateId: first.candidateId,
      saboteur: { status: 'LOCKED', selectedCandidateId: first.candidateId },
    });
    const stored = parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD));
    expect(stored?.candidateId).toBe(first.candidateId);
    expect(stored?.selectedAtMs).toBe(DAY2_NOON);
  });

  it('allows a selection at cutoff - 1 ms and refuses it at the cutoff and after', async () => {
    const id = candidateAt(next, 2).candidateId;

    const before = createHarness(DAY2_CUTOFF - 1);
    await playDayOne(before);
    before.clock.ms = DAY2_CUTOFF - 1;
    expect((await before.service.getDailyState(CHAMP)).saboteur).toMatchObject({ status: 'OPEN', canSelect: true });
    const ok = await before.saboteur.submitSaboteurSelection(CHAMP, { candidateId: id });
    expect(ok.ok && ok.body.status).toBe('selected');

    for (const offset of [0, 1, 60_000, 299_999]) {
      const late = createHarness();
      await playDayOne(late);
      late.clock.ms = DAY2_CUTOFF + offset;
      const state = await late.service.getDailyState(CHAMP);
      expect(state.saboteur).toMatchObject({ status: 'EXPIRED', canSelect: false, selectedCandidateId: null });
      const result = await late.saboteur.submitSaboteurSelection(CHAMP, { candidateId: id });
      expect(result, `cutoff+${offset}`).toMatchObject({ ok: false, httpStatus: 409, body: { code: 'CUTOFF_PASSED' } });
      expect(late.redis.hasKey(saboteurKey(DAY3))).toBe(false);
    }
  });

  it('reports LOCKED (not EXPIRED) after the cutoff when a choice was locked in time, and refuses changes', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_CUTOFF - 1;
    const chosen = candidateAt(next, 1);
    await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: chosen.candidateId });

    h.clock.ms = DAY2_CUTOFF;
    const champState = await h.service.getDailyState(CHAMP);
    expect(champState.saboteur).toMatchObject({ status: 'LOCKED', canSelect: false, selectedCandidateId: chosen.candidateId });
    const retry = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: candidateAt(next, 2).candidateId });
    expect(retry).toMatchObject({ ok: false, httpStatus: 409, body: { code: 'CUTOFF_PASSED' } });
    const stored = parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD));
    expect(stored?.candidateId).toBe(chosen.candidateId);
  });

  it('locks exactly one choice when the champion fires 4 simultaneous different selections', async () => {
    const h = createHarness(DAY1_NOON, 3);
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const ids = [0, 1, 2, 1].map((i) => candidateAt(next, i).candidateId);
    const results = await Promise.all(
      ids.map((candidateId) => h.saboteur.submitSaboteurSelection(CHAMP, { candidateId }))
    );
    const bodies = results.flatMap((r) => (r.ok ? [r.body] : []));
    expect(bodies).toHaveLength(4);
    expect(bodies.filter((b) => b.status === 'selected')).toHaveLength(1);
    expect(bodies.filter((b) => b.status === 'already_selected')).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.selectedCandidateId)).size).toBe(1);

    const stored = parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD));
    expect(stored?.candidateId).toBe(bodies[0]?.selectedCandidateId);
    expect(h.redis.hashSize(saboteurKey(DAY3))).toBe(1);
    // The winner is one of the ids actually requested.
    expect(ids).toContain(stored?.candidateId);
  });
});

// ---------------------------------------------------------------------------
// Applying the selection to the live puzzle
// ---------------------------------------------------------------------------

describe('saboteurService: getActiveSabotageForDate', () => {
  const puzzle = getPuzzleForUtcDate(DAY3);
  const fallback = candidateAt(puzzle, 0);

  it('applies a valid locked choice and credits the saboteur', async () => {
    const h = createHarness();
    const chosen = candidateAt(puzzle, 1);
    expect(chosen.candidateId).not.toBe(puzzle.defaultCandidateId);
    await h.redis.hSetNX(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD, selectionRecord(chosen.candidateId));
    expect(await h.saboteur.getActiveSabotageForDate(DAY3)).toEqual({
      candidate: chosen,
      attribution: { mode: 'CHAMPION', saboteurUsername: 'playerA' },
    });
  });

  it('falls back to the verified default when nothing usable is stored', async () => {
    expect(fallback.candidateId).toBe(puzzle.defaultCandidateId);
    const unusable: (string | undefined)[] = [
      undefined,
      '',
      'tampered',
      '{"candidateId":',
      '[]',
      selectionRecord('cell-0'),
      selectionRecord(candidateAt(getPuzzleForUtcDate(DAY2), 0).candidateId), // other puzzle's id
      selectionRecord(candidateAt(puzzle, 1).candidateId, { targetUtcDate: DAY2 }), // record for another date
      selectionRecord(candidateAt(puzzle, 1).candidateId, { selectedByUsername: 42 }),
    ];
    for (const raw of unusable) {
      const h = createHarness();
      if (raw !== undefined) await h.redis.hSetNX(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD, raw);
      const active = await h.saboteur.getActiveSabotageForDate(DAY3);
      expect(active, String(raw)).toEqual({
        candidate: fallback,
        attribution: { mode: 'FALLBACK', saboteurUsername: null },
      });
    }
  });

  it('only ever returns one of the puzzle\'s own verified candidates', async () => {
    for (const index of [0, 1, 2]) {
      const h = createHarness();
      const chosen = candidateAt(puzzle, index);
      await h.redis.hSetNX(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD, selectionRecord(chosen.candidateId));
      const active = await h.saboteur.getActiveSabotageForDate(DAY3);
      expect(puzzle.candidates).toContain(active.candidate);
    }
  });
});

// ---------------------------------------------------------------------------
// Anti-leak
// ---------------------------------------------------------------------------

describe('Saboteur anti-leak', () => {
  const next = getPuzzleForUtcDate(DAY3);

  it('shows non-champions only "LOCKED" after the champion locks, with no ids or decoy info anywhere', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    const chosen = candidateAt(next, 1);
    await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: chosen.candidateId });

    for (const who of [SECOND, OTHER, null]) {
      const state = await h.service.getDailyState(who);
      expect(state.saboteur).toMatchObject({
        status: 'LOCKED',
        isCurrentUserChampion: false,
        canSelect: false,
        selectedCandidateId: null,
        options: [],
      });
      expectNoSabotageLeak(JSON.stringify(state), next);
    }
  });

  it('keeps every sabotage field out of the HTTP state for non-champions, while the champion still sees them', async () => {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    loginAs(h.identity, CHAMP);
    const champBefore = await readJson(await h.app.request('/api/state'));
    expect(champBefore['saboteur']).toMatchObject({ canSelect: true });
    expect(JSON.stringify(champBefore['saboteur'])).toContain(candidateAt(next, 0).candidateId);

    await postJson(h.app, '/api/saboteur', { candidateId: candidateAt(next, 2).candidateId });
    loginAs(h.identity, SECOND);
    const text = await (await h.app.request('/api/state')).text();
    expectNoSabotageLeak(text, next);
    loginAs(h.identity, null);
    expectNoSabotageLeak(await (await h.app.request('/api/state')).text(), next);
  });

  it('never puts candidate ids, cells, or numbers in the attribution', async () => {
    const h = createHarness();
    const chosen = candidateAt(next, 1);
    await h.redis.hSetNX(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD, selectionRecord(chosen.candidateId));
    h.clock.ms = DAY3_MORNING;
    const state = await h.service.getDailyState(null);
    expect(state.sabotageAttribution).toEqual({ mode: 'CHAMPION', saboteurUsername: 'playerA' });
    expect(Object.keys(state.sabotageAttribution).sort()).toEqual(['mode', 'saboteurUsername']);
  });
});

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

describe('HTTP API: /api/saboteur', () => {
  const next = getPuzzleForUtcDate(DAY3);
  const validId = candidateAt(next, 1).candidateId;

  async function readyChampion() {
    const h = createHarness();
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    return h;
  }

  it('returns 401 AUTH_REQUIRED when logged out', async () => {
    const h = await readyChampion();
    loginAs(h.identity, null);
    const res = await postJson(h.app, '/api/saboteur', { candidateId: validId });
    expect(res.status).toBe(401);
    expect(await readJson(res)).toMatchObject({ status: 'error', code: 'AUTH_REQUIRED' });
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
  });

  it('returns 400 INVALID_PAYLOAD for malformed bodies', async () => {
    const h = await readyChampion();
    loginAs(h.identity, CHAMP);
    const bad: { name: string; body?: unknown; raw?: string }[] = [
      { name: 'invalid JSON', raw: '{nope' },
      { name: 'empty body', raw: '' },
      { name: 'null', body: null },
      { name: 'array', body: [validId] },
      { name: 'missing candidateId', body: {} },
      { name: 'empty candidateId', body: { candidateId: '' } },
      { name: 'number candidateId', body: { candidateId: 7 } },
      { name: 'null candidateId', body: { candidateId: null } },
      { name: 'object candidateId', body: { candidateId: { id: validId } } },
      { name: 'array candidateId', body: { candidateId: [validId] } },
      { name: 'huge candidateId', body: { candidateId: 'x'.repeat(201) } },
      { name: 'utcDate number', body: { candidateId: validId, utcDate: 20261207 } },
      { name: 'utcDate null', body: { candidateId: validId, utcDate: null } },
    ];
    for (const { name, body, raw } of bad) {
      const res = await postJson(h.app, '/api/saboteur', body, raw);
      expect(res.status, name).toBe(400);
      expect(await readJson(res), name).toMatchObject({ status: 'error', code: 'INVALID_PAYLOAD' });
    }
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
  });

  it('returns 409 DAY_ROLLOVER for a stale utcDate', async () => {
    const h = await readyChampion();
    loginAs(h.identity, CHAMP);
    const res = await postJson(h.app, '/api/saboteur', { candidateId: validId, utcDate: DAY1 });
    expect(res.status).toBe(409);
    expect(await readJson(res)).toMatchObject({ code: 'DAY_ROLLOVER', currentUtcDate: DAY2 });
  });

  it('returns 403 NOT_CHAMPION for the runner-up, a stranger, and when there is no champion', async () => {
    const h = await readyChampion();
    for (const who of [SECOND, OTHER]) {
      loginAs(h.identity, who);
      const res = await postJson(h.app, '/api/saboteur', { candidateId: validId });
      expect(res.status, who.username).toBe(403);
      expect(await readJson(res)).toMatchObject({ status: 'error', code: 'NOT_CHAMPION' });
    }
    const empty = createHarness();
    loginAs(empty.identity, CHAMP);
    const res = await postJson(empty.app, '/api/saboteur', {
      candidateId: candidateAt(getPuzzleForUtcDate(DAY2), 0).candidateId,
    });
    expect(res.status).toBe(403);
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
    expect(empty.redis.hasKey(saboteurKey(DAY2))).toBe(false);
  });

  it('cannot be fooled by identity claims in the body', async () => {
    const h = await readyChampion();
    loginAs(h.identity, SECOND);
    const forged = await postJson(h.app, '/api/saboteur', {
      candidateId: validId,
      userId: 't2_champ',
      championUserId: 't2_champ',
      username: 'playerA',
      isChampion: true,
    });
    expect(forged.status).toBe(403);
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);

    loginAs(h.identity, CHAMP);
    const ok = await postJson(h.app, '/api/saboteur', {
      candidateId: validId,
      selectedByUsername: 'evil',
      selectedByUserId: 't2_other',
      targetUtcDate: '2030-01-01',
      selectedAtMs: 1,
    });
    expect(ok.status).toBe(200);
    expect(parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD))).toEqual({
      candidateId: validId,
      selectedByUserId: 't2_champ',
      selectedByUsername: 'playerA',
      selectedAtMs: DAY2_NOON,
      targetUtcDate: DAY3,
    });
  });

  it('returns 400 INVALID_CANDIDATE for tampered ids and persists nothing', async () => {
    const h = await readyChampion();
    loginAs(h.identity, CHAMP);
    const foreign = candidateAt(getPuzzleForUtcDate('2026-12-09'), 0).candidateId;
    for (const candidateId of ['cell-0', 'c99', ' ', foreign, candidateAt(getPuzzleForUtcDate(DAY2), 0).candidateId]) {
      const res = await postJson(h.app, '/api/saboteur', { candidateId });
      expect(res.status, candidateId).toBe(400);
      expect(await readJson(res)).toMatchObject({ status: 'error', code: 'INVALID_CANDIDATE' });
    }
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);
  });

  it('returns 409 CUTOFF_PASSED at the cutoff and 200 one millisecond before it', async () => {
    const late = await readyChampion();
    late.clock.ms = DAY2_CUTOFF;
    loginAs(late.identity, CHAMP);
    const refused = await postJson(late.app, '/api/saboteur', { candidateId: validId });
    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({ status: 'error', code: 'CUTOFF_PASSED' });
    expect(late.redis.hasKey(saboteurKey(DAY3))).toBe(false);
    expect(await readJson(await late.app.request('/api/state'))).toMatchObject({
      saboteur: { status: 'EXPIRED', canSelect: false },
    });

    const early = await readyChampion();
    early.clock.ms = DAY2_CUTOFF - 1;
    loginAs(early.identity, CHAMP);
    expect((await postJson(early.app, '/api/saboteur', { candidateId: validId })).status).toBe(200);
  });

  it('selects, then answers 200 already_selected, and updates the state', async () => {
    const h = await readyChampion();
    loginAs(h.identity, CHAMP);
    const first = await postJson(h.app, '/api/saboteur', { candidateId: validId, utcDate: DAY2 });
    expect(first.status).toBe(200);
    expect(await readJson(first)).toMatchObject({
      status: 'selected',
      targetUtcDate: DAY3,
      selectedCandidateId: validId,
      saboteur: { status: 'LOCKED', canSelect: false, isCurrentUserChampion: true, selectedCandidateId: validId },
    });
    const other = candidateAt(next, 2).candidateId;
    const second = await postJson(h.app, '/api/saboteur', { candidateId: other });
    expect(second.status).toBe(200);
    expect(await readJson(second)).toMatchObject({ status: 'already_selected', selectedCandidateId: validId });
    expect(await readJson(await h.app.request('/api/state'))).toMatchObject({
      saboteur: { status: 'LOCKED', selectedCandidateId: validId, canSelect: false },
    });
  });

  it('locks one choice for 4 simultaneous HTTP selections', async () => {
    const h = createHarness(DAY1_NOON, 2);
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    loginAs(h.identity, CHAMP);
    const ids = [0, 2, 1, 2].map((i) => candidateAt(next, i).candidateId);
    const responses = await Promise.all(ids.map((candidateId) => postJson(h.app, '/api/saboteur', { candidateId })));
    const bodies = await Promise.all(responses.map(readJson));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(bodies.filter((b) => b['status'] === 'selected')).toHaveLength(1);
    expect(bodies.filter((b) => b['status'] === 'already_selected')).toHaveLength(3);
    expect(new Set(bodies.map((b) => b['selectedCandidateId'])).size).toBe(1);
    const stored = parseSelectionRecord(h.redis.hashValue(saboteurKey(DAY3), SABOTEUR_SELECTION_FIELD));
    expect(stored?.candidateId).toBe(bodies[0]?.['selectedCandidateId']);
    expect(h.redis.hashSize(saboteurKey(DAY3))).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Full lifecycles over HTTP
// ---------------------------------------------------------------------------

describe('Saboteur lifecycle (Day 1 -> Day 2 -> Day 3)', () => {
  it('applies the champion\'s locked, non-default decoy on Day 3 without spoilers, and the genuine route still wins', async () => {
    const h = createHarness();
    const day3 = getPuzzleForUtcDate(DAY3);
    const chosen = candidateAt(day3, 1);
    const defaultCandidate = candidateAt(day3, 0);
    expect(chosen.candidateId).not.toBe(day3.defaultCandidateId);

    // Day 1: playerA is #1 in 40 s, playerB #2 in 90 s.
    await httpSolve(h, CHAMP, 40_000, DAY1_NOON);
    await httpSolve(h, SECOND, 90_000, DAY1_NOON);
    const day1Board = await readJson(await h.app.request('/api/state'));
    expect(day1Board).toMatchObject({
      leaderboard: [
        { rank: 1, username: 'playerA', elapsedMs: 40_000 },
        { rank: 2, username: 'playerB', elapsedMs: 90_000 },
      ],
    });

    // Day 2, before the cutoff.
    h.clock.ms = DAY2_NOON;
    loginAs(h.identity, SECOND);
    const runnerUpState = await readJson(await h.app.request('/api/state'));
    expect(runnerUpState['saboteur']).toMatchObject({
      championUsername: 'playerA',
      isCurrentUserChampion: false,
      status: 'OPEN',
      canSelect: false,
      selectedCandidateId: null,
      options: [],
    });
    const denied = await postJson(h.app, '/api/saboteur', { candidateId: chosen.candidateId });
    expect(denied.status).toBe(403);
    expect(await readJson(denied)).toMatchObject({ code: 'NOT_CHAMPION' });

    loginAs(h.identity, CHAMP);
    const day2Before = await readJson(await h.app.request('/api/state'));
    expect(day2Before['saboteur']).toMatchObject({ isCurrentUserChampion: true, canSelect: true, status: 'OPEN' });
    const options = asRecord(day2Before['saboteur'])['options'];
    expect(Array.isArray(options) && options.length).toBe(3);
    const locked = await postJson(h.app, '/api/saboteur', { candidateId: chosen.candidateId });
    expect(locked.status).toBe(200);
    expect(await readJson(locked)).toMatchObject({ status: 'selected', selectedCandidateId: chosen.candidateId });
    const day2After = await readJson(await h.app.request('/api/state'));
    expect(day2After['puzzle']).toEqual(day2Before['puzzle']);
    expect(day2After['sabotageAttribution']).toEqual(day2Before['sabotageAttribution']);

    // Day 3: the locked decoy is live, sorted among the checkpoints, with attribution.
    h.clock.ms = DAY3_MORNING;
    loginAs(h.identity, OTHER);
    const text = await (await h.app.request('/api/state')).text();
    const day3State = await readJson(new Response(text));
    expect(asRecord(day3State['puzzle'])['puzzleId']).toBe(day3.id);
    const checkpoints = readCheckpoints(day3State['puzzle']);
    expect(checkpoints).toHaveLength(5);
    expect(hasDecoy(checkpoints, chosen)).toBe(true);
    expect(hasDecoy(checkpoints, defaultCandidate)).toBe(false);
    for (let i = 1; i < checkpoints.length; i++) {
      const a = checkpoints[i - 1];
      const b = checkpoints[i];
      if (a === undefined || b === undefined) throw new Error('missing checkpoint');
      expect(a.number - b.number || a.cell - b.cell).toBeLessThan(0);
    }
    expect(day3State['sabotageAttribution']).toEqual({ mode: 'CHAMPION', saboteurUsername: 'playerA' });
    expect(text).not.toMatch(/fakeCell|genuineCell|isFake|isGenuine|solution/i);
    for (const candidate of day3.candidates) expect(text).not.toContain(candidate.candidateId);
    // Nobody solved Day 2, so there is no new champion and no options for anyone.
    expect(day3State['saboteur']).toMatchObject({ status: 'NO_CHAMPION', options: [], selectedCandidateId: null });

    // The unique genuine route is still accepted.
    await postJson(h.app, '/api/start');
    h.clock.ms = DAY3_MORNING + 70_000;
    const submit = await postJson(h.app, '/api/submit', { path: solutionForDate(DAY3), utcDate: DAY3 });
    expect(submit.status).toBe(200);
    expect(await readJson(submit)).toMatchObject({ status: 'completed', utcDate: DAY3, elapsedMs: 70_000, rank: 1 });
  });

  it('serves the verified default decoy on Day 3 when the champion misses the cutoff', async () => {
    const h = createHarness();
    const day3 = getPuzzleForUtcDate(DAY3);
    const fallback = candidateAt(day3, 0);
    expect(fallback.candidateId).toBe(day3.defaultCandidateId);

    await httpSolve(h, CHAMP, 40_000, DAY1_NOON);

    // Day 2: playerA tries exactly at the cutoff and is refused.
    h.clock.ms = DAY2_CUTOFF;
    loginAs(h.identity, CHAMP);
    const refused = await postJson(h.app, '/api/saboteur', { candidateId: candidateAt(day3, 1).candidateId });
    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({ code: 'CUTOFF_PASSED' });
    expect(await readJson(await h.app.request('/api/state'))).toMatchObject({
      saboteur: { status: 'EXPIRED', canSelect: false, selectedCandidateId: null },
    });
    expect(h.redis.hasKey(saboteurKey(DAY3))).toBe(false);

    // Day 3: fallback decoy, no attribution, still solvable.
    h.clock.ms = DAY3_MORNING;
    loginAs(h.identity, OTHER);
    const text = await (await h.app.request('/api/state')).text();
    const state = await readJson(new Response(text));
    const checkpoints = readCheckpoints(state['puzzle']);
    expect(hasDecoy(checkpoints, fallback)).toBe(true);
    expect(hasDecoy(checkpoints, candidateAt(day3, 1))).toBe(false);
    expect(state['sabotageAttribution']).toEqual({ mode: 'FALLBACK', saboteurUsername: null });

    await postJson(h.app, '/api/start');
    h.clock.ms = DAY3_MORNING + 55_000;
    const submit = await postJson(h.app, '/api/submit', { path: solutionForDate(DAY3) });
    expect(submit.status).toBe(200);
    expect(await readJson(submit)).toMatchObject({ status: 'completed', elapsedMs: 55_000 });
  });

  it('serves the default decoy when the champion simply never selects', async () => {
    const h = createHarness();
    const day3 = getPuzzleForUtcDate(DAY3);
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    expect((await h.service.getDailyState(CHAMP)).saboteur.status).toBe('OPEN');
    h.clock.ms = DAY3_MORNING;
    const state = await h.service.getDailyState(null);
    expect(hasDecoy(state.puzzle.checkpoints, candidateAt(day3, 0))).toBe(true);
    expect(state.sabotageAttribution).toEqual({ mode: 'FALLBACK', saboteurUsername: null });
  });

  it('rotates the champion: Day 3\'s #1 sabotages Day 5 on Day 4, and Day 1\'s champion loses the power', async () => {
    const h = createHarness();
    const day5 = getPuzzleForUtcDate('2026-12-10');
    await playDayOne(h);
    h.clock.ms = DAY2_NOON;
    await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: candidateAt(getPuzzleForUtcDate(DAY3), 1).candidateId });

    // Day 3: playerC wins. On Day 4 the window targets Day 5.
    await solveAs(h, OTHER, 25_000, DAY3_MORNING);
    h.clock.ms = Date.UTC(2026, 11, 9, 9, 0, 0);
    const asA = await h.service.getDailyState(CHAMP);
    expect(asA.saboteur).toMatchObject({
      previousUtcDate: DAY3,
      targetUtcDate: '2026-12-10',
      championUsername: 'playerC',
      isCurrentUserChampion: false,
      options: [],
    });
    const asC = await h.service.getDailyState(OTHER);
    expect(asC.saboteur).toMatchObject({ isCurrentUserChampion: true, status: 'OPEN', canSelect: true });
    expect(asC.saboteur.options.map((o) => o.candidateId)).toEqual(day5.candidates.map((c) => c.candidateId));
    const refused = await h.saboteur.submitSaboteurSelection(CHAMP, { candidateId: candidateAt(day5, 0).candidateId });
    expect(refused).toMatchObject({ ok: false, httpStatus: 403, body: { code: 'NOT_CHAMPION' } });
    const ok = await h.saboteur.submitSaboteurSelection(OTHER, { candidateId: candidateAt(day5, 2).candidateId });
    expect(ok.ok && ok.body.status).toBe('selected');
  });
});
