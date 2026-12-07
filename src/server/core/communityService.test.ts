import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SOLVE_CALLOUT_BADGES,
  STATUS_INTERCOM_POOLS,
  YESTERDAY_RECAP_LINES,
  computeCityRestoration,
  getStatusIntercom,
} from '../../shared/community';
import { getPuzzleForUtcDate, resolveActiveCandidate, solvePuzzle } from '../../shared/puzzle';
import { createApi } from '../routes/api';
import { createCommunityService } from './communityService';
import { createCompetitionService } from './competitionService';
import type { Viewer } from './competitionService';
import { completionsKey, leaderboardKey } from './keys';
import type { BlackoutRedis, SortedSetMember } from './redisTypes';

// ---------------------------------------------------------------------------
// Strict in-memory Redis (the BlackoutRedis subset only). Yields before every
// command so concurrent callers interleave. Duplicated from the competition
// tests on purpose: test files must not import each other.
// ---------------------------------------------------------------------------

type Entry =
  | { kind: 'string'; value: string }
  | { kind: 'hash'; value: Map<string, string> }
  | { kind: 'zset'; value: Map<string, number> };

class StrictMemoryRedis implements BlackoutRedis {
  private readonly data = new Map<string, Entry>();
  private readonly ttls = new Map<string, number>();
  incrByCalls = 0;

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
    this.incrByCalls++;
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
  hasKey(key: string): boolean {
    return this.data.has(key);
  }
  stringValue(key: string): string | undefined {
    const entry = this.data.get(key);
    return entry?.kind === 'string' ? entry.value : undefined;
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const DAY_ONE = '2026-12-06';
const DAY_TWO = '2026-12-07';
const NOON = Date.UTC(2026, 11, 6, 12, 0, 0);
const DAY_TWO_START = Date.UTC(2026, 11, 7, 0, 0, 5);

type Identity = { userId: string | undefined; username: string | undefined };

function createHarness(startMs: number = NOON, step = 0) {
  const redis = new StrictMemoryRedis();
  const clock = { ms: startMs };
  const now = (): number => {
    const value = clock.ms;
    clock.ms += step;
    return value;
  };
  const community = createCommunityService({ redis, now });
  const service = createCompetitionService({ redis, now, community });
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
  return { redis, clock, community, service, identity, app };
}

type Harness = ReturnType<typeof createHarness>;

function viewer(userId: string, username = `name-${userId}`): Viewer {
  return { userId, username };
}

function loginAs(identity: Identity, userId: string | undefined, username?: string): void {
  identity.userId = userId;
  identity.username = username;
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

/** Starts at `startMs`, then submits the correct route `elapsedMs` later. */
async function solveAs(h: Harness, userId: string, elapsedMs: number, startMs: number = h.clock.ms) {
  const utcDate = new Date(startMs).toISOString().slice(0, 10);
  h.clock.ms = startMs;
  await h.service.startRun(viewer(userId));
  h.clock.ms = startMs + elapsedMs;
  const result = await h.service.submitRoute(viewer(userId), { path: solutionForDate(utcDate) });
  if (!result.ok) throw new Error(`solve failed for ${userId}: ${JSON.stringify(result.body)}`);
  return result.body;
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
// Average solve time
// ---------------------------------------------------------------------------

describe('average solve time', () => {
  it('is null with 0 solvers, in the service and in state', async () => {
    const h = createHarness();
    expect(await h.community.getAverageElapsedMs(DAY_ONE)).toBeNull();
    const state = await h.service.getDailyState(viewer('t2_a'));
    expect(state.averageElapsedMs).toBeNull();
    expect(state.totalSolvers).toBe(0);
    expect(state.solveCallout).toBeNull();
  });

  it('equals the single solver time with 1 solver', async () => {
    const h = createHarness();
    const body = await solveAs(h, 't2_a', 42_500);
    expect(body.averageElapsedMs).toBe(42_500);
    expect(await h.community.getAverageElapsedMs(DAY_ONE)).toBe(42_500);
    expect((await h.service.getDailyState(null)).averageElapsedMs).toBe(42_500);
  });

  it('is the rounded integer mean for several solvers, updating after each solve', async () => {
    const h = createHarness();
    expect((await solveAs(h, 't2_a', 20_000)).averageElapsedMs).toBe(20_000);
    expect((await solveAs(h, 't2_b', 30_001)).averageElapsedMs).toBe(25_001); // 25000.5 rounds up
    const third = await solveAs(h, 't2_c', 45_000);
    expect(third.averageElapsedMs).toBe(31_667); // 95001 / 3 = 31667
    expect(Number.isInteger(third.averageElapsedMs)).toBe(true);
    expect(third.totalSolvers).toBe(3);
    const state = await h.service.getDailyState(viewer('t2_a'));
    expect(state.averageElapsedMs).toBe(31_667);
  });

  it('never double counts a repeat submission by the same player', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 20_000);
    await solveAs(h, 't2_b', 60_000);
    const before = await h.community.getAverageElapsedMs(DAY_ONE);
    expect(before).toBe(40_000);

    // t2_a submits the correct route again much later.
    h.clock.ms += 500_000;
    const again = await h.service.submitRoute(viewer('t2_a'), { path: solutionForDate(DAY_ONE) });
    if (!again.ok) throw new Error('expected a repeat submit to succeed');
    expect(again.body.status).toBe('already_completed');
    expect(again.body.elapsedMs).toBe(20_000);
    expect(again.body.averageElapsedMs).toBe(40_000);
    expect(again.body.totalSolvers).toBe(2);
    expect(await h.community.getAverageElapsedMs(DAY_ONE)).toBe(40_000);
  });

  it('counts a player once under 5 concurrent submissions', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 30_000);
    h.clock.ms = NOON;
    await h.service.startRun(viewer('t2_b'));
    h.clock.ms = NOON + 50_000;
    const results = await Promise.all(
      Array.from({ length: 5 }, () => h.service.submitRoute(viewer('t2_b'), { path: solutionForDate(DAY_ONE) }))
    );
    for (const r of results) expect(r.ok).toBe(true);
    expect(await h.redis.zCard(leaderboardKey(DAY_ONE))).toBe(2);
    expect(await h.community.getAverageElapsedMs(DAY_ONE)).toBe(40_000);
  });

  it('keeps each UTC day separate', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 20_000);
    await solveAs(h, 't2_a', 80_000, DAY_TWO_START);
    expect(await h.community.getAverageElapsedMs(DAY_ONE)).toBe(20_000);
    expect(await h.community.getAverageElapsedMs(DAY_TWO)).toBe(80_000);
  });
});

