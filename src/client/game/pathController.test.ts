import { describe, expect, it } from 'vitest';
import type { PublicPuzzle } from '../../shared/puzzle';
import type { BlockedEdge } from '../../shared/puzzle/types';
import {
  clearPath,
  createInitialPath,
  isRouteConnected,
  rewindToCell,
  stepByDirection,
  stepToCell,
  undoStep,
} from './pathController';

/** Cell index helper: `at(row, col)` with 0-based coordinates. */
function at(row: number, col: number): number {
  return row * 6 + col;
}

function makePuzzle(blockedEdges: readonly BlockedEdge[] = [], start = 0, end = 35): PublicPuzzle {
  return {
    puzzleId: 'TEST',
    utcDate: '2026-12-06',
    gridSize: 6,
    start,
    end,
    blockedEdges,
    checkpoints: [],
  };
}

describe('createInitialPath / clearPath', () => {
  it('starts the wire on the IN terminal', () => {
    expect(createInitialPath(makePuzzle([], 7))).toEqual([7]);
  });

  it('clears back to the start only', () => {
    expect(clearPath(makePuzzle([], 7))).toEqual([7]);
    expect(clearPath(makePuzzle([], 0))).toEqual([0]);
  });
});

describe('stepToCell: orthogonal stepping', () => {
  const puzzle = makePuzzle();

  it('builds a valid path one adjacent cell at a time', () => {
    let path = createInitialPath(puzzle);
    for (const cell of [1, 2, 8, 9]) {
      const result = stepToCell(puzzle, path, cell);
      expect(result.changed).toBe(true);
      expect(result.blockedEdge).toBeNull();
      path = result.path;
    }
    expect(path).toEqual([0, 1, 2, 8, 9]);
  });

  it('does not mutate the input path', () => {
    const path = [0, 1];
    const result = stepToCell(puzzle, path, 2);
    expect(path).toEqual([0, 1]);
    expect(result.path).toEqual([0, 1, 2]);
    expect(result.path).not.toBe(path);
    expect(stepToCell(puzzle, path, 0).path).not.toBe(path);
  });

  it('ignores the head cell', () => {
    expect(stepToCell(puzzle, [0, 1], 1)).toEqual({ path: [0, 1], changed: false, blockedEdge: null });
  });

  it('ignores diagonal targets', () => {
    for (const target of [at(1, 1), at(1, 0) + 2]) {
      const result = stepToCell(puzzle, [0], target);
      expect(result).toEqual({ path: [0], changed: false, blockedEdge: null });
    }
    // From the middle of the board, all four diagonals are rejected.
    const centre = at(2, 2);
    for (const target of [at(1, 1), at(1, 3), at(3, 1), at(3, 3)]) {
      expect(stepToCell(puzzle, [centre], target).changed).toBe(false);
    }
  });

  it('ignores knight-move style non-collinear targets', () => {
    expect(stepToCell(puzzle, [0], at(1, 2)).changed).toBe(false);
    expect(stepToCell(puzzle, [0], at(2, 1)).changed).toBe(false);
  });

  it('ignores invalid cells', () => {
    for (const bad of [-1, 36, 99, 1.5, Number.NaN]) {
      expect(stepToCell(puzzle, [0], bad).changed, String(bad)).toBe(false);
    }
  });

  it('never wraps from the end of one row to the start of the next', () => {
    // Cell 5 is the last column of row 0; cell 6 is the first column of row 1.
    expect(stepToCell(puzzle, [5], 6).changed).toBe(false);
    expect(stepToCell(puzzle, [6], 5).changed).toBe(false);
  });

  it('refuses to step onto a visited cell that is not the one just before the head', () => {
    const path = [0, 1, 7, 6];
    const result = stepToCell(puzzle, path, 0);
    expect(result).toEqual({ path, changed: false, blockedEdge: null });
  });

  it('treats an empty path as a fresh start', () => {
    expect(stepToCell(makePuzzle([], 3), [], 4)).toEqual({ path: [3], changed: true, blockedEdge: null });
  });
});

