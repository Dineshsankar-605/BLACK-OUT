import { describe, expect, it } from 'vitest';
import {
  PUZZLE_BANK,
  SPOOF_MAX_NODES,
  areAdjacent,
  buildFakeBoard,
  findVerifiedSpoofCandidates,
  generateSpoofCandidates,
  getPuzzleForUtcDate,
  getUtcDayIndex,
  resolveActiveCandidate,
  selectSpoofCandidates,
  solvePuzzle,
  toPublicPuzzle,
  toSaboteurOption,
  validatePuzzleDefinition,
  validateRoute,
  validateSubmissionForBankedPuzzle,
  verifySpoofCandidate,
} from './index';
import type {
  BankedPuzzle,
  BasePuzzleDefinition,
  PublicPuzzle,
  SpoofCandidate,
} from './index';

function bankAt(index: number): BankedPuzzle {
  const puzzle = PUZZLE_BANK[index];
  if (puzzle === undefined) throw new Error(`No bank entry at ${index}`);
  return puzzle;
}

function candidateAt(puzzle: BankedPuzzle, index: number): SpoofCandidate {
  const candidate = puzzle.candidates[index];
  if (candidate === undefined) throw new Error(`No candidate at ${index}`);
  return candidate;
}

function cellOfNumber(base: BasePuzzleDefinition, num: number): number {
  const checkpoint = base.checkpoints.find((c) => c.number === num);
  if (checkpoint === undefined) throw new Error(`No checkpoint ${num}`);
  return checkpoint.cell;
}

function uniqueSolution(base: BasePuzzleDefinition): number[] {
  const result = solvePuzzle(base, { maxSolutions: 2, maxNodes: SPOOF_MAX_NODES });
  const solution = result.solutions[0];
  if (result.solutionCount !== 1 || result.capped || solution === undefined) {
    throw new Error(`Base puzzle ${base.id} is not uniquely solvable.`);
  }
  return solution;
}

function manualCandidate(spoofedNumber: number, fakeCell: number): SpoofCandidate {
  return { candidateId: `manual-${spoofedNumber}-${fakeCell}`, spoofedNumber, fakeCell, label: 'manual' };
}

function rejectionReason(base: BasePuzzleDefinition, candidate: SpoofCandidate, maxNodes?: number): string {
  const result =
    maxNodes === undefined
      ? verifySpoofCandidate(base, candidate)
      : verifySpoofCandidate(base, candidate, { maxNodes });
  return result.verified ? 'VERIFIED' : result.reason;
}

/** Collects every object key and array length in a JSON-like value. */
function inspectShape(value: unknown, keys: string[], arrayLengths: number[]): void {
  if (Array.isArray(value)) {
    arrayLengths.push(value.length);
    for (const item of value) inspectShape(item, keys, arrayLengths);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      inspectShape(child, keys, arrayLengths);
    }
  }
}

function expectLeakFree(publicPuzzle: PublicPuzzle, puzzle: BankedPuzzle, candidate: SpoofCandidate): void {
  expect(Object.keys(publicPuzzle).sort()).toEqual(
    ['blockedEdges', 'checkpoints', 'end', 'gridSize', 'puzzleId', 'start', 'utcDate'].sort()
  );
  const keys: string[] = [];
  inspectShape(publicPuzzle, keys, []);
  expect(keys.filter((k) => /fake|genuine|solution|candidate|route|path/i.test(k))).toEqual([]);
  expect(JSON.stringify(publicPuzzle)).not.toMatch(/fake|genuine|solution|candidate/i);

  expect(publicPuzzle.checkpoints).toHaveLength(puzzle.basePuzzle.checkpoints.length + 1);
  for (const checkpoint of publicPuzzle.checkpoints) {
    expect(Object.keys(checkpoint).sort()).toEqual(['cell', 'number']);
  }
  for (let i = 1; i < publicPuzzle.checkpoints.length; i++) {
    const a = publicPuzzle.checkpoints[i - 1];
    const b = publicPuzzle.checkpoints[i];
    if (a === undefined || b === undefined) throw new Error('missing checkpoint');
    expect(a.number - b.number || a.cell - b.cell).toBeLessThan(0);
  }
  expect(publicPuzzle.checkpoints.filter((c) => c.number === candidate.spoofedNumber)).toHaveLength(2);
  expect(publicPuzzle.checkpoints.some((c) => c.number === candidate.spoofedNumber && c.cell === candidate.fakeCell)).toBe(true);
}

