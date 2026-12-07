import { describe, expect, it } from 'vitest';
import {
  GRID_SIZE,
  TOTAL_CELLS,
  allAdjacentPairs,
  areAdjacent,
  cellParity,
  colOf,
  createRng,
  deriveSeed,
  edgeKey,
  generatePuzzle,
  neighborsOf,
  normalizeEdge,
  rowOf,
  seededShuffle,
  solvePuzzle,
  toCoord,
  toIndex,
  validatePuzzleDefinition,
  validateRoute,
} from './index';
import type { BasePuzzleDefinition, BlockedEdge } from './index';

/** Serpentine route: row 0 left-to-right, row 1 right-to-left, ... ends at cell 30. */
const SNAKE: readonly number[] = Array.from({ length: TOTAL_CELLS }, (_, i) => {
  const row = Math.floor(i / GRID_SIZE);
  const k = i % GRID_SIZE;
  return row * GRID_SIZE + (row % 2 === 0 ? k : GRID_SIZE - 1 - k);
});

/**
 * Hand-built board whose only solution is SNAKE. Every blocked edge is
 * necessary: removing any one of them yields at least two solutions.
 */
const FORCED_EDGES: readonly BlockedEdge[] = [
  [8, 14],
  [10, 16],
  [20, 26],
  [22, 28],
];

function makePuzzle(overrides: Partial<BasePuzzleDefinition> = {}): BasePuzzleDefinition {
  return {
    id: 'test',
    seed: 0,
    gridSize: GRID_SIZE,
    start: 0,
    end: 30,
    checkpoints: [
      { number: 1, cell: 8 },
      { number: 2, cell: 21 },
    ],
    blockedEdges: FORCED_EDGES,
    ...overrides,
  };
}

/** Puzzle with no constraints other than the endpoints. */
function openPuzzle(start: number, end: number): BasePuzzleDefinition {
  return makePuzzle({ start, end, checkpoints: [], blockedEdges: [] });
}

function failureReason(puzzle: BasePuzzleDefinition, route: readonly number[]): string {
  const result = validateRoute(puzzle, route);
  return result.valid ? 'VALID' : result.reason;
}

describe('grid helpers', () => {
  it('maps index = row * 6 + col and back', () => {
    expect(GRID_SIZE).toBe(6);
    expect(TOTAL_CELLS).toBe(36);
    expect(toIndex(0, 0)).toBe(0);
    expect(toIndex(2, 3)).toBe(15);
    expect(toIndex(5, 5)).toBe(35);
    for (let cell = 0; cell < TOTAL_CELLS; cell++) {
      expect(toIndex(rowOf(cell), colOf(cell))).toBe(cell);
    }
    expect(toCoord(14)).toEqual({ row: 2, col: 2 });
    expect(() => toIndex(6, 0)).toThrow(RangeError);
    expect(() => toIndex(0, -1)).toThrow(RangeError);
  });

  it('computes orthogonal neighbors and rejects diagonals and wrap-around', () => {
    expect(neighborsOf(0)).toEqual([1, 6]);
    expect(neighborsOf(5)).toEqual([4, 11]);
    expect(neighborsOf(7)).toEqual([1, 6, 8, 13]);
    expect(areAdjacent(5, 6)).toBe(false); // row wrap-around
    expect(areAdjacent(0, 7)).toBe(false); // diagonal
    expect(areAdjacent(0, 1)).toBe(true);
    expect(areAdjacent(0, 6)).toBe(true);
    expect(areAdjacent(0, 36)).toBe(false);
  });

  it('builds 60 normalized undirected adjacent pairs with symmetric canonical keys', () => {
    const pairs = allAdjacentPairs();
    expect(pairs).toHaveLength(60);
    for (const [a, b] of pairs) {
      expect(a).toBeLessThan(b);
      expect(areAdjacent(a, b)).toBe(true);
      expect(edgeKey(a, b)).toBe(edgeKey(b, a));
    }
    expect(new Set(pairs.map(([a, b]) => edgeKey(a, b))).size).toBe(60);
    expect(normalizeEdge(9, 3)).toEqual([3, 9]);
  });

  it('colors cells like a checkerboard', () => {
    expect(cellParity(0)).toBe(0);
    expect(cellParity(1)).toBe(1);
    expect(cellParity(6)).toBe(1);
    expect(cellParity(7)).toBe(0);
  });
});