describe('stepToCell: tripped breakers', () => {
  it('blocks a step across a breaker and reports the normalized edge', () => {
    const puzzle = makePuzzle([[1, 2]]);
    const result = stepToCell(puzzle, [0, 1], 2);
    expect(result).toEqual({ path: [0, 1], changed: false, blockedEdge: [1, 2] });
  });

  it('blocks in both directions and always reports [min, max]', () => {
    const puzzle = makePuzzle([[8, 14]]);
    // 8 -> 14 (down)
    expect(stepToCell(puzzle, [8], 14).blockedEdge).toEqual([8, 14]);
    // 14 -> 8 (up)
    expect(stepToCell(puzzle, [14], 8).blockedEdge).toEqual([8, 14]);
    expect(stepToCell(puzzle, [14], 8).changed).toBe(false);
  });

  it('only blocks the exact seam, not other moves from the same cells', () => {
    const puzzle = makePuzzle([[1, 2]]);
    expect(stepToCell(puzzle, [1], 7).changed).toBe(true);
    expect(stepToCell(puzzle, [2], 3).changed).toBe(true);
    expect(stepToCell(puzzle, [1], 0).changed).toBe(true);
  });

  it('lets the wire reach a cell around the breaker', () => {
    const puzzle = makePuzzle([[1, 2]]);
    let path = [0, 1];
    path = stepToCell(puzzle, path, 7).path;
    path = stepToCell(puzzle, path, 8).path;
    path = stepToCell(puzzle, path, 2).path;
    expect(path).toEqual([0, 1, 7, 8, 2]);
  });
});

describe('stepToCell: straight-line fast swipe', () => {
  const puzzle = makePuzzle();

  it('fills every intermediate cell in exact order across 3 open cells', () => {
    const result = stepToCell(puzzle, [0], 3);
    expect(result).toEqual({ path: [0, 1, 2, 3], changed: true, blockedEdge: null });
  });

  it('works vertically and leftwards', () => {
    expect(stepToCell(puzzle, [at(0, 2)], at(4, 2)).path).toEqual([2, 8, 14, 20, 26]);
    expect(stepToCell(puzzle, [5], 2).path).toEqual([5, 4, 3, 2]);
    expect(stepToCell(puzzle, [at(5, 1)], at(2, 1)).path).toEqual([31, 25, 19, 13]);
  });

  it('covers the longest swipe, 5 cells, across a full row or column', () => {
    expect(stepToCell(puzzle, [0], 5).path).toEqual([0, 1, 2, 3, 4, 5]);
    expect(stepToCell(puzzle, [at(0, 5)], at(5, 5)).path).toEqual([5, 11, 17, 23, 29, 35]);
  });

  it('stops right before a breaker and reports it', () => {
    const blocked = makePuzzle([[2, 3]]);
    const result = stepToCell(blocked, [0], 5);
    expect(result.path).toEqual([0, 1, 2]);
    expect(result.changed).toBe(true);
    expect(result.blockedEdge).toEqual([2, 3]);
  });

  it('reports a breaker on the very first seam without moving', () => {
    const blocked = makePuzzle([[0, 1]]);
    expect(stepToCell(blocked, [0], 3)).toEqual({ path: [0], changed: false, blockedEdge: [0, 1] });
  });

  it('makes partial progress, then stops cleanly before an already-visited cell', () => {
    // Wire 3 -> 9 -> 8 -> 7 -> 6 -> 0 ends at 0. Swiping right along row 0 toward 5 passes
    // free cells 1 and 2, then meets visited cell 3 and must stop with no duplicate.
    const wire = [3, 9, 8, 7, 6, 0];
    const result = stepToCell(makePuzzle(), wire, 5);
    expect(result.path).toEqual([3, 9, 8, 7, 6, 0, 1, 2]);
    expect(result.changed).toBe(true);
    expect(result.blockedEdge).toBeNull();
    expect(new Set(result.path).size).toBe(result.path.length);
  });

  it('makes no progress when the very first cell of the swipe is already visited', () => {
    // Head 0 with visited neighbor 1 (not the previous cell, which is 6).
    const wire = [2, 1, 7, 6, 0];
    const result = stepToCell(makePuzzle(), wire, 4);
    expect(result).toEqual({ path: wire, changed: false, blockedEdge: null });
  });

  it('ignores a swipe whose target is already visited', () => {
    const path = [0, 1, 2, 3];
    // Target 0 is visited (and not the previous cell): no change.
    expect(stepToCell(makePuzzle(), path, 0).changed).toBe(false);
    expect(stepToCell(makePuzzle(), path, 1).changed).toBe(false);
  });

  it('ignores non-collinear and diagonal swipes', () => {
    expect(stepToCell(puzzleOpen(), [0], at(2, 2)).changed).toBe(false);
    expect(stepToCell(puzzleOpen(), [0], at(3, 1)).changed).toBe(false);
  });

  it('keeps the original path untouched when nothing moves', () => {
    const path = [0, 1];
    // Head 1, target 4: the swipe crosses 1 -> 2, which is a breaker.
    const result = stepToCell(makePuzzle([[1, 2]]), path, 4);
    expect(result).toEqual({ path: [0, 1], changed: false, blockedEdge: [1, 2] });
    expect(path).toEqual([0, 1]);
  });
});