describe('PUZZLE_BANK (full mathematical re-verification)', () => {
  it('has 14 puzzles with ids GRID-01..GRID-14', () => {
    expect(PUZZLE_BANK).toHaveLength(14);
    expect(PUZZLE_BANK.map((p) => p.id)).toEqual(
      Array.from({ length: 14 }, (_, i) => `GRID-${String(i + 1).padStart(2, '0')}`)
    );
  });

  it('contains no solution data anywhere', () => {
    const keys: string[] = [];
    const lengths: number[] = [];
    inspectShape(PUZZLE_BANK, keys, lengths);
    expect(keys.filter((k) => /solution|route|path/i.test(k))).toEqual([]);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(14);
  });

  for (const puzzle of PUZZLE_BANK) {
    it(`${puzzle.id}: unique base puzzle, 3 verified candidates, fallback, submissions`, () => {
      const base = puzzle.basePuzzle;

      // Base puzzle shape.
      expect(base.id).toBe(puzzle.id);
      expect(base.gridSize).toBe(6);
      expect(validatePuzzleDefinition(base)).toEqual({ valid: true });
      expect(base.checkpoints.map((c) => c.number)).toEqual([1, 2, 3, 4]);
      expect(base.blockedEdges.length).toBeGreaterThanOrEqual(2);
      expect(base.blockedEdges.length).toBeLessThanOrEqual(4);

      // Exactly one solution, proven (not capped).
      const genuine = solvePuzzle(base, { maxSolutions: 2, maxNodes: 500_000 });
      expect(genuine.solutionCount).toBe(1);
      expect(genuine.capped).toBe(false);
      const solution = uniqueSolution(base);
      expect(validateRoute(base, solution)).toEqual({ valid: true });

      // Candidate set.
      expect(puzzle.candidates).toHaveLength(3);
      expect(new Set(puzzle.candidates.map((c) => c.fakeCell)).size).toBe(3);
      expect(new Set(puzzle.candidates.map((c) => c.candidateId)).size).toBe(3);
      expect(puzzle.candidates.map((c) => c.candidateId)).toContain(puzzle.defaultCandidateId);
      expect(new Set(puzzle.candidates.map((c) => c.spoofedNumber)).size).toBeGreaterThanOrEqual(2);
      expect(resolveActiveCandidate(puzzle, puzzle.defaultCandidateId).candidateId).toBe(puzzle.defaultCandidateId);

      for (const candidate of puzzle.candidates) {
        // Independent re-solve of the forced-fake board.
        const fakeBoard = buildFakeBoard(base, candidate);
        if (fakeBoard === undefined) throw new Error('fake board missing');
        const fake = solvePuzzle(fakeBoard, { maxSolutions: 1, maxNodes: 500_000 });
        expect(fake.solutionCount).toBe(0);
        expect(fake.capped).toBe(false);

        const verdict = verifySpoofCandidate(base, candidate);
        expect(verdict.verified).toBe(true);

        // The fake board differs only in the spoofed checkpoint's cell.
        expect(fakeBoard.start).toBe(base.start);
        expect(fakeBoard.end).toBe(base.end);
        expect(fakeBoard.blockedEdges).toEqual(base.blockedEdges);
        for (const checkpoint of fakeBoard.checkpoints) {
          const expected = checkpoint.number === candidate.spoofedNumber ? candidate.fakeCell : cellOfNumber(base, checkpoint.number);
          expect(checkpoint.cell).toBe(expected);
        }

        // Decoy is an ordinary cell: not start/end/any genuine checkpoint, not hugging the genuine node.
        expect(candidate.fakeCell).not.toBe(base.start);
        expect(candidate.fakeCell).not.toBe(base.end);
        expect(base.checkpoints.map((c) => c.cell)).not.toContain(candidate.fakeCell);
        expect(areAdjacent(candidate.fakeCell, cellOfNumber(base, candidate.spoofedNumber))).toBe(false);

        // The genuine solution crosses fakeCell as an ordinary tile and is still accepted.
        expect(solution).toContain(candidate.fakeCell);
        expect(validateSubmissionForBankedPuzzle(puzzle, candidate.candidateId, solution)).toEqual({ valid: true });
        // ...and it is not a route for the forced-fake board.
        expect(validateRoute(fakeBoard, solution).valid).toBe(false);

        expectLeakFree(toPublicPuzzle(puzzle, candidate, '2026-12-06'), puzzle, candidate);
      }
    });
  }
});

