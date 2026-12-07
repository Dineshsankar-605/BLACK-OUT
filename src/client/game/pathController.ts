import type { PublicPuzzle } from '../../shared/puzzle';
import { colOf, isValidCell, normalizeEdge, rowOf, toIndex } from '../../shared/puzzle/grid';
import { GRID_SIZE, TOTAL_CELLS } from '../../shared/puzzle/types';
import type { BlockedEdge } from '../../shared/puzzle/types';

/**
 * Pure path state and gesture logic for the board. No DOM, no React.
 *
 * It enforces only what the player can see and feel while drawing:
 * orthogonal steps, no revisiting, tripped breakers. Whether the finished
 * route is actually a winning one is decided by the server.
 */

/** The parts of a puzzle the controller needs. A `PublicPuzzle` satisfies this. */
export type BoardRules = Pick<PublicPuzzle, 'start' | 'blockedEdges'>;

export type PathUpdate = {
  path: number[];
  changed: boolean;
  /** Set when a breaker stopped the move. Normalized as `[min, max]`. */
  blockedEdge: BlockedEdge | null;
};

export type Direction = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT';

/** Longest straight swipe that is interpolated cell by cell. */
const MAX_SWIPE_DISTANCE = 5;

const DIRECTION_DELTAS: Record<Direction, { row: number; col: number }> = {
  UP: { row: -1, col: 0 },
  DOWN: { row: 1, col: 0 },
  LEFT: { row: 0, col: -1 },
  RIGHT: { row: 0, col: 1 },
};

function unchanged(path: readonly number[], blockedEdge: BlockedEdge | null = null): PathUpdate {
  return { path: [...path], changed: false, blockedEdge };
}

function isBlocked(rules: BoardRules, a: number, b: number): boolean {
  return rules.blockedEdges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/** A new wire that starts at the IN terminal. */
export function createInitialPath(rules: BoardRules): number[] {
  return [rules.start];
}

/** Resets the wire to the IN terminal. Callers keep the official clock running. */
export function clearPath(rules: BoardRules): number[] {
  return [rules.start];
}

/** True when the wire covers all 36 cells and ends on the OUT terminal. */
export function isRouteConnected(puzzle: Pick<PublicPuzzle, 'end'>, path: readonly number[]): boolean {
  return path.length === TOTAL_CELLS && path[path.length - 1] === puzzle.end;
}

/**
 * Moves the wire head toward `targetCell`.
 *
 * - the head itself: nothing happens;
 * - the cell before the head: the head is removed (drag-back undo);
 * - an adjacent free cell: the wire extends, unless a breaker sits on that border;
 * - a free cell 2-5 steps away in a straight line: the wire extends one cell at a
 *   time and stops cleanly before a visited cell or a breaker;
 * - anything else (diagonal, visited, off the board): nothing happens.
 */
export function stepToCell(rules: BoardRules, path: readonly number[], targetCell: number): PathUpdate {
  const head = path[path.length - 1];
  if (head === undefined) {
    return { path: createInitialPath(rules), changed: true, blockedEdge: null };
  }
  if (!isValidCell(targetCell) || targetCell === head) return unchanged(path);

  if (targetCell === path[path.length - 2]) {
    return { path: path.slice(0, -1), changed: true, blockedEdge: null };
  }
  if (path.includes(targetCell)) return unchanged(path);

  const rowDelta = rowOf(targetCell) - rowOf(head);
  const colDelta = colOf(targetCell) - colOf(head);
  const distance = Math.abs(rowDelta) + Math.abs(colDelta);
  const straight = rowDelta === 0 || colDelta === 0;
  if (!straight || distance < 1 || distance > MAX_SWIPE_DISTANCE) return unchanged(path);

  const stepRow = Math.sign(rowDelta);
  const stepCol = Math.sign(colDelta);
  const next = [...path];
  let current = head;
  let blockedEdge: BlockedEdge | null = null;
  for (let i = 0; i < distance; i++) {
    const candidate = toIndex(rowOf(current) + stepRow, colOf(current) + stepCol);
    if (next.includes(candidate)) break;
    if (isBlocked(rules, current, candidate)) {
      blockedEdge = normalizeEdge(current, candidate);
      break;
    }
    next.push(candidate);
    current = candidate;
  }
  return { path: next, changed: next.length !== path.length, blockedEdge };
}

/** Cuts the wire back to an earlier cell (including the start). Other cells are ignored. */
export function rewindToCell(path: readonly number[], targetCell: number): PathUpdate {
  const index = path.indexOf(targetCell);
  if (index === -1 || index === path.length - 1) return unchanged(path);
  return { path: path.slice(0, index + 1), changed: true, blockedEdge: null };
}

/** Removes the head cell. The start cell is never removed. */
export function undoStep(path: readonly number[]): PathUpdate {
  if (path.length <= 1) return unchanged(path);
  return { path: path.slice(0, -1), changed: true, blockedEdge: null };
}

/** Keyboard move: one cell in `direction`, within the 6x6 board, through `stepToCell`. */
export function stepByDirection(
  rules: BoardRules,
  path: readonly number[],
  direction: Direction
): PathUpdate {
  const head = path[path.length - 1];
  if (head === undefined) {
    return { path: createInitialPath(rules), changed: true, blockedEdge: null };
  }
  const delta = DIRECTION_DELTAS[direction];
  const row = rowOf(head) + delta.row;
  const col = colOf(head) + delta.col;
  if (row < 0 || col < 0 || row >= GRID_SIZE || col >= GRID_SIZE) return unchanged(path);
  return stepToCell(rules, path, toIndex(row, col));
}
