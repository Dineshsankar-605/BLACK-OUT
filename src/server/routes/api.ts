import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  ApiErrorBody,
  StartResponse,
  SaboteurSelectRequest,
  SaboteurSelectResponse,
  StateResponse,
  SubmitRequest,
  SubmitSuccessResponse,
} from '../../shared/gameApi';
import { createCommunityService } from '../core/communityService';
import { createCompetitionService } from '../core/competitionService';
import { createSaboteurService } from '../core/saboteurService';
import type { Viewer } from '../core/competitionService';
import type { BlackoutRedis } from '../core/redisTypes';

/** Compile-time proof that the live Devvit `redis` client matches our narrow interface. */
const liveRedis: BlackoutRedis = redis;

/** Everything the BLACKOUT routes read from the outside world. Injectable for tests. */
export type ApiDeps = {
  redis: BlackoutRedis;
  /** Server clock in epoch milliseconds. */
  now: () => number;
  /** Authenticated Reddit user id from the Devvit server context, if any. */
  getUserId: () => string | undefined;
  /** Authenticated user's Reddit username, if any. */
  getUsername: () => Promise<string | undefined>;
};

const FALLBACK_USERNAME = 'operator';
/** Upper bound on submitted path length; real routes have exactly 36 cells. */
const MAX_PATH_LENGTH = 1000;

function liveDeps(): ApiDeps {
  return {
    redis: liveRedis,
    now: () => Date.now(),
    getUserId: () => context.userId,
    getUsername: () => reddit.getCurrentUsername(),
  };
}

/** Runtime-validates the submit body. Unknown fields are ignored on purpose. */
function parseSubmitRequest(body: unknown): SubmitRequest | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const rawPath: unknown = Reflect.get(body, 'path');
  if (!Array.isArray(rawPath) || rawPath.length > MAX_PATH_LENGTH) {
    return undefined;
  }
  const path: number[] = [];
  for (const cell of rawPath) {
    if (typeof cell !== 'number' || !Number.isInteger(cell)) return undefined;
    path.push(cell);
  }
  const rawDate: unknown = Reflect.get(body, 'utcDate');
  if (rawDate === undefined) return { path };
  if (typeof rawDate !== 'string') return undefined;
  return { path, utcDate: rawDate };
}

/** Upper bound on a candidate id string; real ids are about 15 characters. */
const MAX_CANDIDATE_ID_LENGTH = 200;

/** Runtime-validates the Saboteur body. `candidateId` must be a non-empty string. */
function parseSaboteurRequest(body: unknown): SaboteurSelectRequest | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const candidateId: unknown = Reflect.get(body, 'candidateId');
  if (
    typeof candidateId !== 'string' ||
    candidateId.length === 0 ||
    candidateId.length > MAX_CANDIDATE_ID_LENGTH
  ) {
    return undefined;
  }
  const rawDate: unknown = Reflect.get(body, 'utcDate');
  if (rawDate === undefined) return { candidateId };
  if (typeof rawDate !== 'string') return undefined;
  return { candidateId, utcDate: rawDate };
}

/**
 * Builds the API router. Defaults use the live Devvit `context`, `redis`,
 * `reddit`, and `Date.now`; tests override any of them.
 */
export function createApi(overrides: Partial<ApiDeps> = {}): Hono {
  const live = liveDeps();
  const deps: ApiDeps = {
    redis: overrides.redis ?? live.redis,
    now: overrides.now ?? live.now,
    getUserId: overrides.getUserId ?? live.getUserId,
    getUsername: overrides.getUsername ?? live.getUsername,
  };
  const saboteur = createSaboteurService({ redis: deps.redis, now: deps.now });
  const community = createCommunityService({ redis: deps.redis, now: deps.now, saboteur });
  const service = createCompetitionService({
    redis: deps.redis,
    now: deps.now,
    community,
    saboteur,
  });
  const router = new Hono();

  /** Identity comes only from the server context. Returns null when logged out. */
  async function resolveViewer(): Promise<Viewer | null> {
    const userId = deps.getUserId();
    if (!userId) return null;
    let username: string | undefined;
    try {
      username = await deps.getUsername();
    } catch (error) {
      console.error('Username lookup failed:', error);
    }
    return { userId, username: username && username.length > 0 ? username : FALLBACK_USERNAME };
  }

  const authRequired: ApiErrorBody = {
    status: 'error',
    code: 'AUTH_REQUIRED',
    message: 'Sign in to Reddit to play.',
  };

  router.onError((error, c) => {
    console.error('BLACKOUT API error:', error);
    return c.json<ApiErrorBody>(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Something went wrong.' },
      500
    );
  });

  router.get('/state', async (c) => {
    const viewer = await resolveViewer();
    return c.json<StateResponse>(await service.getDailyState(viewer), 200);
  });

  router.post('/start', async (c) => {
    const viewer = await resolveViewer();
    if (viewer === null) return c.json<ApiErrorBody>(authRequired, 401);
    return c.json<StartResponse>(await service.startRun(viewer), 200);
  });

  router.post('/submit', async (c) => {
    const viewer = await resolveViewer();
    if (viewer === null) return c.json<ApiErrorBody>(authRequired, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const request = parseSubmitRequest(body);
    if (request === undefined) {
      return c.json<ApiErrorBody>(
        {
          status: 'error',
          code: 'INVALID_PAYLOAD',
          message: 'Body must be JSON: { "path": number[], "utcDate"?: string }.',
        },
        400
      );
    }

    const result = await service.submitRoute(viewer, request);
    if (!result.ok) return c.json(result.body, result.httpStatus);
    return c.json<SubmitSuccessResponse>(result.body, 200);
  });

  router.post('/saboteur', async (c) => {
    const viewer = await resolveViewer();
    if (viewer === null) return c.json<ApiErrorBody>(authRequired, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const request = parseSaboteurRequest(body);
    if (request === undefined) {
      return c.json<ApiErrorBody>(
        {
          status: 'error',
          code: 'INVALID_PAYLOAD',
          message: 'Body must be JSON: { "candidateId": string, "utcDate"?: string }.',
        },
        400
      );
    }

    const result = await saboteur.submitSaboteurSelection(viewer, request);
    if (!result.ok) return c.json(result.body, result.httpStatus);
    return c.json<SaboteurSelectResponse>(result.body, 200);
  });

  return router;
}

/** Live router mounted by `src/server/index.ts`. */
export const api = createApi();
