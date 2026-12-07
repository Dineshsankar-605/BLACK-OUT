import type { ApiFailure } from '../api/client';
import type { ValidationErrorCode } from '../../shared/puzzle';
import { colOf, rowOf } from '../../shared/puzzle/grid';

/** Presentation helpers shared by the control-room components. Pure functions only. */

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** `MM:SS.d`, count-up style. Negative or non-finite input shows `00:00.0`. */
export function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0;
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const tenths = Math.floor((safe % 1000) / 100);
  return `${pad2(minutes)}:${pad2(seconds)}.${tenths}`;
}

/** `HH:MM:SS` for the Saboteur cutoff countdown. */
export function formatCountdown(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

/** 1-based "row r, column c", matching the Saboteur option labels. */
export function describeCell(cell: number): string {
  return `row ${rowOf(cell) + 1}, column ${colOf(cell) + 1}`;
}

/**
 * Short diagnostic for a rejected route. Built only from the server's reason
 * code, so it can never say which node is real or fake.
 */
export function describeRouteFault(reason: ValidationErrorCode): string {
  switch (reason) {
    case 'WRONG_LENGTH':
      return 'INCOMPLETE ROUTE: ALL 36 CELLS REQUIRED';
    case 'OUT_OF_BOUNDS':
      return 'SIGNAL OFF THE GRID';
    case 'WRONG_START':
      return 'WRONG SOURCE: START AT IN';
    case 'WRONG_END':
      return 'WRONG RECEIVER: FINISH AT OUT';
    case 'DUPLICATE_CELL':
      return 'CELL REUSED: ONE PASS PER CELL';
    case 'NOT_ADJACENT':
      return 'BROKEN CONDUCTOR: STEPS MUST BE ORTHOGONAL';
    case 'BLOCKED_EDGE':
      return 'TRIPPED BREAKER CROSSED';
    case 'CHECKPOINT_ORDER':
      return 'CHECKPOINT ORDER FAULT';
  }
}

/** Plain-language text for any API failure. */
export function describeFailure(error: ApiFailure): string {
  switch (error.kind) {
    case 'network':
      return error.message;
    case 'auth_required':
      return 'SIGN IN TO REDDIT TO RECORD AN OFFICIAL TIME';
    case 'day_rollover':
      return 'UTC MIDNIGHT ROLLOVER — LOADING NEW GRID';
    case 'invalid_route':
      return describeRouteFault(error.reason);
    case 'api_error':
      return error.message;
  }
}
