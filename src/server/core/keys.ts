/**
 * Centralized Redis key builders. Every key is namespaced by UTC date:
 * `blackout:v1:{utcDate}:{name}`.
 */

const NAMESPACE = 'blackout:v1';

/** 14 days. Keeps history for the next-day Incident Report and Champion lookup. */
export const RETENTION_SECONDS = 1_209_600;

/** Hash: field = userId, value = official `startedAtMs` (decimal string). */
export function startsKey(utcDate: string): string {
  return `${NAMESPACE}:${utcDate}:starts`;
}

/** Hash: field = userId, value = JSON completion record. Written once per player. */
export function completionsKey(utcDate: string): string {
  return `${NAMESPACE}:${utcDate}:completions`;
}

/** Sorted set: member = userId, score = elapsedMs. */
export function leaderboardKey(utcDate: string): string {
  return `${NAMESPACE}:${utcDate}:lb`;
}

/** The single hash field that holds the locked Saboteur selection. */
export const SABOTEUR_SELECTION_FIELD = 'selection';

/**
 * Hash for the puzzle date being sabotaged. Field `selection` holds the JSON
 * selection record. Written once with `hSetNX` by the Saboteur service (made
 * the day before) and read by the competition service when that date is live.
 */
export function saboteurKey(utcDate: string): string {
  return `${NAMESPACE}:${utcDate}:saboteur`;
}
