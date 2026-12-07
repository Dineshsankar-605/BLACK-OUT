/**
 * Core types and constants for the BLACKOUT 6x6 puzzle engine.
 *
 * Pure data only: no React, DOM, or Devvit runtime dependencies.
 *
 * Stage 2 (Spoofed Node) note: a "fake checkpoint" variant is expressed by
 * passing a different `BasePuzzleDefinition` (same start/end/blockedEdges,
 * different `checkpoints`) to `validateRoute` / `solvePuzzle`. Nothing in the
 * engine assumes a checkpoint assignment is the "genuine" one.
 */

/** Side length of the board. */
export const GRID_SIZE = 6;

/** Number of cells on the board. Cell indices are `0..35`, `index = row * 6 + col`. */
export const TOTAL_CELLS = 36;

/** Default number of numbered checkpoints. */
export const DEFAULT_CHECKPOINT_COUNT = 4;

/** A cell index in `0..TOTAL_CELLS - 1`. */
export type CellIndex = number;

/** A numbered checkpoint. Checkpoints must be visited in ascending `number` order. */
export type Checkpoint = {
  number: number;
  cell: CellIndex;
};

/**
 * An undirected blocked edge between two orthogonally adjacent cells,
 * normalized as `[minIndex, maxIndex]`.
 */
export type BlockedEdge = readonly [CellIndex, CellIndex];

/** The minimal puzzle definition every engine function operates on. */
export type BasePuzzleDefinition = {
  id: string;
  seed: number;
  gridSize: typeof GRID_SIZE;
  start: CellIndex;
  end: CellIndex;
  checkpoints: readonly Checkpoint[];
  blockedEdges: readonly BlockedEdge[];
};

/** A route is the ordered list of visited cell indices. */
export type Route = readonly CellIndex[];

/** Reasons a route can be rejected, listed in the order they are checked. */
export type ValidationErrorCode =
  | 'WRONG_LENGTH'
  | 'OUT_OF_BOUNDS'
  | 'WRONG_START'
  | 'WRONG_END'
  | 'DUPLICATE_CELL'
  | 'NOT_ADJACENT'
  | 'BLOCKED_EDGE'
  | 'CHECKPOINT_ORDER';

export type ValidationResult =
  | { valid: true }
  | { valid: false; reason: ValidationErrorCode; message: string };

/** Reasons a puzzle definition itself can be malformed. */
export type DefinitionErrorCode =
  | 'BAD_GRID_SIZE'
  | 'CELL_OUT_OF_BOUNDS'
  | 'START_EQUALS_END'
  | 'CHECKPOINT_NUMBERING'
  | 'CHECKPOINT_OVERLAP'
  | 'EDGE_NOT_ADJACENT'
  | 'EDGE_NOT_NORMALIZED'
  | 'DUPLICATE_EDGE';

export type DefinitionValidationResult =
  | { valid: true }
  | { valid: false; reason: DefinitionErrorCode; message: string };
