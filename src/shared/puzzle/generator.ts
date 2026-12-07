import {
  allAdjacentPairs,
  areAdjacent,
  edgeKey,
  neighborsOf,
  normalizeEdge,
} from './grid';
import { createRng, deriveSeed, seededShuffle } from './rng';
import type { Rng } from './rng';
import { solvePuzzle } from './solver';
import {
  DEFAULT_CHECKPOINT_COUNT,
  GRID_SIZE,
  TOTAL_CELLS,
} from './types';
import type {
  BasePuzzleDefinition,
  BlockedEdge,
  CellIndex,
  Checkpoint,
} from './types';
import { validatePuzzleDefinition, validateRoute } from './validator';

export type GeneratePuzzleOptions = {
  seed: number;
  /** Number of numbered checkpoints, `1..10`. Default 4. */
  checkpointCount?: number;
  /** Minimum blocked edges. Default 2. */
  minBlockedEdges?: number;
  /** Maximum blocked edges. Default 4. */
  maxBlockedEdges?: number;
  /** When true (default) only a puzzle verified as having exactly one solution is returned. */
  preferUnique?: boolean;
  /** Attempts (each uses a derived sub-seed) before giving up. Default 400. */
  maxAttempts?: number;
};

export type GeneratedPuzzle = {
  puzzle: BasePuzzleDefinition;
  /** The Hamiltonian route the puzzle was built around. Verified with `validateRoute`. */
  solution: number[];
  /** Solver count with `maxSolutions: 2` (2 means "two or more"). */
  solutionCount: number;
  /** True only when the solver exhausted the search and found exactly one solution. */
  isUnique: boolean;
};

const DEFAULT_MIN_BLOCKED_EDGES = 2;
const DEFAULT_MAX_BLOCKED_EDGES = 4;
const DEFAULT_MAX_ATTEMPTS = 400;
const MAX_CHECKPOINTS = 10;
const PATH_STEP_BUDGET = 20_000;

