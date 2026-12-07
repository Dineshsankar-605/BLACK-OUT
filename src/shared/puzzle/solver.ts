import { cellParity, neighborsOf } from './grid';
import { TOTAL_CELLS } from './types';
import type { BasePuzzleDefinition, CellIndex } from './types';
import { validatePuzzleDefinition } from './validator';

export type SolverOptions = {
  /** Stop after this many solutions. Default 2 (0 = unsolvable, 1 = unique, 2 = multiple). */
  maxSolutions?: number;
  /** Stop after visiting this many search nodes. Default 5,000,000. */
  maxNodes?: number;
};

export type SolverResult = {
  solutionCount: number;
  /**
   * True when the search stopped before exhausting the space: either
   * `maxSolutions` was reached or `maxNodes` ran out. When false, the
   * count is exact.
   */
  capped: boolean;
  solutions: number[][];
  nodesVisited: number;
};

const DEFAULT_MAX_SOLUTIONS = 2;
const DEFAULT_MAX_NODES = 5_000_000;
const NO_CELLS: readonly CellIndex[] = [];

function emptyResult(): SolverResult {
  return { solutionCount: 0, capped: false, solutions: [], nodesVisited: 0 };
}

/**
 * Independent backtracking solver.
 *
 * Reads only the puzzle definition (`start`, `end`, `checkpoints`,
 * `blockedEdges`); it shares no generation logic and never sees a solution.
 * A malformed definition (see `validatePuzzleDefinition`) yields zero solutions.
 *
 * Pruning (each is a necessary condition, so no valid solution is ever cut):
 * 1. Parity: start and end must have different checkerboard colors.
 * 2. Checkpoints must be entered in order; `end` is only entered as the 36th cell.
 * 3. Degree: every unvisited non-end cell needs a successor among unvisited
 *    cells and a predecessor among unvisited cells or the current cell. A cell
 *    adjacent to the current cell with exactly one unvisited neighbor is a
 *    forced next move; two such cells means a dead branch.
 * 4. Connectivity: all unvisited cells must be reachable from the current cell
 *    through unvisited cells.
 */
export function solvePuzzle(
  puzzle: BasePuzzleDefinition,
  options: SolverOptions = {}
): SolverResult {
  const maxSolutions = options.maxSolutions ?? DEFAULT_MAX_SOLUTIONS;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  if (!Number.isInteger(maxSolutions) || maxSolutions < 1) {
    throw new RangeError(`maxSolutions must be an integer >= 1, got ${maxSolutions}.`);
  }
  if (!Number.isInteger(maxNodes) || maxNodes < 1) {
    throw new RangeError(`maxNodes must be an integer >= 1, got ${maxNodes}.`);
  }

  if (!validatePuzzleDefinition(puzzle).valid) return emptyResult();

  const { start, end } = puzzle;

  // 1. Parity. A 36-cell path alternates colors, so its ends differ in color.
  if (cellParity(start) === cellParity(end)) return emptyResult();

  const blocked = new Uint8Array(TOTAL_CELLS * TOTAL_CELLS);
  for (const [a, b] of puzzle.blockedEdges) {
    blocked[a * TOTAL_CELLS + b] = 1;
    blocked[b * TOTAL_CELLS + a] = 1;
  }

  const open: (readonly CellIndex[])[] = [];
  for (let cell = 0; cell < TOTAL_CELLS; cell++) {
    open.push(
      neighborsOf(cell).filter((n) => blocked[cell * TOTAL_CELLS + n] !== 1)
    );
  }

  const checkpointRank = new Uint8Array(TOTAL_CELLS);
  const ordered = [...puzzle.checkpoints].sort((a, b) => a.number - b.number);
  ordered.forEach((checkpoint, i) => {
    checkpointRank[checkpoint.cell] = i + 1;
  });
  const checkpointTotal = ordered.length;

  const visited = new Uint8Array(TOTAL_CELLS);
  const reached = new Uint8Array(TOTAL_CELLS);
  const queue = new Uint8Array(TOTAL_CELLS);
  const path: number[] = [];
  const solutions: number[][] = [];
  let nodes = 0;
  let nextRank = 1;
  let stopped = false;

  const allUnvisitedReachableFrom = (current: CellIndex, remaining: number): boolean => {
    reached.fill(0);
    reached[current] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = current;
    let count = 0;
    while (head < tail) {
      const u = queue[head++] ?? 0;
      for (const w of open[u] ?? NO_CELLS) {
        if (visited[w] === 1 || reached[w] === 1) continue;
        reached[w] = 1;
        count++;
        queue[tail++] = w;
      }
    }
    return count === remaining;
  };

  const search = (current: CellIndex, count: number): void => {
    if (stopped) return;
    nodes++;
    if (nodes > maxNodes) {
      stopped = true;
      return;
    }

    if (count === TOTAL_CELLS) {
      if (current === end && nextRank === checkpointTotal + 1) {
        solutions.push([...path]);
        if (solutions.length >= maxSolutions) stopped = true;
      }
      return;
    }

    // 3. Degree / forced-move pruning.
    const remaining = TOTAL_CELLS - count;
    let forced = -1;
    for (let u = 0; u < TOTAL_CELLS; u++) {
      if (visited[u] === 1) continue;
      let unvisitedNeighbors = 0;
      let touchesCurrent = 0;
      for (const w of open[u] ?? NO_CELLS) {
        if (visited[w] !== 1) unvisitedNeighbors++;
        else if (w === current) touchesCurrent = 1;
      }
      if (u === end) {
        if (unvisitedNeighbors + touchesCurrent < 1) return;
        continue;
      }
      if (unvisitedNeighbors < 1 || unvisitedNeighbors + touchesCurrent < 2) return;
      if (touchesCurrent === 1 && unvisitedNeighbors === 1) {
        if (forced !== -1) return;
        forced = u;
      }
    }

    // 4. Connectivity.
    if (!allUnvisitedReachableFrom(current, remaining)) return;

    const moves = forced !== -1 ? [forced] : (open[current] ?? NO_CELLS);
    for (const next of moves) {
      if (visited[next] === 1) continue;
      // 2. Checkpoint order and early-end rules.
      const rank = checkpointRank[next] ?? 0;
      if (rank !== 0 && rank !== nextRank) continue;
      if (next === end && count + 1 !== TOTAL_CELLS) continue;

      visited[next] = 1;
      path.push(next);
      if (rank !== 0) nextRank++;
      search(next, count + 1);
      if (rank !== 0) nextRank--;
      path.pop();
      visited[next] = 0;
      if (stopped) return;
    }
  };

  visited[start] = 1;
  path.push(start);
  search(start, 1);

  return {
    solutionCount: solutions.length,
    capped: stopped,
    solutions,
    nodesVisited: nodes,
  };
}