describe('verifySpoofCandidate', () => {
  const puzzle = bankAt(0);
  const base = puzzle.basePuzzle;

  it('rejects a fakeCell equal to start, end, or any genuine checkpoint', () => {
    const occupied = [base.start, base.end, ...base.checkpoints.map((c) => c.cell)];
    for (const cell of occupied) {
      expect(rejectionReason(base, manualCandidate(2, cell))).toBe('FAKE_CELL_OVERLAP');
    }
    // Including the genuine cell of the spoofed number itself.
    expect(rejectionReason(base, manualCandidate(3, cellOfNumber(base, 3)))).toBe('FAKE_CELL_OVERLAP');
  });

  it('rejects invalid cells and unknown checkpoint numbers', () => {
    for (const cell of [36, -1, 1.5, Number.NaN]) {
      expect(rejectionReason(base, manualCandidate(2, cell))).toBe('FAKE_CELL_OUT_OF_BOUNDS');
    }
    expect(rejectionReason(base, manualCandidate(9, 3))).toBe('UNKNOWN_CHECKPOINT');
    expect(rejectionReason(base, manualCandidate(0, 3))).toBe('UNKNOWN_CHECKPOINT');
  });

  it('rejects a candidate whose forced-fake board has a solution', () => {
    const solvable: SpoofCandidate[] = [];
    for (let number = 1; number <= 4; number++) {
      for (let cell = 0; cell < 36; cell++) {
        const candidate = manualCandidate(number, cell);
        if (rejectionReason(base, candidate) === 'FAKE_BOARD_SOLVABLE') solvable.push(candidate);
      }
    }
    expect(solvable.length).toBeGreaterThan(0);
    for (const candidate of solvable.slice(0, 5)) {
      const fakeBoard = buildFakeBoard(base, candidate);
      if (fakeBoard === undefined) throw new Error('fake board missing');
      expect(solvePuzzle(fakeBoard, { maxSolutions: 1 }).solutionCount).toBeGreaterThanOrEqual(1);
    }
  });

  it('never accepts a candidate when the fake-board search is capped by the node budget', () => {
    let proven = 0;
    let found = false;
    for (const entry of PUZZLE_BANK) {
      const entryBase = entry.basePuzzle;
      const baseNodes = solvePuzzle(entryBase, { maxSolutions: 2, maxNodes: SPOOF_MAX_NODES }).nodesVisited;
      for (const candidate of entry.candidates) {
        const fakeBoard = buildFakeBoard(entryBase, candidate);
        if (fakeBoard === undefined) continue;
        const fake = solvePuzzle(fakeBoard, { maxSolutions: 1, maxNodes: SPOOF_MAX_NODES });
        if (fake.nodesVisited <= baseNodes) continue;
        // Budget large enough for the base proof but too small for the fake-board proof.
        expect(rejectionReason(entryBase, candidate, baseNodes)).toBe('FAKE_BOARD_UNPROVEN');
        // With the full budget the same candidate is accepted.
        expect(rejectionReason(entryBase, candidate)).toBe('VERIFIED');
        found = true;
        proven++;
        break;
      }
      if (found) break;
    }
    expect(proven).toBe(1);
  });

  it('rejects a base puzzle that is not proven unique', () => {
    const open: BasePuzzleDefinition = { ...base, blockedEdges: [] };
    expect(rejectionReason(open, manualCandidate(2, 3))).toBe('BASE_NOT_UNIQUE');
    // A node budget of 1 cannot prove the base puzzle either (capped is not uniqueness).
    expect(rejectionReason(base, manualCandidate(2, 3), 1)).toBe('BASE_NOT_UNIQUE');
    const broken: BasePuzzleDefinition = { ...base, start: base.end };
    expect(rejectionReason(broken, manualCandidate(2, 3))).toBe('INVALID_BASE_DEFINITION');
  });
});