function puzzleOpen(): PublicPuzzle {
  return makePuzzle();
}

describe('stepToCell: drag-back undo', () => {
  const puzzle = makePuzzle();

  it('pops the head when dragging back onto the cell before it', () => {
    const result = stepToCell(puzzle, [0, 1, 2], 1);
    expect(result).toEqual({ path: [0, 1], changed: true, blockedEdge: null });
  });

  it('can unwind all the way to the start but never past it', () => {
    let path = [0, 1, 2];
    path = stepToCell(puzzle, path, 1).path;
    path = stepToCell(puzzle, path, 0).path;
    expect(path).toEqual([0]);
    // Nothing is before the start, so dragging "back" is just a normal step.
    expect(stepToCell(puzzle, path, 6).path).toEqual([0, 6]);
  });

  it('undoes even when the previous seam is a breaker (a valid wire cannot contain one)', () => {
    expect(stepToCell(makePuzzle([[1, 2]]), [0, 1, 2], 1).path).toEqual([0, 1]);
  });

  it('is symmetrical with stepping forward', () => {
    const forward = stepToCell(puzzle, [0, 1], 2).path;
    expect(stepToCell(puzzle, forward, 1).path).toEqual([0, 1]);
  });
});

describe('rewindToCell', () => {
  const path = [0, 1, 2, 8, 9, 10];

  it('truncates cleanly to any earlier cell', () => {
    expect(rewindToCell(path, 2)).toEqual({ path: [0, 1, 2], changed: true, blockedEdge: null });
    expect(rewindToCell(path, 8).path).toEqual([0, 1, 2, 8]);
    expect(rewindToCell(path, 9).path).toEqual([0, 1, 2, 8, 9]);
  });

  it('can rewind all the way to the start', () => {
    expect(rewindToCell(path, 0).path).toEqual([0]);
  });

  it('ignores unvisited cells', () => {
    for (const cell of [3, 35, 11, -1, 99]) {
      expect(rewindToCell(path, cell)).toEqual({ path, changed: false, blockedEdge: null });
    }
  });

  it('ignores the head cell and does not mutate its input', () => {
    const copy = [...path];
    expect(rewindToCell(path, 10).changed).toBe(false);
    rewindToCell(path, 1);
    expect(path).toEqual(copy);
  });
});

