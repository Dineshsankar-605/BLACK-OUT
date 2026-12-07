import { FAST_SOLVE_MS, MARATHON_SOLVE_MS } from '../../shared/community';
import { formatElapsed } from './format';

/** Everything the shareable report is built from. Public, already-visible facts only. */
export type ShiftReportInput = {
  utcDate: string;
  elapsedMs: number;
  rank: number;
  totalSolvers: number;
  /** Today's average solve time including this player, or null when unknown. */
  averageElapsedMs: number | null;
  cityStage: number;
  cityLabel: string;
};

function wholeNumber(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function seconds(ms: number): string {
  return `${(Math.abs(ms) / 1000).toFixed(1)}s`;
}

export type Comparison = { text: string; beatAverage: boolean; opening: boolean };

/** Truthful comparison against today's average, from the same numbers the server uses. */
export function compareToAverage(
  elapsedMs: number,
  totalSolvers: number,
  averageElapsedMs: number | null
): Comparison {
  if (totalSolvers <= 1) return { text: 'Opening benchmark', beatAverage: false, opening: true };
  if (averageElapsedMs === null || !Number.isFinite(averageElapsedMs) || !Number.isFinite(elapsedMs)) {
    return { text: 'Average pending', beatAverage: false, opening: false };
  }
  const diff = averageElapsedMs - elapsedMs;
  if (diff === 0) return { text: 'Right on avg', beatAverage: true, opening: false };
  if (diff > 0) return { text: `${seconds(diff)} faster than avg`, beatAverage: true, opening: false };
  return { text: `${seconds(diff)} behind avg`, beatAverage: false, opening: false };
}

/** One speed-matched comment hook. Every hook states only what the numbers prove. */
function commentHook(elapsedMs: number, comparison: Comparison): string {
  if (elapsedMs >= MARATHON_SOLVE_MS) {
    return "It's been 84 years ⚡ Finally wired all 36 cells — tell me I wasn't alone.";
  }
  if (comparison.beatAverage) {
    return "MISSION PASSED ⚡ Beat today's avg — did the decoy node bait you?";
  }
  if (comparison.opening) {
    return 'MISSION PASSED ⚡ First clear on the board — did the decoy node bait you?';
  }
  if (elapsedMs >= FAST_SOLVE_MS) {
    return 'Scenic route complete ⚡ Did the fake node trap you too?';
  }
  return 'MISSION PASSED ⚡ Did the decoy node bait you?';
}

/**
 * Spoiler-free text for pasting into a Reddit comment. It contains the shift
 * date, official time, rank, average comparison, city stage and a comment
 * hook, and nothing about the puzzle: no cells, checkpoints, breakers, decoys,
 * routes, or puzzle ids.
 */
export function formatShiftReport(input: ShiftReportInput): string {
  const rank = Math.max(1, wholeNumber(input.rank, 1));
  const total = Math.max(rank, wholeNumber(input.totalSolvers, rank));
  const stage = Math.min(4, Math.max(1, wholeNumber(input.cityStage, 1)));
  const comparison = compareToAverage(input.elapsedMs, total, input.averageElapsedMs);
  return [
    `BLACKOUT: THE GRID IS LYING · Shift ${input.utcDate} (UTC)`,
    `Verified in ${formatElapsed(input.elapsedMs)} · Rank #${rank} of ${total}`,
    `Today's avg: ${input.averageElapsedMs === null ? '--:--.-' : formatElapsed(input.averageElapsedMs)} · ${comparison.text}`,
    `City: Stage ${stage} · ${input.cityLabel}`,
    commentHook(input.elapsedMs, comparison),
  ].join('\n');
}
