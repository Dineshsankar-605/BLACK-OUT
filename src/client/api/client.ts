import type {
  ApiErrorCode,
  SaboteurSelectResponse,
  StartResponse,
  StateResponse,
  SubmitSuccessResponse,
} from '../../shared/gameApi';
import type { ValidationErrorCode } from '../../shared/puzzle';

/**
 * Typed wrappers for the BLACKOUT endpoints. Every response is narrowed at
 * runtime (no casts) and every failure becomes a discriminated union value,
 * so callers handle 400/401/403/409/500 and network errors the same way.
 */

export type ApiFailure =
  | { kind: 'network'; message: string }
  | { kind: 'auth_required'; message: string }
  | { kind: 'day_rollover'; currentUtcDate: string; message: string }
  | { kind: 'invalid_route'; reason: ValidationErrorCode; message: string }
  | { kind: 'api_error'; status: number; code: ApiErrorCode | 'UNKNOWN'; message: string };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiFailure };

const API_ERROR_CODES: readonly ApiErrorCode[] = [
  'AUTH_REQUIRED',
  'INVALID_PAYLOAD',
  'NOT_STARTED',
  'NOT_CHAMPION',
  'CUTOFF_PASSED',
  'INVALID_CANDIDATE',
  'INTERNAL_ERROR',
];

const VALIDATION_ERROR_CODES: readonly ValidationErrorCode[] = [
  'WRONG_LENGTH',
  'OUT_OF_BOUNDS',
  'WRONG_START',
  'WRONG_END',
  'DUPLICATE_CELL',
  'NOT_ADJACENT',
  'BLOCKED_EDGE',
  'CHECKPOINT_ORDER',
];

function isApiErrorCode(value: string): value is ApiErrorCode {
  return API_ERROR_CODES.some((code) => code === value);
}