describe('Saboteur candidate generation', () => {
  it('reproduces the banked candidates for sampled puzzles, deterministically', () => {
    for (const index of [0, 7, 13]) {
      const puzzle = bankAt(index);
      const generated = generateSpoofCandidates(puzzle.basePuzzle);
      expect(generated).toEqual(puzzle.candidates);
      expect(generateSpoofCandidates(puzzle.basePuzzle)).toEqual(generated);
    }
  });

  it('finds only verified candidates and never an overlapping cell', () => {
    const puzzle = bankAt(3);
    const verified = findVerifiedSpoofCandidates(puzzle.basePuzzle);
    expect(verified.length).toBeGreaterThanOrEqual(3);
    for (const candidate of verified) {
      expect(verifySpoofCandidate(puzzle.basePuzzle, candidate).verified).toBe(true);
    }
    expect(findVerifiedSpoofCandidates(openBase(puzzle))).toEqual([]);
  });

  it('avoids placements next to the genuine node and varies numbers across the bank', () => {
    for (const puzzle of PUZZLE_BANK) {
      for (const candidate of puzzle.candidates) {
        expect(areAdjacent(candidate.fakeCell, cellOfNumber(puzzle.basePuzzle, candidate.spoofedNumber))).toBe(false);
      }
    }
  });

  it('selectSpoofCandidates returns distinct cells, falls back to adjacent cells only when needed, and may return fewer', () => {
    const puzzle = bankAt(0);
    const base = puzzle.basePuzzle;
    const genuineCell = cellOfNumber(base, 2);
    const adjacent = manualCandidate(2, genuineCell + 1);
    const far = manualCandidate(2, 3);
    expect(selectSpoofCandidates(base, [adjacent, far], 1)).toEqual([far]);
    expect(selectSpoofCandidates(base, [adjacent], 1)).toEqual([adjacent]);
    expect(selectSpoofCandidates(base, [far, far], 2)).toEqual([far]);
    expect(selectSpoofCandidates(base, [], 3)).toEqual([]);
  });
});

function openBase(puzzle: BankedPuzzle): BasePuzzleDefinition {
  return { ...puzzle.basePuzzle, blockedEdges: [] };
}

