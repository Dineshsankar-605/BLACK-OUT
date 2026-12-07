import type {
  CityRestorationState,
  SolveCallout,
  YesterdayIncidentReport,
} from './community';
import type { PublicPuzzle, SaboteurOption, ValidationErrorCode } from './puzzle';

/**
 * Request/response contracts for the BLACKOUT endpoints.
 * Kept separate from the template's `api.ts` so both can coexist.
 */

export type SaboteurStatus = 'NO_CHAMPION' | 'OPEN' | 'LOCKED' | 'EXPIRED';

/**
 * Saboteur window for tomorrow's puzzle. Only yesterday's champion ever sees
 * `options` or `selectedCandidateId`; everyone else gets `[]` and `null`.
 */
export type SaboteurState = {
  /** Yesterday: the day whose #1 solver is the champion. */
  previousUtcDate: string;
  /** Tomorrow: the puzzle the champion may sabotage. */
  targetUtcDate: string;
  championUsername: string | null;
  isCurrentUserChampion: boolean;
  status: SaboteurStatus;
  /** Selection closes at this instant (inclusive of the cutoff itself). */
  cutoffAtMs: number;
  /** True only when `isCurrentUserChampion && status === 'OPEN'`. */
  canSelect: boolean;
  selectedCandidateId: string | null;
  options: readonly SaboteurOption[];
};

/** Who shaped today's board. Never includes candidate ids, cells, or numbers. */
export type SabotageAttribution = {
  mode: 'CHAMPION' | 'FALLBACK';
  saboteurUsername: string | null;
};

/** `POST /api/saboteur` body. Any other field is ignored by the server. */
export type SaboteurSelectRequest = {
  candidateId: string;
  utcDate?: string;
};

/** `POST /api/saboteur` success (HTTP 200). */
export type SaboteurSelectResponse = {
  status: 'selected' | 'already_selected';
  targetUtcDate: string;
  selectedCandidateId: string;
  saboteur: SaboteurState;
};

export type PlayerState = {
  startedAtMs: number | null;
  completed: boolean;
  elapsedMs: number | null;
  completedAtMs: number | null;
  /** 1-based rank on today's leaderboard, or null when not completed. */
  rank: number | null;
};

export type LeaderboardEntry = {
  rank: number;
  username: string;
  elapsedMs: number;
  isCurrentUser: boolean;
};

/** `GET /api/state` */
export type StateResponse = {
  utcDate: string;
  serverNowMs: number;
  authenticated: boolean;
  username: string | null;
  puzzle: PublicPuzzle;
  /** Null when the viewer is not authenticated. */
  player: PlayerState | null;
  /** Top 25 fastest verified solvers, ascending by elapsedMs. */
  leaderboard: LeaderboardEntry[];
  /** Verified solvers today (sorted-set cardinality). */
  totalSolvers: number;
  /** Today's average verified solve time in ms (rounded), or null with no solvers. */
  averageElapsedMs: number | null;
  /** City Restoration stage, scaled from yesterday's solver count. */
  city: CityRestorationState;
  /** The viewer's post-solve badge and line, or null when they have not solved today. */
  solveCallout: SolveCallout | null;
  /** Control-room status line (predefined copy, deterministic). */
  intercom: string;
  /** Previous UTC day's recap. Contains no puzzle or route data. */
  yesterdayReport: YesterdayIncidentReport;
  /** Saboteur window for tomorrow's puzzle (options only for the champion). */
  saboteur: SaboteurState;
  /** Whether today's decoy came from yesterday's champion or the verified default. */
  sabotageAttribution: SabotageAttribution;
};

/** `POST /api/start` */
export type StartResponse = {
  status: 'ok';
  utcDate: string;
  startedAtMs: number;
  alreadyStarted: boolean;
  serverNowMs: number;
};

/** `POST /api/submit` body. Any other field is ignored by the server. */
export type SubmitRequest = {
  path: number[];
  utcDate?: string;
};

/** `POST /api/submit` success (HTTP 200). */
export type SubmitSuccessResponse = {
  status: 'completed' | 'already_completed';
  utcDate: string;
  elapsedMs: number;
  completedAtMs: number;
  rank: number;
  totalSolvers: number;
  /** Today's average verified solve time in ms, including this solve. */
  averageElapsedMs: number | null;
  leaderboard: LeaderboardEntry[];
  /** City stage after this solve is counted. */
  city: CityRestorationState;
  /** Badge and line from the real elapsed time, rank and today's average. */
  solveCallout: SolveCallout;
  /** Control-room status line for the current city stage. */
  intercom: string;
};

/** Alias: the `POST /api/submit` success body. */
export type SubmitResponse = SubmitSuccessResponse;

export type ApiErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_PAYLOAD'
  | 'NOT_STARTED'
  | 'NOT_CHAMPION'
  | 'CUTOFF_PASSED'
  | 'INVALID_CANDIDATE'
  | 'INTERNAL_ERROR';

/** Generic error body. */
export type ApiErrorBody = {
  status: 'error';
  code: ApiErrorCode;
  message: string;
};

/** HTTP 400: the submitted route broke a rule. */
export type InvalidRouteBody = {
  status: 'error';
  code: 'INVALID_ROUTE';
  reason: ValidationErrorCode;
  message: string;
};

/** HTTP 409: the client's board is from a previous UTC day. */
export type DayRolloverBody = {
  status: 'error';
  code: 'DAY_ROLLOVER';
  currentUtcDate: string;
  message: string;
};

export type SubmitErrorBody = ApiErrorBody | InvalidRouteBody | DayRolloverBody;
