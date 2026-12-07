import { areAdjacent, colOf, edgeKey, isValidCell, rowOf } from './grid';
import { GRID_SIZE, TOTAL_CELLS } from './types';
import type {
  BasePuzzleDefinition,
  DefinitionErrorCode,
  DefinitionValidationResult,
  Route,
  ValidationErrorCode,
  ValidationResult,
} from './types';

const OK: ValidationResult = { valid: true };

function fail(reason: ValidationErrorCode, message: string): ValidationResult {
  return { valid: false, reason, message };
}

/**
 * Pure authoritative route validator.
 *
 * Checks, in order: length, bounds, start, end, duplicates, orthogonal
 * adjacency, blocked edges, strict ascending checkpoint order.
 * The first failing check is reported.
 *
 * Assumes `puzzle` is well-formed (see `validatePuzzleDefinition`).
 */
export function validateRoute(
  puzzle: BasePuzzleDefinition,
  path: Route
): ValidationResult {
  if (path.length !== TOTAL_CELLS) {
    return fail(
      'WRONG_LENGTH',
      `Route must contain exactly ${TOTAL_CELLS} cells, got ${path.length}.`
    );
  }

  for (let i = 0; i < path.length; i++) {
    const cell = path[i];
    if (cell === undefined || !isValidCell(cell)) {
      return fail(
        'OUT_OF_BOUNDS',
        `Step ${i} is not a valid cell index (expected an integer in 0..${TOTAL_CELLS - 1}): ${String(cell)}.`
      );
    }
  }

  if (path[0] !== puzzle.start) {
    return fail(
      'WRONG_START',
      `Route must start at cell ${puzzle.start}, got ${String(path[0])}.`
    );
  }

  if (path[TOTAL_CELLS - 1] !== puzzle.end) {
    return fail(
      'WRONG_END',
      `Route must end at cell ${puzzle.end}, got ${String(path[TOTAL_CELLS - 1])}.`
    );
  }

  const seen = new Uint8Array(TOTAL_CELLS);
  for (let i = 0; i < path.length; i++) {
    const cell = path[i];
    if (cell === undefined) continue;
    if (seen[cell] === 1) {
      return fail(
        'DUPLICATE_CELL',
        `Cell ${cell} is visited more than once (again at step ${i}).`
      );
    }
    seen[cell] = 1;
  }

  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    if (from === undefined || to === undefined) continue;
    if (!areAdjacent(from, to)) {
      const diagonal =
        Math.abs(rowOf(from) - rowOf(to)) === 1 &&
        Math.abs(colOf(from) - colOf(to)) === 1;
      return fail(
        'NOT_ADJACENT',
        `Step ${i} moves from cell ${from} to cell ${to}, which is not an orthogonal neighbor${diagonal ? ' (diagonal move)' : ''}.`
      );
    }
  }

  const blocked = new Set<number>();
  for (const [a, b] of puzzle.blockedEdges) {
    blocked.add(edgeKey(a, b));
  }
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    if (from === undefined || to === undefined) continue;
    if (blocked.has(edgeKey(from, to))) {
      return fail(
        'BLOCKED_EDGE',
        `Step ${i} crosses the blocked edge between cells ${Math.min(from, to)} and ${Math.max(from, to)}.`
      );
    }
  }

  const position = new Int32Array(TOTAL_CELLS).fill(-1);
  for (let i = 0; i < path.length; i++) {
    const cell = path[i];
    if (cell !== undefined) position[cell] = i;
  }
  const ordered = [...puzzle.checkpoints].sort((a, b) => a.number - b.number);
  let previousPosition = -1;
  let previousNumber = 0;
  for (const checkpoint of ordered) {
    const at = position[checkpoint.cell] ?? -1;
    if (at <= previousPosition) {
      return fail(
        'CHECKPOINT_ORDER',
        previousNumber === 0
          ? `Checkpoint ${checkpoint.number} (cell ${checkpoint.cell}) is not on the route.`
          : `Checkpoint ${checkpoint.number} (cell ${checkpoint.cell}) must be visited after checkpoint ${previousNumber}.`
      );
    }
    previousPosition = at;
    previousNumber = checkpoint.number;
  }

  return OK;
}

function badDefinition(
  reason: DefinitionErrorCode,
  message: string
): DefinitionValidationResult {
  return { valid: false, reason, message };
}

/**
 * Structural validation of a puzzle definition (not of a route):
 * grid size, start/end, checkpoint numbering `1..N` and overlap, and blocked
 * edge shape (adjacent, normalized `[min, max]`, no duplicates).
 */
export function validatePuzzleDefinition(
  puzzle: BasePuzzleDefinition
): DefinitionValidationResult {
  if (puzzle.gridSize !== GRID_SIZE) {
    return badDefinition(
      'BAD_GRID_SIZE',
      `gridSize must be ${GRID_SIZE}, got ${String(puzzle.gridSize)}.`
    );
  }

  if (!isValidCell(puzzle.start) || !isValidCell(puzzle.end)) {
    return badDefinition(
      'CELL_OUT_OF_BOUNDS',
      `start (${puzzle.start}) and end (${puzzle.end}) must be cells in 0..${TOTAL_CELLS - 1}.`
    );
  }
  if (puzzle.start === puzzle.end) {
    return badDefinition(
      'START_EQUALS_END',
      `start and end must differ, both are ${puzzle.start}.`
    );
  }

  const taken = new Set<number>([puzzle.start, puzzle.end]);
  const numbers: number[] = [];
  for (const checkpoint of puzzle.checkpoints) {
    if (!isValidCell(checkpoint.cell)) {
      return badDefinition(
        'CELL_OUT_OF_BOUNDS',
        `Checkpoint ${checkpoint.number} has an invalid cell: ${checkpoint.cell}.`
      );
    }
    if (taken.has(checkpoint.cell)) {
      return badDefinition(
        'CHECKPOINT_OVERLAP',
        `Checkpoint ${checkpoint.number} (cell ${checkpoint.cell}) overlaps start, end, or another checkpoint.`
      );
    }
    taken.add(checkpoint.cell);
    numbers.push(checkpoint.number);
  }
  numbers.sort((a, b) => a - b);
  for (let i = 0; i < numbers.length; i++) {
    if (numbers[i] !== i + 1) {
      return badDefinition(
        'CHECKPOINT_NUMBERING',
        `Checkpoint numbers must be exactly 1..${numbers.length}, got [${numbers.join(', ')}].`
      );
    }
  }

  const edges = new Set<number>();
  for (const [a, b] of puzzle.blockedEdges) {
    if (!isValidCell(a) || !isValidCell(b)) {
      return badDefinition(
        'CELL_OUT_OF_BOUNDS',
        `Blocked edge [${a}, ${b}] references an invalid cell.`
      );
    }
    if (!areAdjacent(a, b)) {
      return badDefinition(
        'EDGE_NOT_ADJACENT',
        `Blocked edge [${a}, ${b}] does not join orthogonally adjacent cells.`
      );
    }
    if (a > b) {
      return badDefinition(
        'EDGE_NOT_NORMALIZED',
        `Blocked edge [${a}, ${b}] must be normalized as [min, max].`
      );
    }
    const key = edgeKey(a, b);
    if (edges.has(key)) {
      return badDefinition(
        'DUPLICATE_EDGE',
        `Blocked edge [${a}, ${b}] is listed more than once.`
      );
    }
    edges.add(key);
  }

  return { valid: true };
}
