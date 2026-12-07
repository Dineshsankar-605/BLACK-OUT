import { GRID_SIZE, TOTAL_CELLS } from './types';
import type { BlockedEdge, CellIndex } from './types';

/** True when `cell` is an integer in `0..35`. */
export function isValidCell(cell: number): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < TOTAL_CELLS;
}

/** `index = row * 6 + col`. Throws `RangeError` when row/col are outside `0..5`. */
export function toIndex(row: number, col: number): CellIndex {
  if (
    !Number.isInteger(row) ||
    !Number.isInteger(col) ||
    row < 0 ||
    col < 0 ||
    row >= GRID_SIZE ||
    col >= GRID_SIZE
  ) {
    throw new RangeError(`Coordinate out of range: row=${row}, col=${col}`);
  }
  return row * GRID_SIZE + col;
}

export function rowOf(cell: CellIndex): number {
  return Math.floor(cell / GRID_SIZE);
}

export function colOf(cell: CellIndex): number {
  return cell % GRID_SIZE;
}

export function toCoord(cell: CellIndex): { row: number; col: number } {
  return { row: rowOf(cell), col: colOf(cell) };
}

/** Checkerboard color of a cell: `(row + col) % 2`. */
export function cellParity(cell: CellIndex): 0 | 1 {
  return (rowOf(cell) + colOf(cell)) % 2 === 0 ? 0 : 1;
}

/** True when both cells are valid and exactly one orthogonal step apart. */
export function areAdjacent(a: CellIndex, b: CellIndex): boolean {
  if (!isValidCell(a) || !isValidCell(b)) return false;
  return Math.abs(rowOf(a) - rowOf(b)) + Math.abs(colOf(a) - colOf(b)) === 1;
}

/** Canonical numeric key of an undirected edge: `min * 36 + max`. */
export function edgeKey(a: CellIndex, b: CellIndex): number {
  return a < b ? a * TOTAL_CELLS + b : b * TOTAL_CELLS + a;
}

/** Normalizes an undirected edge as `[minIndex, maxIndex]`. */
export function normalizeEdge(a: CellIndex, b: CellIndex): BlockedEdge {
  return a < b ? [a, b] : [b, a];
}

const NO_CELLS: readonly CellIndex[] = [];

function buildNeighborTable(): readonly (readonly CellIndex[])[] {
  const table: CellIndex[][] = [];
  for (let cell = 0; cell < TOTAL_CELLS; cell++) {
    const row = rowOf(cell);
    const col = colOf(cell);
    const list: CellIndex[] = [];
    // Ascending index order: up, left, right, down.
    if (row > 0) list.push(cell - GRID_SIZE);
    if (col > 0) list.push(cell - 1);
    if (col < GRID_SIZE - 1) list.push(cell + 1);
    if (row < GRID_SIZE - 1) list.push(cell + GRID_SIZE);
    table.push(list);
  }
  return table;
}

const NEIGHBOR_TABLE = buildNeighborTable();

/** Orthogonal neighbors of `cell` in ascending index order. Empty for invalid cells. */
export function neighborsOf(cell: CellIndex): readonly CellIndex[] {
  return NEIGHBOR_TABLE[cell] ?? NO_CELLS;
}

function buildAdjacentPairs(): readonly BlockedEdge[] {
  const pairs: BlockedEdge[] = [];
  for (let cell = 0; cell < TOTAL_CELLS; cell++) {
    if (colOf(cell) < GRID_SIZE - 1) pairs.push([cell, cell + 1]);
    if (rowOf(cell) < GRID_SIZE - 1) pairs.push([cell, cell + GRID_SIZE]);
  }
  return pairs;
}

const ADJACENT_PAIRS = buildAdjacentPairs();

/** All 60 undirected orthogonal adjacent pairs, normalized `[min, max]`. */
export function allAdjacentPairs(): readonly BlockedEdge[] {
  return ADJACENT_PAIRS;
}