function isValidationErrorCode(value: unknown): value is ValidationErrorCode {
  return typeof value === 'string' && VALIDATION_ERROR_CODES.some((code) => code === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SABOTEUR_STATUSES: readonly string[] = ['NO_CHAMPION', 'OPEN', 'LOCKED', 'EXPIRED'];

/** The Saboteur panel renders these fields directly, so check them before they reach React state. */
function isSaboteurState(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['status'] === 'string' &&
    SABOTEUR_STATUSES.includes(value['status']) &&
    typeof value['canSelect'] === 'boolean' &&
    typeof value['isCurrentUserChampion'] === 'boolean' &&
    typeof value['cutoffAtMs'] === 'number' &&
    (value['championUsername'] === null || typeof value['championUsername'] === 'string') &&
    (value['selectedCandidateId'] === null || typeof value['selectedCandidateId'] === 'string') &&
    Array.isArray(value['options'])
  );
}

function isStateResponse(value: unknown): value is StateResponse {
  return (
    isRecord(value) &&
    typeof value['utcDate'] === 'string' &&
    typeof value['serverNowMs'] === 'number' &&
    typeof value['authenticated'] === 'boolean' &&
    typeof value['totalSolvers'] === 'number' &&
    typeof value['intercom'] === 'string' &&
    Array.isArray(value['leaderboard']) &&
    isRecord(value['puzzle']) &&
    Array.isArray(value['puzzle']['checkpoints']) &&
    Array.isArray(value['puzzle']['blockedEdges']) &&
    isRecord(value['city']) &&
    (value['averageElapsedMs'] === null || typeof value['averageElapsedMs'] === 'number') &&
    (value['solveCallout'] === null || isRecord(value['solveCallout'])) &&
    isSaboteurState(value['saboteur']) &&
    isRecord(value['yesterdayReport']) &&
    isRecord(value['sabotageAttribution'])
  );
}

function isStartResponse(value: unknown): value is StartResponse {
  return (
    isRecord(value) &&
    value['status'] === 'ok' &&
    typeof value['startedAtMs'] === 'number' &&
    typeof value['alreadyStarted'] === 'boolean' &&
    typeof value['utcDate'] === 'string'
  );
}

function isSubmitResponse(value: unknown): value is SubmitSuccessResponse {
  return (
    isRecord(value) &&
    (value['status'] === 'completed' || value['status'] === 'already_completed') &&
    typeof value['elapsedMs'] === 'number' &&
    typeof value['rank'] === 'number' &&
    typeof value['totalSolvers'] === 'number' &&
    typeof value['intercom'] === 'string' &&
    (value['averageElapsedMs'] === null || typeof value['averageElapsedMs'] === 'number') &&
    isRecord(value['solveCallout']) &&
    isRecord(value['city']) &&
    Array.isArray(value['leaderboard'])
  );
}

function isSaboteurResponse(value: unknown): value is SaboteurSelectResponse {
  return (
    isRecord(value) &&
    (value['status'] === 'selected' || value['status'] === 'already_selected') &&
    typeof value['selectedCandidateId'] === 'string' &&
    isSaboteurState(value['saboteur'])
  );
}

function toFailure(status: number, body: unknown): ApiFailure {
  const record = isRecord(body) ? body : {};
  const code = typeof record['code'] === 'string' ? record['code'] : undefined;
  const message = typeof record['message'] === 'string' ? record['message'] : 'Request failed.';

  if (status === 401 || code === 'AUTH_REQUIRED') {
    return { kind: 'auth_required', message };
  }
  if (code === 'DAY_ROLLOVER') {
    const currentUtcDate = record['currentUtcDate'];
    return {
      kind: 'day_rollover',
      currentUtcDate: typeof currentUtcDate === 'string' ? currentUtcDate : '',
      message,
    };
  }
  const reason = record['reason'];
  if (code === 'INVALID_ROUTE' && isValidationErrorCode(reason)) {
    return { kind: 'invalid_route', reason, message };
  }
  return {
    kind: 'api_error',
    status,
    code: code !== undefined && isApiErrorCode(code) ? code : 'UNKNOWN',
    message,
  };
}

/** A request that takes longer than this is abandoned and reported as a network failure. */
export const REQUEST_TIMEOUT_MS = 15_000;

const NETWORK_MESSAGE = 'Could not reach the grid. Check your connection.';
const TIMEOUT_MESSAGE = 'The grid took too long to answer. Try again.';
const CANCELLED_MESSAGE = 'Request cancelled.';

/**
 * One request, hardened:
 * - never throws or rejects (every failure is a value);
 * - an optional caller `signal` cancels it (callers check `signal.aborted`
 *   afterwards and drop the result, so a stale reply cannot overwrite newer state);
 * - a timeout aborts it;
 * - an unreadable or unexpected body becomes an `api_error`, not an exception.
 */
async function call<T>(
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
  isExpected: (value: unknown) => value is T,
  signal?: AbortSignal
): Promise<ApiResult<T>> {
  if (signal !== undefined && signal.aborted) {
    return { ok: false, error: { kind: 'network', message: CANCELLED_MESSAGE } };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const forwardAbort = (): void => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    let response: Response;
    try {
      response =
        method === 'GET'
          ? await fetch(path, { method, signal: controller.signal })
          : await fetch(path, {
              method,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body ?? {}),
              signal: controller.signal,
            });
    } catch {
      return {
        ok: false,
        error: {
          kind: 'network',
          message: timedOut ? TIMEOUT_MESSAGE : signal?.aborted ? CANCELLED_MESSAGE : NETWORK_MESSAGE,
        },
      };
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      // Includes an abort or timeout while the body was streaming in.
      if (timedOut) return { ok: false, error: { kind: 'network', message: TIMEOUT_MESSAGE } };
      if (signal?.aborted) return { ok: false, error: { kind: 'network', message: CANCELLED_MESSAGE } };
      parsed = undefined;
    }

    if (response.ok) {
      if (isExpected(parsed)) return { ok: true, data: parsed };
      return {
        ok: false,
        error: { kind: 'api_error', status: response.status, code: 'UNKNOWN', message: 'Unexpected server response.' },
      };
    }
    return { ok: false, error: toFailure(response.status, parsed) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/** `GET /api/state`. Pass a signal to cancel a request that is no longer wanted. */
export function fetchState(signal?: AbortSignal): Promise<ApiResult<StateResponse>> {
  return call('GET', '/api/state', undefined, isStateResponse, signal);
}

/** `POST /api/start`. Idempotent on the server. */
export function startRun(): Promise<ApiResult<StartResponse>> {
  return call('POST', '/api/start', {}, isStartResponse);
}

/** `POST /api/submit`. The server decides validity and time. */
export function submitRoute(
  path: readonly number[],
  utcDate: string
): Promise<ApiResult<SubmitSuccessResponse>> {
  return call('POST', '/api/submit', { path, utcDate }, isSubmitResponse);
}

/** `POST /api/saboteur` */
export function selectSaboteurCandidate(
  candidateId: string,
  utcDate: string
): Promise<ApiResult<SaboteurSelectResponse>> {
  return call('POST', '/api/saboteur', { candidateId, utcDate }, isSaboteurResponse);
}