describe('toPublicPuzzle (anti-leak DTO)', () => {
  it('sorts checkpoints by (number, cell) whether the decoy cell is below or above the genuine cell', () => {
    const source = bankAt(0);
    const base = source.basePuzzle;
    const genuineCell = cellOfNumber(base, 2);
    const low = manualCandidate(2, 3);
    const high = manualCandidate(2, 33);
    expect(low.fakeCell).toBeLessThan(genuineCell);
    expect(high.fakeCell).toBeGreaterThan(genuineCell);
    const synthetic: BankedPuzzle = { ...source, candidates: [low, high], defaultCandidateId: low.candidateId };

    const lowPublic = toPublicPuzzle(synthetic, low, '2026-12-06');
    const highPublic = toPublicPuzzle(synthetic, high, '2026-12-06');
    const cellsFor = (p: PublicPuzzle): number[] => p.checkpoints.filter((c) => c.number === 2).map((c) => c.cell);

    expect(cellsFor(lowPublic)).toEqual([3, genuineCell]); // decoy first
    expect(cellsFor(highPublic)).toEqual([genuineCell, 33]); // decoy last
    expect(lowPublic.checkpoints.map((c) => c.number)).toEqual([1, 2, 2, 3, 4]);
    expect(highPublic.checkpoints.map((c) => c.number)).toEqual([1, 2, 2, 3, 4]);
    expectLeakFree(lowPublic, synthetic, low);
    expectLeakFree(highPublic, synthetic, high);
  });

  it('serializes puzzle metadata and copies blocked edges', () => {
    const puzzle = bankAt(4);
    const candidate = candidateAt(puzzle, 1);
    const publicPuzzle = toPublicPuzzle(puzzle, candidate, '2027-01-01');
    expect(publicPuzzle.puzzleId).toBe(puzzle.id);
    expect(publicPuzzle.utcDate).toBe('2027-01-01');
    expect(publicPuzzle.gridSize).toBe(6);
    expect(publicPuzzle.start).toBe(puzzle.basePuzzle.start);
    expect(publicPuzzle.end).toBe(puzzle.basePuzzle.end);
    expect(publicPuzzle.blockedEdges).toEqual(puzzle.basePuzzle.blockedEdges);
    expect(publicPuzzle.blockedEdges).not.toBe(puzzle.basePuzzle.blockedEdges);
  });

  it('refuses to serialize a candidate that is not one of the puzzle\'s verified candidates', () => {
    const puzzle = bankAt(0);
    expect(() => toPublicPuzzle(puzzle, manualCandidate(2, 3), '2026-12-06')).toThrow(RangeError);
    const other = candidateAt(bankAt(1), 0);
    expect(() => toPublicPuzzle(puzzle, other, '2026-12-06')).toThrow(RangeError);
    const tampered: SpoofCandidate = { ...candidateAt(puzzle, 0), fakeCell: 1 };
    expect(() => toPublicPuzzle(puzzle, tampered, '2026-12-06')).toThrow(RangeError);
  });

  it('exposes SaboteurOption with exactly the four documented fields', () => {
    const candidate = candidateAt(bankAt(0), 0);
    const option = toSaboteurOption(candidate);
    expect(option).toEqual(candidate);
    expect(Object.keys(option).sort()).toEqual(['candidateId', 'fakeCell', 'label', 'spoofedNumber']);
    expect(option).not.toBe(candidate);
  });
});

describe('resolveActiveCandidate', () => {
  const puzzle = bankAt(2);
  const fallback = candidateAt(puzzle, 0);

  it('returns the verified fallback for null, undefined, empty, and tampered ids without throwing', () => {
    expect(puzzle.defaultCandidateId).toBe(fallback.candidateId);
    for (const id of [null, undefined, '', 'tampered', '__proto__', 'constructor', `${fallback.candidateId} `, candidateAt(bankAt(3), 1).candidateId]) {
      expect(resolveActiveCandidate(puzzle, id)).toBe(fallback);
    }
    expect(resolveActiveCandidate(puzzle)).toBe(fallback);
  });

  it('returns the selected candidate when the id is recognized', () => {
    for (const candidate of puzzle.candidates) {
      expect(resolveActiveCandidate(puzzle, candidate.candidateId)).toBe(candidate);
    }
  });
});