// ---------------------------------------------------------------------------
// City scaling from yesterday's solvers
// ---------------------------------------------------------------------------

async function seedSolvers(h: Harness, utcDate: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await h.redis.zAdd(leaderboardKey(utcDate), { member: `t2_seed_${i}`, score: 40_000 + i * 1000 });
  }
}

describe('city scaling from yesterday', () => {
  it('Day 1 (no yesterday) uses the 1 / 5 / 10 baseline', async () => {
    const h = createHarness();
    const state = await h.service.getDailyState(null);
    expect(state.city).toMatchObject({
      stage: 1,
      nextStageAt: 1,
      fullPowerTarget: 10,
      scalingMode: 'DAY_1_BASELINE',
      yesterdaySolvers: 0,
    });
  });

  it('50 solvers yesterday gives goals of 4 / 18 / 40 in state and in the submit response', async () => {
    const h = createHarness(DAY_TWO_START);
    await seedSolvers(h, DAY_ONE, 50);
    const stateStart = await h.service.getDailyState(null);
    expect(stateStart.city).toMatchObject({ stage: 1, totalSolvers: 0, nextStageAt: 4, fullPowerTarget: 40, scalingMode: 'YESTERDAY_SCALED' });

    // Today is DAY_TWO. Seed today's leaderboard so the next solve lands exactly on 4 solvers.
    await seedSolvers(h, DAY_TWO, 3);
    const body = await solveAs(h, 't2_real', 45_000, DAY_TWO_START);
    expect(body.totalSolvers).toBe(4);
    expect(body.city).toEqual(computeCityRestoration(4, 50));
    expect(body.city.stage).toBe(2);
    expect(body.city.nextStageAt).toBe(18);
  });

  it('a quiet day keeps the floor and a viral day scales up', async () => {
    const quiet = createHarness(DAY_TWO_START);
    await seedSolvers(quiet, DAY_ONE, 5);
    expect((await quiet.service.getDailyState(null)).city).toMatchObject({
      fullPowerTarget: 10,
      nextStageAt: 1,
      scalingMode: 'YESTERDAY_SCALED',
    });

    const viral = createHarness(DAY_TWO_START);
    await seedSolvers(viral, DAY_ONE, 200);
    expect((await viral.service.getDailyState(null)).city).toMatchObject({
      fullPowerTarget: 160,
      nextStageAt: 16,
      yesterdaySolvers: 200,
    });
  });
});

// ---------------------------------------------------------------------------
// Yesterday's report
// ---------------------------------------------------------------------------