describe('rng', () => {
  it('is deterministic per seed and stays in range', () => {
    const a = createRng(123);
    const b = createRng(123);
    const first = Array.from({ length: 20 }, () => a.next());
    const second = Array.from({ length: 20 }, () => b.next());
    expect(first).toEqual(second);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    expect(createRng(124).next()).not.toBe(createRng(123).next());
    const rng = createRng(5);
    for (let i = 0; i < 200; i++) {
      const n = rng.nextInt(7);
      expect(Number.isInteger(n) && n >= 0 && n < 7).toBe(true);
    }
  });

  it('shuffles deterministically without mutating the input', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const copy = [...items];
    const once = seededShuffle(items, createRng(9));
    const twice = seededShuffle(items, createRng(9));
    expect(items).toEqual(copy);
    expect(once).toEqual(twice);
    expect([...once].sort((x, y) => x - y)).toEqual(copy);
  });

  it('derives distinct, deterministic sub-seeds', () => {
    expect(deriveSeed(1, 0)).toBe(deriveSeed(1, 0));
    expect(deriveSeed(1, 0)).not.toBe(deriveSeed(1, 1));
    expect(deriveSeed(1, 0)).not.toBe(deriveSeed(2, 0));
  });
});

describe('validateRoute', () => {
  const puzzle = makePuzzle();

  it('accepts a valid full-coverage route', () => {
    expect(validateRoute(puzzle, SNAKE)).toEqual({ valid: true });
  });

  it('rejects partial routes and routes longer than 36', () => {
    expect(failureReason(puzzle, SNAKE.slice(0, 35))).toBe('WRONG_LENGTH');
    expect(failureReason(puzzle, [])).toBe('WRONG_LENGTH');
    expect(failureReason(puzzle, [...SNAKE, 30])).toBe('WRONG_LENGTH');
  });

  it('rejects out-of-bounds and non-integer cells', () => {
    for (const bad of [36, -1, 1.5, Number.NaN]) {
      const route = [...SNAKE];
      route[10] = bad;
      expect(failureReason(puzzle, route)).toBe('OUT_OF_BOUNDS');
    }
  });

  it('rejects a wrong start', () => {
    expect(failureReason(puzzle, [...SNAKE].reverse())).toBe('WRONG_START');
  });

  it('rejects a wrong end', () => {
    const route = [...SNAKE];
    route[34] = 30;
    route[35] = 31;
    expect(failureReason(puzzle, route)).toBe('WRONG_END');
  });

  it('rejects revisiting a cell', () => {
    const route = [...SNAKE];
    route[5] = route[4] ?? 0;
    const result = validateRoute(puzzle, route);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe('DUPLICATE_CELL');
  });

  it('rejects diagonal moves', () => {
    const rest = SNAKE.filter((cell) => cell !== 0 && cell !== 7 && cell !== 30);
    const route = [0, 7, ...rest, 30];
    expect(route).toHaveLength(TOTAL_CELLS);
    const result = validateRoute(puzzle, route);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reason).toBe('NOT_ADJACENT');
      expect(result.message).toContain('diagonal');
    }
  });

  it('rejects non-adjacent jumps and row wrap-around', () => {
    const wrap = [...SNAKE];
    // Swap cells 5 and 6 so the route steps 4 -> 6 -> 5 ... (6 is not next to 4).
    wrap[5] = 6;
    wrap[11] = 5;
    expect(failureReason(puzzle, wrap)).toBe('NOT_ADJACENT');
  });

  it('rejects crossing a blocked edge in either direction', () => {
    const forward = makePuzzle({ checkpoints: [], blockedEdges: [[2, 3]] });
    expect(failureReason(forward, SNAKE)).toBe('BLOCKED_EDGE'); // 2 -> 3
    const reversed = makePuzzle({
      start: 30,
      end: 0,
      checkpoints: [],
      blockedEdges: [[2, 3]],
    });
    expect(failureReason(reversed, [...SNAKE].reverse())).toBe('BLOCKED_EDGE'); // 3 -> 2
  });

  it('rejects checkpoints visited out of order (1 -> 3 -> 2 -> 4)', () => {
    const at = (position: number): number => SNAKE[position] ?? 0;
    const inOrder = makePuzzle({
      checkpoints: [
        { number: 1, cell: at(7) },
        { number: 2, cell: at(14) },
        { number: 3, cell: at(21) },
        { number: 4, cell: at(28) },
      ],
    });
    expect(validateRoute(inOrder, SNAKE)).toEqual({ valid: true });

    const scrambled = makePuzzle({
      checkpoints: [
        { number: 1, cell: at(7) },
        { number: 3, cell: at(14) },
        { number: 2, cell: at(21) },
        { number: 4, cell: at(28) },
      ],
    });
    expect(failureReason(scrambled, SNAKE)).toBe('CHECKPOINT_ORDER');
  });

  it('reports the first failing check in the documented order', () => {
    // Wrong length wins over everything else.
    expect(failureReason(puzzle, [99])).toBe('WRONG_LENGTH');
    // Out of bounds wins over wrong start.
    const route = [...SNAKE];
    route[0] = 40;
    expect(failureReason(puzzle, route)).toBe('OUT_OF_BOUNDS');
  });
});