describe('validateSubmissionForBankedPuzzle', () => {
  const puzzle = bankAt(0);
  const base = puzzle.basePuzzle;
  const solution = uniqueSolution(base);

  it('accepts the genuine route even though it crosses the fakeCell as an ordinary cell', () => {
    for (const candidate of puzzle.candidates) {
      expect(solution).toContain(candidate.fakeCell);
      expect(validateSubmissionForBankedPuzzle(puzzle, candidate.candidateId, solution)).toEqual({ valid: true });
    }
  });

  it('gives the same verdict for null, undefined and tampered candidate ids', () => {
    for (const id of [null, undefined, 'nope']) {
      expect(validateSubmissionForBankedPuzzle(puzzle, id, solution)).toEqual({ valid: true });
      expect(validateSubmissionForBankedPuzzle(puzzle, id, solution.slice(0, 35)).valid).toBe(false);
    }
  });

  it('rejects a route that uses the fakeCell in the spoofed checkpoint slot instead of the genuine cell', () => {
    // The forced-fake board has no solution, so build the nearest route: relax the blocked
    // edges (leaving everything else, including the fake checkpoint, intact) and solve that.
    const candidate = candidateAt(puzzle, 1); // spoofed number 2, between checkpoints 1 and 3
    expect(candidate.spoofedNumber).toBe(2);
    const fakeBoard = buildFakeBoard(base, candidate);
    if (fakeBoard === undefined) throw new Error('fake board missing');
    const relaxed: BasePuzzleDefinition = { ...fakeBoard, blockedEdges: [] };
    const result = solvePuzzle(relaxed, { maxSolutions: 1, maxNodes: SPOOF_MAX_NODES });
    const route = result.solutions[0];
    if (route === undefined) throw new Error('relaxed fake board should be solvable');

    const at = (cell: number): number => route.indexOf(cell);
    expect(at(candidate.fakeCell)).toBeGreaterThan(at(cellOfNumber(base, 1)));
    expect(at(candidate.fakeCell)).toBeLessThan(at(cellOfNumber(base, 3)));

    const verdict = validateSubmissionForBankedPuzzle(puzzle, candidate.candidateId, route);
    expect(verdict.valid).toBe(false);
  });

  it('rejects every non-genuine route shape', () => {
    expect(validateSubmissionForBankedPuzzle(puzzle, null, [...solution].reverse()).valid).toBe(false);
    expect(validateSubmissionForBankedPuzzle(puzzle, null, []).valid).toBe(false);
  });
});

describe('daily resolver', () => {
  /** The UTC date `days` after 2026-12-06, as YYYY-MM-DD. */
  const dateAfter = (days: number): string =>
    new Date(Date.UTC(2026, 11, 6) + days * 86_400_000).toISOString().slice(0, 10);

  it('is deterministic for a given date', () => {
    const first = getPuzzleForUtcDate('2026-12-06');
    expect(getPuzzleForUtcDate('2026-12-06')).toBe(first);
    expect(first).toBe(PUZZLE_BANK[getUtcDayIndex('2026-12-06') % 14]);
  });

  it('cycles through the whole bank over 14 consecutive days and repeats after 14', () => {
    const ids: string[] = [];
    for (let d = 0; d < 14; d++) {
      const puzzle = getPuzzleForUtcDate(dateAfter(d));
      ids.push(puzzle.id);
      const next = getPuzzleForUtcDate(dateAfter(d + 1));
      const index = PUZZLE_BANK.indexOf(puzzle);
      expect(PUZZLE_BANK.indexOf(next)).toBe((index + 1) % 14);
      expect(getPuzzleForUtcDate(dateAfter(d + 14))).toBe(puzzle);
    }
    expect(new Set(ids).size).toBe(14);
  });

  it('advances cleanly across month, year, and leap-day boundaries', () => {
    const indexOf = (date: string): number => PUZZLE_BANK.indexOf(getPuzzleForUtcDate(date));
    expect(indexOf('2027-01-01')).toBe((indexOf('2026-12-31') + 1) % 14);
    expect(indexOf('2028-03-01')).toBe((indexOf('2028-02-29') + 1) % 14);
    expect(indexOf('2028-02-29')).toBe((indexOf('2028-02-28') + 1) % 14);
    // Dates before the Unix epoch still map into the bank.
    expect(PUZZLE_BANK).toContain(getPuzzleForUtcDate('1969-12-31'));
  });

  it('rejects malformed and non-existent dates', () => {
    for (const bad of ['', '2026-1-6', '2026/12/06', '20261206', '2026-13-01', '2026-00-10', '2026-02-30', '2027-02-29', '2026-12-32', 'not-a-date', '2026-12-06T00:00:00Z']) {
      expect(() => getPuzzleForUtcDate(bad)).toThrow(RangeError);
    }
  });
});
