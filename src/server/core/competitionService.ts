import {
  computeCityRestoration,
  getStatusIntercom,
  selectSolveCallout,
} from '../../shared/community';
import {
  getPuzzleForUtcDate,
  toPublicPuzzle,
  validateSubmissionForBankedPuzzle,
} from '../../shared/puzzle';
import type {
  LeaderboardEntry,
  PlayerState,
  StartResponse,
  StateResponse,
  SubmitErrorBody,
  SubmitRequest,
  SubmitSuccessResponse,
} from '../../shared/gameApi';
import {
  RETENTION_SECONDS,
  completionsKey,
  leaderboardKey,
  startsKey,
} from './keys';
import { createCommunityService } from './communityService';
import type { CommunityService } from './communityService';
import type { BlackoutRedis } from './redisTypes';
import { createSaboteurService } from './saboteurService';
import type { SaboteurService } from './saboteurService';
import { getPreviousUtcDate, toUtcDateString } from './time';

/** Authenticated identity taken from the Devvit server context. Never from the client. */
export type Viewer = {
  userId: string;
  username: string;
};

export type CompetitionDeps = {
  redis: BlackoutRedis;
  /** Server clock in epoch milliseconds. */
  now: () => number;
  /** Community service for averages and the incident report. Created from the same deps if omitted. */
  community?: CommunityService;
  /** Saboteur service for the champion window and today's decoy. Created from the same deps if omitted. */
  saboteur?: SaboteurService;
};

/** The single official record written when a player first completes a day. */
export type CompletionRecord = {
  startedAtMs: number;
  completedAtMs: number;
  elapsedMs: number;
  username: string;
};

export type SubmitServiceResult =
  | { ok: true; body: SubmitSuccessResponse }
  | { ok: false; httpStatus: 400 | 409; body: SubmitErrorBody };

export type CompetitionService = {
  getDailyState(viewer: Viewer | null): Promise<StateResponse>;
  startRun(viewer: Viewer): Promise<StartResponse>;
  submitRoute(viewer: Viewer, request: SubmitRequest): Promise<SubmitServiceResult>;
};

export const LEADERBOARD_SIZE = 25;
const FALLBACK_USERNAME = 'operator';