describe('validatePuzzleDefinition', () => {
  it('accepts a well-formed definition', () => {
    expect(validatePuzzleDefinition(makePuzzle())).toEqual({ valid: true });
  });

  it('rejects malformed definitions', () => {
    const reason = (p: BasePuzzleDefinition): string => {
      const r = validatePuzzleDefinition(p);
      return r.valid ? 'VALID' : r.reason;
    };
    expect(reason(makePuzzle({ start: 3, end: 3 }))).toBe('START_EQUALS_END');
    expect(reason(makePuzzle({ start: 40 }))).toBe('CELL_OUT_OF_BOUNDS');
    expect(reason(makePuzzle({ checkpoints: [{ number: 1, cell: 0 }] }))).toBe('CHECKPOINT_OVERLAP');
    expect(
      reason(
        makePuzzle({
          checkpoints: [
            { number: 1, cell: 8 },
            { number: 2, cell: 8 },
          ],
        })
      )
    ).toBe('CHECKPOINT_OVERLAP');
    expect(reason(makePuzzle({ checkpoints: [{ number: 2, cell: 8 }] }))).toBe('CHECKPOINT_NUMBERING');
    expect(reason(makePuzzle({ blockedEdges: [[0, 7]] }))).toBe('EDGE_NOT_ADJACENT');
    expect(reason(makePuzzle({ blockedEdges: [[7, 6]] }))).toBe('EDGE_NOT_NORMALIZED');
    expect(
      reason(
        makePuzzle({
          blockedEdges: [
            [6, 7],
            [6, 7],
          ],
        })
      )
    ).toBe('DUPLICATE_EDGE');
  });
});

