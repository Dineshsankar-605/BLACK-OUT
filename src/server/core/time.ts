import { getUtcDayIndex } from '../../shared/puzzle';

const MS_PER_DAY = 86_400_000;

/** `YYYY-MM-DD` in UTC for an epoch-millisecond timestamp. */
export function toUtcDateString(ms: number): string {
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Timestamp must be finite, got ${ms}.`);
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Timestamp is out of range: ${ms}.`);
  }
  const text = date.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new RangeError(`Timestamp is outside the supported years: ${ms}.`);
  }
  return text;
}

function shiftUtcDate(utcDate: string, days: number): string {
  // getUtcDayIndex validates the format and the calendar date.
  return toUtcDateString((getUtcDayIndex(utcDate) + days) * MS_PER_DAY);
}

/** The Saboteur selection window closes this long before the target day begins. */
export const SABOTEUR_CUTOFF_LEAD_MS = 5 * 60 * 1000;

/** Epoch milliseconds of 00:00:00.000 UTC on `utcDate`. */
export function startOfUtcDayMs(utcDate: string): number {
  return getUtcDayIndex(utcDate) * MS_PER_DAY;
}

/**
 * Selection cutoff for a target puzzle day: 5 minutes before that day starts
 * (23:55:00.000 UTC on the previous day). Selecting is allowed while
 * `nowMs < cutoff` and refused at `nowMs >= cutoff`.
 */
export function getSaboteurCutoffMs(targetUtcDate: string): number {
  return startOfUtcDayMs(targetUtcDate) - SABOTEUR_CUTOFF_LEAD_MS;
}

export function getPreviousUtcDate(utcDate: string): string {
  return shiftUtcDate(utcDate, -1);
}

export function getNextUtcDate(utcDate: string): string {
  return shiftUtcDate(utcDate, 1);
}