function readNumber(source: object, key: string): number | undefined {
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readString(source: object, key: string): string | undefined {
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'string' ? value : undefined;
}

/** Parses a stored completion record, returning undefined when malformed. */
export function parseCompletionRecord(raw: string | null | undefined): CompletionRecord | undefined {
  if (raw === null || raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const startedAtMs = readNumber(parsed, 'startedAtMs');
  const completedAtMs = readNumber(parsed, 'completedAtMs');
  const elapsedMs = readNumber(parsed, 'elapsedMs');
  const username = readString(parsed, 'username');
  if (
    startedAtMs === undefined ||
    completedAtMs === undefined ||
    elapsedMs === undefined ||
    username === undefined
  ) {
    return undefined;
  }
  return { startedAtMs, completedAtMs, elapsedMs, username };
}

function parseStartedAtMs(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function createCompetitionService(deps: CompetitionDeps): CompetitionService {
  const { redis, now } = deps;
  const community = deps.community ?? createCommunityService({ redis, now });
  const saboteur = deps.saboteur ?? createSaboteurService({ redis, now });

  /**
   * Resolves "today", its puzzle, and the decoy to apply, from the server
   * clock only. The decoy is the champion's locked choice or, failing that,
   * the puzzle's verified default (see `saboteurService`).
   */
  async function loadDay(nowMs: number) {
    const utcDate = toUtcDateString(nowMs);
    const banked = getPuzzleForUtcDate(utcDate);
    const { candidate, attribution } = await saboteur.getActiveSabotageForDate(utcDate);
    return { utcDate, banked, candidate, attribution };
  }

  async function expireDailyKeys(utcDate: string): Promise<void> {
    await redis.expire(completionsKey(utcDate), RETENTION_SECONDS);
    await redis.expire(leaderboardKey(utcDate), RETENTION_SECONDS);
  }

  /**
   * Makes sure a completed player is on the leaderboard with their OFFICIAL
   * score. Idempotent: it only writes the value already in their completion
   * record, which also repairs the (tiny) window between the completion claim
   * and the leaderboard write if a request died in between.
   */
  async function ensureOnLeaderboard(
    utcDate: string,
    userId: string,
    record: CompletionRecord,
    force: boolean
  ): Promise<void> {
    if (!force) {
      const existing = await redis.zScore(leaderboardKey(utcDate), userId);
      if (existing !== undefined) return;
    }
    await redis.zAdd(leaderboardKey(utcDate), { member: userId, score: record.elapsedMs });
    await expireDailyKeys(utcDate);
  }

  async function rankOf(utcDate: string, userId: string): Promise<number | null> {
    const rank = await redis.zRank(leaderboardKey(utcDate), userId);
    return rank === undefined ? null : rank + 1;
  }

  /**
   * Top-N fastest solvers. Ranks are positions in the sorted set, so equal
   * times are ordered by member id and still get distinct, consistent ranks.
   * Raw user ids never leave the server; only stored usernames do.
   */
  async function readLeaderboard(
    utcDate: string,
    viewerUserId: string | null
  ): Promise<LeaderboardEntry[]> {
    const rows = await redis.zRange(leaderboardKey(utcDate), 0, LEADERBOARD_SIZE - 1, {
      by: 'rank',
    });
    if (rows.length === 0) return [];
    const stored = await redis.hMGet(
      completionsKey(utcDate),
      rows.map((row) => row.member)
    );
    return rows.map((row, index) => ({
      rank: index + 1,
      username: parseCompletionRecord(stored[index])?.username ?? FALLBACK_USERNAME,
      elapsedMs: row.score,
      isCurrentUser: viewerUserId !== null && row.member === viewerUserId,
    }));
  }

  async function getDailyState(viewer: Viewer | null): Promise<StateResponse> {
    const serverNowMs = now();
    const { utcDate, banked, candidate, attribution } = await loadDay(serverNowMs);

    let player: PlayerState | null = null;
    if (viewer !== null) {
      const [startedRaw, completionRaw] = await Promise.all([
        redis.hGet(startsKey(utcDate), viewer.userId),
        redis.hGet(completionsKey(utcDate), viewer.userId),
      ]);
      const completion = parseCompletionRecord(completionRaw);
      if (completion !== undefined) {
        await ensureOnLeaderboard(utcDate, viewer.userId, completion, false);
      }
      player = {
        startedAtMs: parseStartedAtMs(startedRaw) ?? completion?.startedAtMs ?? null,
        completed: completion !== undefined,
        elapsedMs: completion?.elapsedMs ?? null,
        completedAtMs: completion?.completedAtMs ?? null,
        rank: completion === undefined ? null : await rankOf(utcDate, viewer.userId),
      };
    }

    const [
      leaderboard,
      totalSolvers,
      averageElapsedMs,
      yesterdaySolvers,
      yesterdayReport,
      saboteurState,
    ] = await Promise.all([
      readLeaderboard(utcDate, viewer?.userId ?? null),
      community.getSolverCount(utcDate),
      community.getAverageElapsedMs(utcDate),
      community.getSolverCount(getPreviousUtcDate(utcDate)),
      community.getYesterdayIncidentReport(utcDate),
      saboteur.getSaboteurState(utcDate, viewer, serverNowMs),
    ]);

    const city = computeCityRestoration(totalSolvers, yesterdaySolvers);
    const solveCallout =
      player !== null && player.elapsedMs !== null && player.rank !== null
        ? selectSolveCallout({
            utcDate,
            elapsedMs: player.elapsedMs,
            rank: player.rank,
            totalSolvers,
            averageElapsedMs,
          })
        : null;

    return {
      utcDate,
      serverNowMs,
      authenticated: viewer !== null,
      username: viewer?.username ?? null,
      puzzle: toPublicPuzzle(banked, candidate, utcDate),
      player,
      leaderboard,
      totalSolvers,
      averageElapsedMs,
      city,
      solveCallout,
      intercom: getStatusIntercom(utcDate, city.code),
      yesterdayReport,
      saboteur: saboteurState,
      sabotageAttribution: attribution,
    };
  }

  async function startRun(viewer: Viewer): Promise<StartResponse> {
    const serverNowMs = now();
    const utcDate = toUtcDateString(serverNowMs);
    const key = startsKey(utcDate);

    // Atomic check-and-set: only the first call for (utcDate, userId) writes.
    const claimed = await redis.hSetNX(key, viewer.userId, String(serverNowMs));
    await redis.expire(key, RETENTION_SECONDS);

    const stored = parseStartedAtMs(await redis.hGet(key, viewer.userId));
    return {
      status: 'ok',
      utcDate,
      startedAtMs: stored ?? serverNowMs,
      alreadyStarted: claimed !== 1,
      serverNowMs,
    };
  }

  async function submitRoute(
    viewer: Viewer,
    request: SubmitRequest
  ): Promise<SubmitServiceResult> {
    const nowMs = now();
    const { utcDate, banked, candidate } = await loadDay(nowMs);

    if (request.utcDate !== undefined && request.utcDate !== utcDate) {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          status: 'error',
          code: 'DAY_ROLLOVER',
          currentUtcDate: utcDate,
          message: 'The puzzle changed. Reload to get today\'s board.',
        },
      };
    }

    const startedAtMs = parseStartedAtMs(await redis.hGet(startsKey(utcDate), viewer.userId));
    if (startedAtMs === undefined) {
      return {
        ok: false,
        httpStatus: 400,
        body: {
          status: 'error',
          code: 'NOT_STARTED',
          message: 'Start the run before submitting a route.',
        },
      };
    }

    const validation = validateSubmissionForBankedPuzzle(banked, candidate.candidateId, request.path);
    if (!validation.valid) {
      return {
        ok: false,
        httpStatus: 400,
        body: {
          status: 'error',
          code: 'INVALID_ROUTE',
          reason: validation.reason,
          message: validation.message,
        },
      };
    }

    // The route is valid. Elapsed time uses only the server's stored start and clock.
    const proposed: CompletionRecord = {
      startedAtMs,
      completedAtMs: nowMs,
      elapsedMs: Math.max(1, nowMs - startedAtMs),
      username: viewer.username,
    };

    // Atomic claim: exactly one concurrent submit can create the official record.
    const claimed = await redis.hSetNX(
      completionsKey(utcDate),
      viewer.userId,
      JSON.stringify(proposed)
    );
    let official = proposed;
    if (claimed !== 1) {
      const existing = parseCompletionRecord(
        await redis.hGet(completionsKey(utcDate), viewer.userId)
      );
      if (existing === undefined) {
        throw new Error(`Completion record for ${utcDate} is missing or corrupt.`);
      }
      official = existing;
    }

    await ensureOnLeaderboard(utcDate, viewer.userId, official, claimed === 1);

    const [rank, totalSolvers, averageElapsedMs, yesterdaySolvers, leaderboard] =
      await Promise.all([
        rankOf(utcDate, viewer.userId),
        community.getSolverCount(utcDate),
        community.getAverageElapsedMs(utcDate),
        community.getSolverCount(getPreviousUtcDate(utcDate)),
        readLeaderboard(utcDate, viewer.userId),
      ]);
    if (rank === null) {
      throw new Error(`Leaderboard entry for ${utcDate} is missing after completion.`);
    }

    const city = computeCityRestoration(totalSolvers, yesterdaySolvers);

    return {
      ok: true,
      body: {
        status: claimed === 1 ? 'completed' : 'already_completed',
        utcDate,
        elapsedMs: official.elapsedMs,
        completedAtMs: official.completedAtMs,
        rank,
        totalSolvers,
        averageElapsedMs,
        leaderboard,
        city,
        solveCallout: selectSolveCallout({
          utcDate,
          elapsedMs: official.elapsedMs,
          rank,
          totalSolvers,
          averageElapsedMs,
        }),
        intercom: getStatusIntercom(utcDate, city.code),
      },
    };
  }

  return { getDailyState, startRun, submitRoute };
}