describe('solvePuzzle', () => {
  it('returns 0 solutions immediately when start and end have the same parity', () => {
    const result = solvePuzzle(openPuzzle(0, 35)); // (0,0) and (5,5)
    expect(result).toEqual({ solutionCount: 0, capped: false, solutions: [], nodesVisited: 0 });
    expect(solvePuzzle(openPuzzle(1, 6)).solutionCount).toBe(0);
  });

  it('returns 0 for a malformed definition', () => {
    expect(solvePuzzle(makePuzzle({ start: 3, end: 3 })).solutionCount).toBe(0);
    expect(solvePuzzle(makePuzzle({ blockedEdges: [[0, 7]] })).solutionCount).toBe(0);
  });

  it('returns 0 when a cell is walled off by blocked edges', () => {
    const walled = makePuzzle({
      start: 0,
      end: 5,
      checkpoints: [],
      blockedEdges: [
        [8, 14],
        [13, 14],
        [14, 15],
        [14, 20],
      ],
    });
    expect(solvePuzzle(walled).solutionCount).toBe(0);
  });

  it('distinguishes 0 / 1 / multiple and honors maxSolutions', () => {
    const open = openPuzzle(0, 5);

    const two = solvePuzzle(open);
    expect(two.solutionCount).toBe(2);
    expect(two.capped).toBe(true);
    expect(two.solutions).toHaveLength(2);
    expect(two.solutions[0]).not.toEqual(two.solutions[1]);

    const one = solvePuzzle(open, { maxSolutions: 1 });
    expect(one.solutionCount).toBe(1);
    expect(one.capped).toBe(true);
    expect(one.solutions).toHaveLength(1);

    expect(solvePuzzle(open, { maxSolutions: 5 }).solutionCount).toBe(5);

    const unique = solvePuzzle(makePuzzle());
    expect(unique.solutionCount).toBe(1);
    expect(unique.capped).toBe(false);
  });

  it('stops at maxNodes and reports capped', () => {
    const result = solvePuzzle(openPuzzle(0, 5), { maxNodes: 10 });
    expect(result.capped).toBe(true);
    expect(result.solutionCount).toBe(0);
    expect(result.nodesVisited).toBeLessThanOrEqual(11);
  });

  it('rejects invalid options', () => {
    expect(() => solvePuzzle(openPuzzle(0, 5), { maxSolutions: 0 })).toThrow(RangeError);
    expect(() => solvePuzzle(openPuzzle(0, 5), { maxSolutions: 1.5 })).toThrow(RangeError);
    expect(() => solvePuzzle(openPuzzle(0, 5), { maxNodes: 0 })).toThrow(RangeError);
  });

  it('cross-verifies: every returned solution passes validateRoute', () => {
    const puzzles = [openPuzzle(0, 5), openPuzzle(7, 20), makePuzzle()];
    for (const puzzle of puzzles) {
      const result = solvePuzzle(puzzle, { maxSolutions: 50 });
      expect(result.solutionCount).toBeGreaterThan(0);
      for (const solution of result.solutions) {
        expect(validateRoute(puzzle, solution)).toEqual({ valid: true });
      }
    }
  });

  it('matches an exhaustive enumeration filtered by validateRoute (pruning is exact)', () => {
    const pairs: [number, number][] = [
      [0, 5],
      [7, 20],
      [2, 13],
    ];
    for (const [start, end] of pairs) {
      const every = solvePuzzle(openPuzzle(start, end), { maxSolutions: 1_000_000 });
      expect(every.capped).toBe(false);
      const constrained = makePuzzle({
        start,
        end,
        checkpoints: [
          { number: 1, cell: 8 },
          { number: 2, cell: 15 },
          { number: 3, cell: 22 },
        ],
        blockedEdges: [
          [3, 4],
          [9, 10],
          [14, 20],
        ],
      });
      const expected = every.solutions.filter((route) => validateRoute(constrained, route).valid);
      const actual = solvePuzzle(constrained, { maxSolutions: 1_000_000 });
      expect(expected.length).toBeGreaterThan(0);
      expect(actual.solutionCount).toBe(expected.length);
      expect(new Set(actual.solutions.map((s) => s.join(',')))).toEqual(
        new Set(expected.map((s) => s.join(',')))
      );
    }
  });

  it('handcrafted board: unique, then >= 2 without one constraint, then 0 with a blocked path edge', () => {
    // 1. Single forced path.
    const forced = solvePuzzle(makePuzzle());
    expect(forced.solutionCount).toBe(1);
    expect(forced.capped).toBe(false);
    expect(forced.solutions[0]).toEqual([...SNAKE]);

    // 2. Remove any single constraint -> multiple solutions.
    for (const removed of FORCED_EDGES) {
      const relaxed = makePuzzle({
        blockedEdges: FORCED_EDGES.filter((edge) => edge !== removed),
      });
      const result = solvePuzzle(relaxed);
      expect(result.solutionCount).toBeGreaterThanOrEqual(2);
    }

    // 3. Block one edge of the sole path -> unsolvable.
    const broken = makePuzzle({ blockedEdges: [...FORCED_EDGES, [2, 3]] });
    expect(solvePuzzle(broken).solutionCount).toBe(0);
  });

  it('operates on any definition, e.g. a swapped checkpoint assignment (Stage 2 compatibility)', () => {
    const genuine = makePuzzle();
    const fake = makePuzzle({
      checkpoints: [
        { number: 1, cell: 21 },
        { number: 2, cell: 8 },
      ],
    });
    expect(validateRoute(genuine, SNAKE).valid).toBe(true);
    expect(validateRoute(fake, SNAKE).valid).toBe(false);
    const result = solvePuzzle(fake, { maxSolutions: 10 });
    for (const solution of result.solutions) {
      expect(validateRoute(fake, solution)).toEqual({ valid: true });
      expect(solution).not.toEqual([...SNAKE]);
    }
  });
});