describe("Yesterday's Incident Report", () => {
  it('is the exact empty state when the previous day has no data', async () => {
    const h = createHarness();
    const state = await h.service.getDailyState(null);
    expect(state.yesterdayReport).toEqual({
      hasData: false,
      utcDate: '2026-12-05',
      emptyLabel: 'NO INCIDENT DATA',
      totalSolvers: 0,
      averageElapsedMs: null,
      finalCityStage: null,
      champion: null,
      decoyReveal: null,
      intercom: null,
    });
  });

  it('shows yesterday\'s official solvers, #1, average and decoy reveal on Day 2', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 38_400);
    await solveAs(h, 't2_b', 52_000);
    await solveAs(h, 't2_c', 70_000);
    h.clock.ms = DAY_TWO_START;

    const state = await h.service.getDailyState(viewer('t2_a'));
    const report = state.yesterdayReport;
    if (!report.hasData) throw new Error('expected report data');
    expect(report.utcDate).toBe(DAY_ONE);
    expect(report.totalSolvers).toBe(3);
    expect(report.averageElapsedMs).toBe(53_467); // 160400 / 3 = 53466.67
    expect(report.champion).toEqual({ username: 'name-t2_a', elapsedMs: 38_400 });
    expect(report.finalCityStage).toMatchObject({ stage: 2, code: 'EMERGENCY_POWER', scalingMode: 'DAY_1_BASELINE' });
    expect(YESTERDAY_RECAP_LINES).toContain(report.intercom);

    const fallback = resolveActiveCandidate(getPuzzleForUtcDate(DAY_ONE), null);
    expect(report.decoyReveal).toEqual({
      decoyNumber: fallback.spoofedNumber,
      label: fallback.label,
      mode: 'FALLBACK',
      saboteurUsername: null,
    });
  });

  it('names the Saboteur in the decoy reveal when the champion armed it', async () => {
    const day0 = Date.UTC(2026, 11, 5, 12, 0, 0);
    const day3Start = Date.UTC(2026, 11, 8, 0, 0, 5);
    const h = createHarness(day0);
    await solveAs(h, 't2_a', 30_000, day0);

    // Day 1: yesterday's champion t2_a arms Day 2's decoy.
    h.clock.ms = NOON;
    const options = (await h.service.getDailyState(viewer('t2_a'))).saboteur.options;
    const option = options[0];
    if (option === undefined) throw new Error('champion should see options');
    expect(await armDecoy(h, 't2_a', option.candidateId)).toBe(200);

    // Day 2 has a solver, so Day 3 has a report about Day 2.
    await solveAs(h, 't2_b', 50_000, DAY_TWO_START + 1000);
    h.clock.ms = day3Start;
    const report = (await h.service.getDailyState(null)).yesterdayReport;
    if (!report.hasData) throw new Error('expected report data');
    expect(report.utcDate).toBe(DAY_TWO);
    expect(report.decoyReveal).toMatchObject({
      mode: 'CHAMPION',
      saboteurUsername: 'name-t2_a',
      decoyNumber: option.spoofedNumber,
    });
  });

  it('breaks an exact #1 tie by the earliest submission', async () => {
    const h = createHarness();
    // Same elapsed time; t2_zed finishes first in real time, t2_abe (sorts first by id) finishes later.
    await solveAs(h, 't2_zed', 40_000, NOON);
    await solveAs(h, 't2_abe', 40_000, NOON + 30_000);
    h.clock.ms = DAY_TWO_START;
    const report = (await h.service.getDailyState(null)).yesterdayReport;
    if (!report.hasData) throw new Error('expected report data');
    expect(report.champion).toEqual({ username: 'name-t2_zed', elapsedMs: 40_000 });
    const state = await h.service.getDailyState(viewer('t2_zed'));
    expect(state.saboteur.championUsername).toBe('name-t2_zed');
    expect(state.saboteur.isCurrentUserChampion).toBe(true);
  });

  it('shows no data again after a gap day', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 30_000);
    h.clock.ms = Date.UTC(2026, 11, 8, 0, 0, 5);
    const report = (await h.service.getDailyState(null)).yesterdayReport;
    expect(report.hasData).toBe(false);
    expect(report.utcDate).toBe(DAY_TWO);
  });

  it('ignores corrupt completion records for the champion name instead of inventing data', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 30_000);
    await h.redis.hSetNX(completionsKey('2026-12-04'), 'unused', 'x');
    h.clock.ms = DAY_TWO_START;
    const report = (await h.service.getDailyState(null)).yesterdayReport;
    if (!report.hasData) throw new Error('expected report data');
    expect(report.champion?.username).toBe('name-t2_a');
  });
});

async function armDecoy(h: Harness, userId: string, candidateId: string): Promise<number> {
  loginAs(h.identity, userId, `name-${userId}`);
  const res = await postJson(h.app, '/api/saboteur', { candidateId });
  return res.status;
}