describe('undoStep', () => {
  it('removes the head', () => {
    expect(undoStep([0, 1, 2])).toEqual({ path: [0, 1], changed: true, blockedEdge: null });
  });

  it('never removes the start', () => {
    expect(undoStep([0])).toEqual({ path: [0], changed: false, blockedEdge: null });
    let path = [4, 5, 11];
    for (let i = 0; i < 10; i++) path = undoStep(path).path;
    expect(path).toEqual([4]);
  });

  it('does not mutate its input', () => {
    const path = [0, 1, 2];
    undoStep(path);
    expect(path).toEqual([0, 1, 2]);
  });
});

describe('stepByDirection', () => {
  it('moves one cell in each direction', () => {
    const puzzle = makePuzzle();
    const centre = [at(2, 2)];
    expect(stepByDirection(puzzle, centre, 'UP').path).toEqual([14, 8]);
    expect(stepByDirection(puzzle, centre, 'DOWN').path).toEqual([14, 20]);
    expect(stepByDirection(puzzle, centre, 'LEFT').path).toEqual([14, 13]);
    expect(stepByDirection(puzzle, centre, 'RIGHT').path).toEqual([14, 15]);
  });

  it('respects the 0..5 board boundaries', () => {
    const puzzle = makePuzzle();
    expect(stepByDirection(puzzle, [0], 'UP').changed).toBe(false);
    expect(stepByDirection(puzzle, [0], 'LEFT').changed).toBe(false);
    expect(stepByDirection(puzzle, [5], 'RIGHT').changed).toBe(false);
    expect(stepByDirection(puzzle, [35], 'DOWN').changed).toBe(false);
    expect(stepByDirection(puzzle, [35], 'RIGHT').changed).toBe(false);
    // The first column does not wrap to the previous row's end.
    expect(stepByDirection(puzzle, [6], 'LEFT').changed).toBe(false);
    expect(stepByDirection(puzzle, [11], 'RIGHT').changed).toBe(false);
  });

  it('respects tripped breakers and reports the edge', () => {
    const puzzle = makePuzzle([[0, 1], [0, 6]]);
    expect(stepByDirection(puzzle, [0], 'RIGHT')).toEqual({ path: [0], changed: false, blockedEdge: [0, 1] });
    expect(stepByDirection(puzzle, [0], 'DOWN')).toEqual({ path: [0], changed: false, blockedEdge: [0, 6] });
    expect(stepByDirection(puzzle, [7], 'LEFT').changed).toBe(true);
  });

  it('undoes by reversing the last move', () => {
    const puzzle = makePuzzle();
    const forward = stepByDirection(puzzle, [0], 'RIGHT');
    expect(forward.path).toEqual([0, 1]);
    const back = stepByDirection(puzzle, forward.path, 'LEFT');
    expect(back.path).toEqual([0]);
    expect(back.changed).toBe(true);
  });

  it('does not step onto a visited cell other than the previous one', () => {
    const puzzle = makePuzzle();
    // 0 -> 1 -> 7 -> 6: moving UP from 6 lands on 0, which is visited and not the previous cell.
    const path = [0, 1, 7, 6];
    expect(stepByDirection(puzzle, path, 'UP')).toEqual({ path, changed: false, blockedEdge: null });
  });

  it('starts from the start cell when given an empty path', () => {
    expect(stepByDirection(makePuzzle([], 9), [], 'UP').path).toEqual([9]);
  });
});

describe('isRouteConnected', () => {
  it('requires all 36 cells and a head on the OUT terminal', () => {
    const puzzle = makePuzzle([], 0, 35);
    const full = Array.from({ length: 36 }, (_, i) => i);
    expect(isRouteConnected(puzzle, full)).toBe(true);
    expect(isRouteConnected(puzzle, full.slice(0, 35))).toBe(false);
    expect(isRouteConnected(puzzle, [...full.slice(0, 35), 99])).toBe(false);
    expect(isRouteConnected(makePuzzle([], 0, 5), full)).toBe(false);
    expect(isRouteConnected(puzzle, [])).toBe(false);
  });
});