describe('generatePuzzle', () => {
  const seeds = [1, 2, 3, 4, 5, 6];

  it('is deterministic per seed and differs across seeds', () => {
    const a = generatePuzzle({ seed: 42 });
    const b = generatePuzzle({ seed: 42 });
    expect(a).toEqual(b);
    expect(JSON.stringify(generatePuzzle({ seed: 1 }).puzzle)).not.toBe(
      JSON.stringify(generatePuzzle({ seed: 2 }).puzzle)
    );
  });

  it('produces well-formed, verified puzzles for several seeds', () => {
    for (const seed of seeds) {
      const generated = generatePuzzle({ seed });
      const { puzzle, solution } = generated;

      expect(puzzle.gridSize).toBe(6);
      expect(puzzle.seed).toBe(seed);
      expect(validatePuzzleDefinition(puzzle)).toEqual({ valid: true });
      expect(puzzle.start).toBe(solution[0]);
      expect(puzzle.end).toBe(solution[TOTAL_CELLS - 1]);
      expect(puzzle.start).not.toBe(puzzle.end);
      expect(puzzle.checkpoints.map((c) => c.number)).toEqual([1, 2, 3, 4]);
      expect(puzzle.blockedEdges.length).toBeGreaterThanOrEqual(2);
      expect(puzzle.blockedEdges.length).toBeLessThanOrEqual(4);

      // Blocked edges are normalized, adjacent, and never on the intended route.
      const routeEdges = new Set<number>();
      for (let i = 1; i < solution.length; i++) {
        routeEdges.add(edgeKey(solution[i - 1] ?? 0, solution[i] ?? 0));
      }
      for (const [a, b] of puzzle.blockedEdges) {
        expect(a).toBeLessThan(b);
        expect(areAdjacent(a, b)).toBe(true);
        expect(routeEdges.has(edgeKey(a, b))).toBe(false);
      }

      expect(validateRoute(puzzle, solution)).toEqual({ valid: true });
      const verdict = solvePuzzle(puzzle, { maxSolutions: 2 });
      expect(verdict.solutionCount).toBeGreaterThanOrEqual(1);
      for (const s of verdict.solutions) {
        expect(validateRoute(puzzle, s)).toEqual({ valid: true });
      }
      expect(generated.solutionCount).toBe(verdict.solutionCount);
    }
  });

  it('preferUnique: true reliably yields exactly one solution, which is the intended route', () => {
    for (const seed of [...seeds, 7, 8, 9, 10]) {
      const generated = generatePuzzle({ seed, preferUnique: true });
      expect(generated.isUnique).toBe(true);
      expect(generated.solutionCount).toBe(1);
      const verdict = solvePuzzle(generated.puzzle, { maxSolutions: 2 });
      expect(verdict.solutionCount).toBe(1);
      expect(verdict.capped).toBe(false);
      expect(verdict.solutions[0]).toEqual(generated.solution);
    }
  });

  it('preferUnique: false still returns a verified solvable puzzle', () => {
    for (const seed of seeds) {
      const generated = generatePuzzle({ seed, preferUnique: false });
      expect(generated.solutionCount).toBeGreaterThanOrEqual(1);
      expect(validateRoute(generated.puzzle, generated.solution)).toEqual({ valid: true });
      if (generated.isUnique) expect(generated.solutionCount).toBe(1);
    }
  });

  it('honors checkpointCount and blocked-edge bounds', () => {
    const one = generatePuzzle({ seed: 3, checkpointCount: 1, preferUnique: false });
    expect(one.puzzle.checkpoints).toHaveLength(1);
    const six = generatePuzzle({ seed: 3, checkpointCount: 6, preferUnique: false });
    expect(six.puzzle.checkpoints).toHaveLength(6);
    expect(validatePuzzleDefinition(six.puzzle)).toEqual({ valid: true });
    const wide = generatePuzzle({
      seed: 3,
      minBlockedEdges: 5,
      maxBlockedEdges: 6,
      preferUnique: false,
    });
    expect(wide.puzzle.blockedEdges.length).toBeGreaterThanOrEqual(5);
    expect(wide.puzzle.blockedEdges.length).toBeLessThanOrEqual(6);
  });

  it('never returns an unverified puzzle: throws a descriptive error when attempts run out', () => {
    expect(() =>
      generatePuzzle({
        seed: 1,
        minBlockedEdges: 0,
        maxBlockedEdges: 0,
        preferUnique: true,
        maxAttempts: 1,
      })
    ).toThrow(/no verified .*puzzle found for seed 1 within 1 attempts/);
  });

  it('rejects invalid options', () => {
    expect(() => generatePuzzle({ seed: 1.5 })).toThrow(RangeError);
    expect(() => generatePuzzle({ seed: 1, checkpointCount: 0 })).toThrow(RangeError);
    expect(() => generatePuzzle({ seed: 1, minBlockedEdges: 3, maxBlockedEdges: 2 })).toThrow(RangeError);
    expect(() => generatePuzzle({ seed: 1, maxAttempts: 0 })).toThrow(RangeError);
  });

  it('generates and verifies 5 consecutive unique puzzles in under 2 seconds', () => {
    const startedAt = performance.now();
    for (let seed = 100; seed < 105; seed++) {
      const generated = generatePuzzle({ seed, preferUnique: true });
      expect(generated.isUnique).toBe(true);
      expect(validateRoute(generated.puzzle, generated.solution)).toEqual({ valid: true });
    }
    expect(performance.now() - startedAt).toBeLessThan(2000);
  });
});
