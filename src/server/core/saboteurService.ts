import {
  getPuzzleForUtcDate,
  resolveActiveCandidate,
  toSaboteurOption,
} from '../../shared/puzzle';
import type { BankedPuzzle, SaboteurOption, SpoofCandidate } from '../../shared/puzzle';
import type {
  ApiErrorBody,
  DayRolloverBody,
  SabotageAttribution,
  SaboteurSelectRequest,
  SaboteurSelectResponse,
  SaboteurState,
  SaboteurStatus,
} from '../../shared/gameApi';
import type { Viewer } from './competitionService';
import {
  RETENTION_SECONDS,
  SABOTEUR_SELECTION_FIELD,
  completionsKey,
  leaderboardKey,
  saboteurKey,
} from './keys';
import type { BlackoutRedis } from './redisTypes';
import {
  getNextUtcDate,
  getPreviousUtcDate,
  getSaboteurCutoffMs,
  toUtcDateString,
} from './time';

export type SaboteurDeps = {
  redis: BlackoutRedis;
  /** Server clock in epoch milliseconds. */
  now: () => number;
};

/** Yesterday's verified #1 solver, derived only from the stored leaderboard. */
export type Champion = {
  previousUtcDate: string;
  userId: string;
  username: string;
  /** The champion's official solve time in milliseconds. */
  elapsedMs: number;
};

/** How many leaderboard rows are inspected when resolving an exact-time tie for #1. */
const CHAMPION_TIE_WINDOW = 100;

/**
 * The one record stored in hash field `selection` of `saboteurKey(targetUtcDate)`.
 * Written with `hSetNX`, so the first valid selection is final.
 */
export type SelectionRecord = {
  candidateId: string;
  selectedByUserId: string;
  selectedByUsername: string;
  selectedAtMs: number;
  targetUtcDate: string;
};

export type ActiveSabotage = {
  candidate: SpoofCandidate;
  attribution: SabotageAttribution;
};

export type SaboteurSelectResult =
  | { ok: true; body: SaboteurSelectResponse }
  | { ok: false; httpStatus: 400 | 403 | 409; body: ApiErrorBody | DayRolloverBody };

export type SaboteurService = {
  /** #1 solver of the day before `utcDate`, or null when nobody solved it. */
  getPreviousChampion(utcDate: string): Promise<Champion | null>;
  /** Saboteur window as seen by `viewer` at `nowMs`. Options are champion-only. */
  getSaboteurState(utcDate: string, viewer: Viewer | null, nowMs: number): Promise<SaboteurState>;
  /** The decoy to apply to `utcDate`'s puzzle: the locked choice, else the verified default. */
  getActiveSabotageForDate(utcDate: string): Promise<ActiveSabotage>;
  submitSaboteurSelection(
    viewer: Viewer,
    request: SaboteurSelectRequest
  ): Promise<SaboteurSelectResult>;
};

const FALLBACK_USERNAME = 'operator';

function readString(source: object, key: string): string | undefined {
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'string' ? value : undefined;
}