function requireInteger(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer in ${min}..${max}, got ${value}.`);
  }
}

/**
 * Seeded randomized DFS for a Hamiltonian path over all 36 cells.
 * Candidates are ordered Warnsdorff-style (fewest onward moves first, ties
 * broken by the seeded RNG). Returns null if the step budget runs out.
 */
function randomHamiltonianPath(rng: Rng): number[] | null {
  const visited = new Uint8Array(TOTAL_CELLS);
  const path: number[] = [];
  let steps = 0;

  const onwardDegree = (cell: CellIndex): number => {
    let degree = 0;
    for (const n of neighborsOf(cell)) {
      if (visited[n] !== 1) degree++;
    }
    return degree;
  };

  // After moving to `current`, every unvisited cell needs a successor and a
  // predecessor, except the final cell which needs only a predecessor.
  const viable = (current: CellIndex): boolean => {
    let weak = 0;
    for (let u = 0; u < TOTAL_CELLS; u++) {
      if (visited[u] === 1) continue;
      let degree = 0;
      for (const w of neighborsOf(u)) {
        if (visited[w] !== 1 || w === current) degree++;
      }
      if (degree === 0) return false;
      if (degree === 1) {
        weak++;
        if (weak > 1) return false;
      }
    }
    return true;
  };

  const extend = (current: CellIndex): boolean => {
    if (path.length === TOTAL_CELLS) return true;
    if (++steps > PATH_STEP_BUDGET) return false;
    const candidates = seededShuffle(
      neighborsOf(current).filter((n) => visited[n] !== 1),
      rng
    )
      .map((cell) => ({ cell, degree: onwardDegree(cell) }))
      .sort((a, b) => a.degree - b.degree);
    for (const { cell } of candidates) {
      visited[cell] = 1;
      path.push(cell);
      if ((path.length === TOTAL_CELLS || viable(cell)) && extend(cell)) return true;
      path.pop();
      visited[cell] = 0;
      if (steps > PATH_STEP_BUDGET) return false;
    }
    return false;
  };

  const first = rng.nextInt(TOTAL_CELLS);
  visited[first] = 1;
  path.push(first);
  return extend(first) ? path : null;
}

/** Places `count` checkpoints evenly along the path with +/-1 seeded jitter. */
function placeCheckpoints(path: readonly number[], count: number, rng: Rng): Checkpoint[] {
  const checkpoints: Checkpoint[] = [];
  for (let i = 1; i <= count; i++) {
    const base = Math.round((i * (TOTAL_CELLS - 1)) / (count + 1));
    const position = Math.min(TOTAL_CELLS - 2, Math.max(1, base + rng.nextInt(3) - 1));
    const cell = path[position];
    if (cell === undefined) throw new Error('Checkpoint position outside the path.');
    checkpoints.push({ number: i, cell });
  }
  return checkpoints;
}

/** Picks one edge, weighting edges whose endpoints have many grid neighbors. */
function pickWeightedEdge(candidates: readonly BlockedEdge[], rng: Rng): BlockedEdge | undefined {
  let total = 0;
  const weights = candidates.map(([a, b]) => {
    const weight = neighborsOf(a).length * neighborsOf(b).length;
    total += weight;
    return weight;
  });
  let roll = rng.next() * total;
  for (let i = 0; i < candidates.length; i++) {
    roll -= weights[i] ?? 0;
    if (roll < 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

function routeEdges(route: readonly number[]): BlockedEdge[] {
  const edges: BlockedEdge[] = [];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    if (a !== undefined && b !== undefined) edges.push(normalizeEdge(a, b));
  }
  return edges;
}

function sameRoute(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((cell, i) => cell === b[i]);
}

/**
 * Seeded puzzle generator. Deterministic for a given option set.
 *
 * Pipeline per attempt: Hamiltonian path -> start/end -> checkpoints ->
 * blocked edges (never on the path) -> verification by the independent
 * solver. The solver is only called through `solvePuzzle`; its alternate
 * solutions are used to choose which extra edge to block next.
 *
 * Throws if no verified puzzle is found within `maxAttempts`.
 */
export function generatePuzzle(options: GeneratePuzzleOptions): GeneratedPuzzle {
  const { seed } = options;
  const checkpointCount = options.checkpointCount ?? DEFAULT_CHECKPOINT_COUNT;
  const minBlocked = options.minBlockedEdges ?? DEFAULT_MIN_BLOCKED_EDGES;
  const maxBlocked = options.maxBlockedEdges ?? DEFAULT_MAX_BLOCKED_EDGES;
  const preferUnique = options.preferUnique ?? true;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

  if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, got ${seed}.`);
  requireInteger('checkpointCount', checkpointCount, 1, MAX_CHECKPOINTS);
  requireInteger('minBlockedEdges', minBlocked, 0, 60);
  requireInteger('maxBlockedEdges', maxBlocked, minBlocked, 60);
  requireInteger('maxAttempts', maxAttempts, 1, 1_000_000);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const rng = createRng(deriveSeed(seed, attempt));
    const path = randomHamiltonianPath(rng);
    if (path === null) continue;

    const start = path[0];
    const end = path[TOTAL_CELLS - 1];
    if (start === undefined || end === undefined) continue;
    const checkpoints = placeCheckpoints(path, checkpointCount, rng);

    const onPath = new Set(routeEdges(path).map(([a, b]) => edgeKey(a, b)));
    const pool = allAdjacentPairs().filter(([a, b]) => !onPath.has(edgeKey(a, b)));

    const target = preferUnique
      ? minBlocked
      : minBlocked + rng.nextInt(maxBlocked - minBlocked + 1);
    const blockedEdges: BlockedEdge[] = [];
    const chosen = new Set<number>();
    const block = (edge: BlockedEdge): void => {
      blockedEdges.push(edge);
      chosen.add(edgeKey(edge[0], edge[1]));
    };
    while (blockedEdges.length < target) {
      const edge = pickWeightedEdge(
        pool.filter(([a, b]) => !chosen.has(edgeKey(a, b))),
        rng
      );
      if (edge === undefined) break;
      block(edge);
    }

    const build = (): BasePuzzleDefinition => ({
      id: `blackout-${seed}`,
      seed,
      gridSize: GRID_SIZE,
      start,
      end,
      checkpoints,
      blockedEdges: [...blockedEdges].sort((x, y) => edgeKey(x[0], x[1]) - edgeKey(y[0], y[1])),
    });

    let puzzle = build();
    let verdict = solvePuzzle(puzzle, { maxSolutions: 2 });

    // Unique-solution refinement: block an edge used by an alternate solution
    // but not by the intended path, so the intended path stays valid.
    while (
      preferUnique &&
      verdict.solutionCount >= 2 &&
      blockedEdges.length < maxBlocked
    ) {
      const alternate = verdict.solutions.find((s) => !sameRoute(s, path));
      if (alternate === undefined) break;
      const candidates = routeEdges(alternate).filter(
        ([a, b]) => !onPath.has(edgeKey(a, b)) && !chosen.has(edgeKey(a, b))
      );
      const edge = pickWeightedEdge(candidates, rng);
      if (edge === undefined) break;
      block(edge);
      puzzle = build();
      verdict = solvePuzzle(puzzle, { maxSolutions: 2 });
    }

    const isUnique = verdict.solutionCount === 1 && !verdict.capped;
    if (verdict.solutionCount < 1) continue;
    if (preferUnique && !isUnique) continue;
    if (blockedEdges.length < minBlocked || blockedEdges.length > maxBlocked) continue;
    if (!validatePuzzleDefinition(puzzle).valid) continue;
    if (!validateRoute(puzzle, path).valid) continue;
    if (!blockedEdges.every(([a, b]) => areAdjacent(a, b))) continue;

    return { puzzle, solution: path, solutionCount: verdict.solutionCount, isUnique };
  }

  throw new Error(
    `generatePuzzle: no verified ${preferUnique ? 'unique-solution ' : ''}puzzle found for seed ${seed} within ${maxAttempts} attempts.`
  );
}