// ---------------------------------------------------------------------------
// State, submit and HTTP
// ---------------------------------------------------------------------------

describe('state and submit payloads', () => {
  it('serves the status line from the stage pool, never the callout copy', async () => {
    const h = createHarness();
    const state = await h.service.getDailyState(null);
    expect(STATUS_INTERCOM_POOLS.CITY_OFFLINE).toContain(state.intercom);
    expect(state.intercom).toBe(getStatusIntercom(DAY_ONE, 'CITY_OFFLINE'));
  });

  it('gives solved viewers a solveCallout in state and in the submit response, and nobody else', async () => {
    const h = createHarness();
    const body = await solveAs(h, 't2_a', 20_000);
    expect(body.solveCallout.tier).toBe('TOP_RUN');
    expect(Object.values(SOLVE_CALLOUT_BADGES)).toContain(body.solveCallout.badge);
    const state = await h.service.getDailyState(viewer('t2_a'));
    expect(state.solveCallout).toEqual(body.solveCallout);
    expect((await h.service.getDailyState(viewer('t2_other'))).solveCallout).toBeNull();
    expect((await h.service.getDailyState(null)).solveCallout).toBeNull();
    expect(body.intercom).not.toBe(body.solveCallout.line);
    expect(state.intercom).not.toBe(state.solveCallout?.line);
  });

  it('picks the right tier from the real run: fast, first solver, above average, scenic, marathon', async () => {
    const h = createHarness();
    expect((await solveAs(h, 't2_fast', 30_000)).solveCallout.tier).toBe('TOP_RUN');
    const h2 = createHarness();
    expect((await solveAs(h2, 't2_first', 120_000)).solveCallout.tier).toBe('FIRST_SOLVER');

    const h3 = createHarness();
    await solveAs(h3, 't2_a', 90_000);
    expect((await solveAs(h3, 't2_b', 200_000)).solveCallout.tier).toBe('SCENIC_ROUTE');
    expect((await solveAs(h3, 't2_c', 100_000)).solveCallout.tier).toBe('ABOVE_AVERAGE');

    const h4 = createHarness();
    await solveAs(h4, 't2_a', 90_000);
    const marathon = await solveAs(h4, 't2_b', 420_000);
    expect(marathon.solveCallout.tier).toBe('MARATHON');
    expect(marathon.solveCallout.badge).toBe('84 YEARS LATER · STILL COUNTS');
  });

  it('never leaks puzzle internals through state or submit', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 38_000);
    h.clock.ms = DAY_TWO_START;
    const state = await h.service.getDailyState(viewer('t2_not_champion'));
    expect(JSON.stringify(state)).not.toMatch(LEAK_PATTERN);
  });
});

describe('HTTP API after removing the vote feature', () => {
  it('has no /api/vote route', async () => {
    const h = createHarness();
    loginAs(h.identity, 't2_a', 'alice');
    const res = await postJson(h.app, '/api/vote', { verdict: 'GRID_LIED' });
    expect(res.status).toBe(404);
  });

  it('serves state without any verdict or vote fields, with averageElapsedMs', async () => {
    const h = createHarness();
    loginAs(h.identity, 't2_a', 'alice');
    const res = await h.app.request('/api/state');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/verdict|vote/i);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body['averageElapsedMs']).toBeNull();
    expect(body['solveCallout']).toBeNull();
    expect(Object.keys(body)).toEqual(
      expect.arrayContaining(['city', 'totalSolvers', 'averageElapsedMs', 'solveCallout', 'intercom', 'yesterdayReport', 'saboteur'])
    );
  });

  it('returns the average and callout from /api/submit', async () => {
    const h = createHarness();
    loginAs(h.identity, 't2_a', 'alice');
    expect((await postJson(h.app, '/api/start')).status).toBe(200);
    h.clock.ms = NOON + 75_000;
    const res = await postJson(h.app, '/api/submit', { path: solutionForDate(DAY_ONE) });
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body['averageElapsedMs']).toBe(75_000);
    expect(body['status']).toBe('completed');
    expect(body['solveCallout']).toMatchObject({ tier: 'FIRST_SOLVER' });
    expect(JSON.stringify(body)).not.toMatch(/verdict|vote/i);
  });

  it('keeps the existing leaderboard fields intact', async () => {
    const h = createHarness();
    await solveAs(h, 't2_a', 25_000);
    const state = await h.service.getDailyState(viewer('t2_a'));
    expect(state.leaderboard).toEqual([{ rank: 1, username: 'name-t2_a', elapsedMs: 25_000, isCurrentUser: true }]);
  });
});