function readNumber(source: object, key: string): number | undefined {
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseJsonObject(raw: string | undefined | null): object | undefined {
  if (raw === undefined || raw === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
}

/** Parses a stored selection record; undefined when missing or malformed. */
export function parseSelectionRecord(raw: string | undefined): SelectionRecord | undefined {
  const parsed = parseJsonObject(raw);
  if (parsed === undefined) return undefined;
  const candidateId = readString(parsed, 'candidateId');
  const selectedByUserId = readString(parsed, 'selectedByUserId');
  const selectedByUsername = readString(parsed, 'selectedByUsername');
  const selectedAtMs = readNumber(parsed, 'selectedAtMs');
  const targetUtcDate = readString(parsed, 'targetUtcDate');
  if (
    candidateId === undefined ||
    selectedByUserId === undefined ||
    selectedByUsername === undefined ||
    selectedAtMs === undefined ||
    targetUtcDate === undefined
  ) {
    return undefined;
  }
  return { candidateId, selectedByUserId, selectedByUsername, selectedAtMs, targetUtcDate };
}

/** Champion-only view of a puzzle's verified candidates. Carries no board data. */
export function toSaboteurOptions(puzzle: BankedPuzzle): SaboteurOption[] {
  return puzzle.candidates.map(toSaboteurOption);
}

export function createSaboteurService(deps: SaboteurDeps): SaboteurService {
  const { redis, now } = deps;

  async function getPreviousChampion(utcDate: string): Promise<Champion | null> {
    const previousUtcDate = getPreviousUtcDate(utcDate);
    const rows = await redis.zRange(leaderboardKey(previousUtcDate), 0, CHAMPION_TIE_WINDOW - 1, {
      by: 'rank',
    });
    const first = rows[0];
    if (first === undefined) return null;

    // Every solver tied with the fastest time. The earliest submission wins the tie.
    const tied = rows.filter((row) => row.score === first.score);
    const stored = await redis.hMGet(
      completionsKey(previousUtcDate),
      tied.map((row) => row.member)
    );
    let winner = first;
    let winnerRecord = parseJsonObject(stored[0]);
    let winnerAtMs =
      winnerRecord === undefined ? Number.POSITIVE_INFINITY : (readNumber(winnerRecord, 'completedAtMs') ?? Number.POSITIVE_INFINITY);
    tied.forEach((row, index) => {
      const record = parseJsonObject(stored[index]);
      const completedAtMs =
        record === undefined ? Number.POSITIVE_INFINITY : (readNumber(record, 'completedAtMs') ?? Number.POSITIVE_INFINITY);
      if (completedAtMs < winnerAtMs) {
        winner = row;
        winnerRecord = record;
        winnerAtMs = completedAtMs;
      }
    });

    const username = winnerRecord === undefined ? undefined : readString(winnerRecord, 'username');
    return {
      previousUtcDate,
      userId: winner.member,
      username: username !== undefined && username.length > 0 ? username : FALLBACK_USERNAME,
      elapsedMs: winner.score,
    };
  }

  /**
   * The locked selection for `targetUtcDate`, or undefined when absent,
   * malformed, for another date, or naming a candidate the puzzle does not have.
   */
  async function readSelection(
    targetUtcDate: string,
    puzzle: BankedPuzzle
  ): Promise<SelectionRecord | undefined> {
    const record = parseSelectionRecord(
      await redis.hGet(saboteurKey(targetUtcDate), SABOTEUR_SELECTION_FIELD)
    );
    if (record === undefined || record.targetUtcDate !== targetUtcDate) return undefined;
    if (!puzzle.candidates.some((c) => c.candidateId === record.candidateId)) return undefined;
    return record;
  }

  async function getActiveSabotageForDate(utcDate: string): Promise<ActiveSabotage> {
    const puzzle = getPuzzleForUtcDate(utcDate);
    const record = await readSelection(utcDate, puzzle);
    const chosen =
      record === undefined
        ? undefined
        : puzzle.candidates.find((c) => c.candidateId === record.candidateId);
    if (record !== undefined && chosen !== undefined) {
      return {
        candidate: chosen,
        attribution: { mode: 'CHAMPION', saboteurUsername: record.selectedByUsername },
      };
    }
    return {
      candidate: resolveActiveCandidate(puzzle, null),
      attribution: { mode: 'FALLBACK', saboteurUsername: null },
    };
  }

  async function getSaboteurState(
    utcDate: string,
    viewer: Viewer | null,
    nowMs: number
  ): Promise<SaboteurState> {
    const champion = await getPreviousChampion(utcDate);
    const targetUtcDate = getNextUtcDate(utcDate);
    const targetPuzzle = getPuzzleForUtcDate(targetUtcDate);
    const cutoffAtMs = getSaboteurCutoffMs(targetUtcDate);
    const selection = await readSelection(targetUtcDate, targetPuzzle);

    const isChampion = viewer !== null && champion !== null && champion.userId === viewer.userId;
    let status: SaboteurStatus;
    if (champion === null) status = 'NO_CHAMPION';
    else if (selection !== undefined) status = 'LOCKED';
    else if (nowMs >= cutoffAtMs) status = 'EXPIRED';
    else status = 'OPEN';

    return {
      previousUtcDate: getPreviousUtcDate(utcDate),
      targetUtcDate,
      championUsername: champion === null ? null : champion.username,
      isCurrentUserChampion: isChampion,
      status,
      cutoffAtMs,
      canSelect: isChampion && status === 'OPEN',
      // Only the champion may learn which candidate was locked or what the options are.
      selectedCandidateId: isChampion && selection !== undefined ? selection.candidateId : null,
      options: isChampion ? toSaboteurOptions(targetPuzzle) : [],
    };
  }

  async function submitSaboteurSelection(
    viewer: Viewer,
    request: SaboteurSelectRequest
  ): Promise<SaboteurSelectResult> {
    const nowMs = now();
    const utcDate = toUtcDateString(nowMs);

    if (request.utcDate !== undefined && request.utcDate !== utcDate) {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          status: 'error',
          code: 'DAY_ROLLOVER',
          currentUtcDate: utcDate,
          message: 'The day changed. Reload before selecting.',
        },
      };
    }

    // Authorization comes only from the stored leaderboard, never from the client.
    const champion = await getPreviousChampion(utcDate);
    if (champion === null || champion.userId !== viewer.userId) {
      return {
        ok: false,
        httpStatus: 403,
        body: {
          status: 'error',
          code: 'NOT_CHAMPION',
          message: "Only yesterday's champion can sabotage tomorrow's grid.",
        },
      };
    }

    const targetUtcDate = getNextUtcDate(utcDate);
    if (nowMs >= getSaboteurCutoffMs(targetUtcDate)) {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          status: 'error',
          code: 'CUTOFF_PASSED',
          message: 'The selection window is closed.',
        },
      };
    }

    const targetPuzzle = getPuzzleForUtcDate(targetUtcDate);
    const candidate = targetPuzzle.candidates.find((c) => c.candidateId === request.candidateId);
    if (candidate === undefined) {
      return {
        ok: false,
        httpStatus: 400,
        body: {
          status: 'error',
          code: 'INVALID_CANDIDATE',
          message: 'That option is not available for tomorrow.',
        },
      };
    }

    const proposed: SelectionRecord = {
      candidateId: candidate.candidateId,
      selectedByUserId: viewer.userId,
      selectedByUsername: viewer.username,
      selectedAtMs: nowMs,
      targetUtcDate,
    };

    // Atomic one-time lock: only the first writer gets 1; nobody can overwrite.
    const claimed = await redis.hSetNX(
      saboteurKey(targetUtcDate),
      SABOTEUR_SELECTION_FIELD,
      JSON.stringify(proposed)
    );
    let lockedCandidateId = proposed.candidateId;
    if (claimed === 1) {
      await redis.expire(saboteurKey(targetUtcDate), RETENTION_SECONDS);
    } else {
      const existing = await readSelection(targetUtcDate, targetPuzzle);
      if (existing === undefined) {
        throw new Error(`Saboteur selection for ${targetUtcDate} exists but is unreadable.`);
      }
      lockedCandidateId = existing.candidateId;
    }

    return {
      ok: true,
      body: {
        status: claimed === 1 ? 'selected' : 'already_selected',
        targetUtcDate,
        selectedCandidateId: lockedCandidateId,
        saboteur: await getSaboteurState(utcDate, viewer, nowMs),
      },
    };
  }

  return {
    getPreviousChampion,
    getSaboteurState,
    getActiveSabotageForDate,
    submitSaboteurSelection,
  };
}
