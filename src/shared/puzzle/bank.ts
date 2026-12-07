import type { SpoofCandidate } from './spoof';
import type { BasePuzzleDefinition } from './types';

/**
 * A pre-verified daily puzzle. Contains no solution: the unique route is
 * recomputed independently with `solvePuzzle` wherever it is needed.
 */
export type BankedPuzzle = {
  /** `GRID-01` .. `GRID-14`. */
  id: string;
  /** 4 genuine checkpoints `1..4`, 2-4 blocked edges, exactly one solution. */
  basePuzzle: BasePuzzleDefinition;
  /** Exactly 3 solver-verified Saboteur candidates with distinct fake cells. */
  candidates: readonly SpoofCandidate[];
  /** Verified fallback used when no (or an unrecognized) candidate is selected. */
  defaultCandidateId: string;
};

/** Static pre-generated bank. No puzzle generation happens at runtime. */
export const PUZZLE_BANK: readonly BankedPuzzle[] = [
  {
    id: 'GRID-01',
    basePuzzle: {
      id: 'GRID-01',
      seed: 1000,
      gridSize: 6,
      start: 26,
      end: 10,
      checkpoints: [
        { number: 1, cell: 12 },
        { number: 2, cell: 20 },
        { number: 3, cell: 35 },
        { number: 4, cell: 5 },
      ],
      blockedEdges: [
        [1, 2],
        [13, 19],
        [16, 17],
        [23, 29],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-01-N1-C2',
        spoofedNumber: 1,
        fakeCell: 2,
        label: 'Spoof checkpoint 1 at row 1, column 3',
      },
      {
        candidateId: 'GRID-01-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-01-N3-C18',
        spoofedNumber: 3,
        fakeCell: 18,
        label: 'Spoof checkpoint 3 at row 4, column 1',
      },
    ],
    defaultCandidateId: 'GRID-01-N1-C2',
  },
  {
    id: 'GRID-02',
    basePuzzle: {
      id: 'GRID-02',
      seed: 2000,
      gridSize: 6,
      start: 11,
      end: 22,
      checkpoints: [
        { number: 1, cell: 0 },
        { number: 2, cell: 31 },
        { number: 3, cell: 17 },
        { number: 4, cell: 25 },
      ],
      blockedEdges: [
        [2, 8],
        [10, 16],
        [15, 21],
        [21, 22],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-02-N1-C7',
        spoofedNumber: 1,
        fakeCell: 7,
        label: 'Spoof checkpoint 1 at row 2, column 2',
      },
      {
        candidateId: 'GRID-02-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-02-N4-C18',
        spoofedNumber: 4,
        fakeCell: 18,
        label: 'Spoof checkpoint 4 at row 4, column 1',
      },
    ],
    defaultCandidateId: 'GRID-02-N1-C7',
  },
  {
    id: 'GRID-03',
    basePuzzle: {
      id: 'GRID-03',
      seed: 3000,
      gridSize: 6,
      start: 3,
      end: 4,
      checkpoints: [
        { number: 1, cell: 30 },
        { number: 2, cell: 28 },
        { number: 3, cell: 13 },
        { number: 4, cell: 21 },
      ],
      blockedEdges: [
        [9, 10],
        [15, 21],
        [20, 26],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-03-N1-C5',
        spoofedNumber: 1,
        fakeCell: 5,
        label: 'Spoof checkpoint 1 at row 1, column 6',
      },
      {
        candidateId: 'GRID-03-N2-C0',
        spoofedNumber: 2,
        fakeCell: 0,
        label: 'Spoof checkpoint 2 at row 1, column 1',
      },
      {
        candidateId: 'GRID-03-N3-C18',
        spoofedNumber: 3,
        fakeCell: 18,
        label: 'Spoof checkpoint 3 at row 4, column 1',
      },
    ],
    defaultCandidateId: 'GRID-03-N1-C5',
  },
  {
    id: 'GRID-04',
    basePuzzle: {
      id: 'GRID-04',
      seed: 4000,
      gridSize: 6,
      start: 27,
      end: 24,
      checkpoints: [
        { number: 1, cell: 17 },
        { number: 2, cell: 9 },
        { number: 3, cell: 8 },
        { number: 4, cell: 18 },
      ],
      blockedEdges: [
        [11, 17],
        [13, 14],
        [24, 25],
        [32, 33],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-04-N1-C0',
        spoofedNumber: 1,
        fakeCell: 0,
        label: 'Spoof checkpoint 1 at row 1, column 1',
      },
      {
        candidateId: 'GRID-04-N2-C19',
        spoofedNumber: 2,
        fakeCell: 19,
        label: 'Spoof checkpoint 2 at row 4, column 2',
      },
      {
        candidateId: 'GRID-04-N3-C16',
        spoofedNumber: 3,
        fakeCell: 16,
        label: 'Spoof checkpoint 3 at row 3, column 5',
      },
    ],
    defaultCandidateId: 'GRID-04-N1-C0',
  },
  {
    id: 'GRID-05',
    basePuzzle: {
      id: 'GRID-05',
      seed: 5000,
      gridSize: 6,
      start: 16,
      end: 13,
      checkpoints: [
        { number: 1, cell: 9 },
        { number: 2, cell: 14 },
        { number: 3, cell: 23 },
        { number: 4, cell: 31 },
      ],
      blockedEdges: [
        [1, 7],
        [3, 4],
        [19, 20],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-05-N1-C12',
        spoofedNumber: 1,
        fakeCell: 12,
        label: 'Spoof checkpoint 1 at row 3, column 1',
      },
      {
        candidateId: 'GRID-05-N2-C18',
        spoofedNumber: 2,
        fakeCell: 18,
        label: 'Spoof checkpoint 2 at row 4, column 1',
      },
      {
        candidateId: 'GRID-05-N3-C3',
        spoofedNumber: 3,
        fakeCell: 3,
        label: 'Spoof checkpoint 3 at row 1, column 4',
      },
    ],
    defaultCandidateId: 'GRID-05-N1-C12',
  },
  {
    id: 'GRID-06',
    basePuzzle: {
      id: 'GRID-06',
      seed: 6000,
      gridSize: 6,
      start: 25,
      end: 11,
      checkpoints: [
        { number: 1, cell: 6 },
        { number: 2, cell: 3 },
        { number: 3, cell: 32 },
        { number: 4, cell: 22 },
      ],
      blockedEdges: [
        [6, 7],
        [19, 20],
        [20, 26],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-06-N1-C4',
        spoofedNumber: 1,
        fakeCell: 4,
        label: 'Spoof checkpoint 1 at row 1, column 5',
      },
      {
        candidateId: 'GRID-06-N2-C23',
        spoofedNumber: 2,
        fakeCell: 23,
        label: 'Spoof checkpoint 2 at row 4, column 6',
      },
      {
        candidateId: 'GRID-06-N3-C0',
        spoofedNumber: 3,
        fakeCell: 0,
        label: 'Spoof checkpoint 3 at row 1, column 1',
      },
    ],
    defaultCandidateId: 'GRID-06-N1-C4',
  },
  {
    id: 'GRID-07',
    basePuzzle: {
      id: 'GRID-07',
      seed: 7000,
      gridSize: 6,
      start: 19,
      end: 34,
      checkpoints: [
        { number: 1, cell: 25 },
        { number: 2, cell: 21 },
        { number: 3, cell: 1 },
        { number: 4, cell: 16 },
      ],
      blockedEdges: [
        [18, 24],
        [19, 25],
        [23, 29],
        [33, 34],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-07-N1-C0',
        spoofedNumber: 1,
        fakeCell: 0,
        label: 'Spoof checkpoint 1 at row 1, column 1',
      },
      {
        candidateId: 'GRID-07-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-07-N3-C18',
        spoofedNumber: 3,
        fakeCell: 18,
        label: 'Spoof checkpoint 3 at row 4, column 1',
      },
    ],
    defaultCandidateId: 'GRID-07-N1-C0',
  },
  {
    id: 'GRID-08',
    basePuzzle: {
      id: 'GRID-08',
      seed: 8000,
      gridSize: 6,
      start: 15,
      end: 24,
      checkpoints: [
        { number: 1, cell: 18 },
        { number: 2, cell: 3 },
        { number: 3, cell: 22 },
        { number: 4, cell: 33 },
      ],
      blockedEdges: [
        [6, 7],
        [8, 14],
        [21, 27],
        [28, 29],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-08-N1-C23',
        spoofedNumber: 1,
        fakeCell: 23,
        label: 'Spoof checkpoint 1 at row 4, column 6',
      },
      {
        candidateId: 'GRID-08-N2-C30',
        spoofedNumber: 2,
        fakeCell: 30,
        label: 'Spoof checkpoint 2 at row 6, column 1',
      },
      {
        candidateId: 'GRID-08-N3-C0',
        spoofedNumber: 3,
        fakeCell: 0,
        label: 'Spoof checkpoint 3 at row 1, column 1',
      },
    ],
    defaultCandidateId: 'GRID-08-N1-C23',
  },
  {
    id: 'GRID-09',
    basePuzzle: {
      id: 'GRID-09',
      seed: 9000,
      gridSize: 6,
      start: 18,
      end: 21,
      checkpoints: [
        { number: 1, cell: 5 },
        { number: 2, cell: 34 },
        { number: 3, cell: 8 },
        { number: 4, cell: 31 },
      ],
      blockedEdges: [
        [9, 15],
        [20, 21],
        [21, 27],
        [27, 28],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-09-N1-C7',
        spoofedNumber: 1,
        fakeCell: 7,
        label: 'Spoof checkpoint 1 at row 2, column 2',
      },
      {
        candidateId: 'GRID-09-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-09-N3-C20',
        spoofedNumber: 3,
        fakeCell: 20,
        label: 'Spoof checkpoint 3 at row 4, column 3',
      },
    ],
    defaultCandidateId: 'GRID-09-N1-C7',
  },
  {
    id: 'GRID-10',
    basePuzzle: {
      id: 'GRID-10',
      seed: 10000,
      gridSize: 6,
      start: 14,
      end: 29,
      checkpoints: [
        { number: 1, cell: 25 },
        { number: 2, cell: 21 },
        { number: 3, cell: 0 },
        { number: 4, cell: 10 },
      ],
      blockedEdges: [
        [14, 15],
        [20, 21],
        [25, 26],
        [31, 32],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-10-N1-C1',
        spoofedNumber: 1,
        fakeCell: 1,
        label: 'Spoof checkpoint 1 at row 1, column 2',
      },
      {
        candidateId: 'GRID-10-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-10-N3-C18',
        spoofedNumber: 3,
        fakeCell: 18,
        label: 'Spoof checkpoint 3 at row 4, column 1',
      },
    ],
    defaultCandidateId: 'GRID-10-N1-C1',
  },
  {
    id: 'GRID-11',
    basePuzzle: {
      id: 'GRID-11',
      seed: 11000,
      gridSize: 6,
      start: 11,
      end: 32,
      checkpoints: [
        { number: 1, cell: 29 },
        { number: 2, cell: 9 },
        { number: 3, cell: 8 },
        { number: 4, cell: 31 },
      ],
      blockedEdges: [
        [1, 7],
        [8, 9],
        [14, 20],
        [33, 34],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-11-N1-C0',
        spoofedNumber: 1,
        fakeCell: 0,
        label: 'Spoof checkpoint 1 at row 1, column 1',
      },
      {
        candidateId: 'GRID-11-N2-C4',
        spoofedNumber: 2,
        fakeCell: 4,
        label: 'Spoof checkpoint 2 at row 1, column 5',
      },
      {
        candidateId: 'GRID-11-N3-C19',
        spoofedNumber: 3,
        fakeCell: 19,
        label: 'Spoof checkpoint 3 at row 4, column 2',
      },
    ],
    defaultCandidateId: 'GRID-11-N1-C0',
  },
  {
    id: 'GRID-12',
    basePuzzle: {
      id: 'GRID-12',
      seed: 12000,
      gridSize: 6,
      start: 21,
      end: 29,
      checkpoints: [
        { number: 1, cell: 24 },
        { number: 2, cell: 5 },
        { number: 3, cell: 19 },
        { number: 4, cell: 16 },
      ],
      blockedEdges: [
        [19, 20],
        [26, 27],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-12-N1-C7',
        spoofedNumber: 1,
        fakeCell: 7,
        label: 'Spoof checkpoint 1 at row 2, column 2',
      },
      {
        candidateId: 'GRID-12-N2-C17',
        spoofedNumber: 2,
        fakeCell: 17,
        label: 'Spoof checkpoint 2 at row 3, column 6',
      },
      {
        candidateId: 'GRID-12-N3-C22',
        spoofedNumber: 3,
        fakeCell: 22,
        label: 'Spoof checkpoint 3 at row 4, column 5',
      },
    ],
    defaultCandidateId: 'GRID-12-N1-C7',
  },
  {
    id: 'GRID-13',
    basePuzzle: {
      id: 'GRID-13',
      seed: 13000,
      gridSize: 6,
      start: 24,
      end: 6,
      checkpoints: [
        { number: 1, cell: 29 },
        { number: 2, cell: 10 },
        { number: 3, cell: 2 },
        { number: 4, cell: 25 },
      ],
      blockedEdges: [
        [9, 10],
        [20, 21],
        [21, 22],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-13-N1-C0',
        spoofedNumber: 1,
        fakeCell: 0,
        label: 'Spoof checkpoint 1 at row 1, column 1',
      },
      {
        candidateId: 'GRID-13-N2-C18',
        spoofedNumber: 2,
        fakeCell: 18,
        label: 'Spoof checkpoint 2 at row 4, column 1',
      },
      {
        candidateId: 'GRID-13-N3-C4',
        spoofedNumber: 3,
        fakeCell: 4,
        label: 'Spoof checkpoint 3 at row 1, column 5',
      },
    ],
    defaultCandidateId: 'GRID-13-N1-C0',
  },
  {
    id: 'GRID-14',
    basePuzzle: {
      id: 'GRID-14',
      seed: 14000,
      gridSize: 6,
      start: 8,
      end: 4,
      checkpoints: [
        { number: 1, cell: 27 },
        { number: 2, cell: 7 },
        { number: 3, cell: 30 },
        { number: 4, cell: 22 },
      ],
      blockedEdges: [
        [1, 2],
        [9, 10],
        [13, 14],
        [20, 26],
      ],
    },
    candidates: [
      {
        candidateId: 'GRID-14-N1-C0',
        spoofedNumber: 1,
        fakeCell: 0,
        label: 'Spoof checkpoint 1 at row 1, column 1',
      },
      {
        candidateId: 'GRID-14-N2-C3',
        spoofedNumber: 2,
        fakeCell: 3,
        label: 'Spoof checkpoint 2 at row 1, column 4',
      },
      {
        candidateId: 'GRID-14-N3-C19',
        spoofedNumber: 3,
        fakeCell: 19,
        label: 'Spoof checkpoint 3 at row 4, column 2',
      },
    ],
    defaultCandidateId: 'GRID-14-N1-C0',
  },
];

const MS_PER_DAY = 86_400_000;
const UTC_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Whole days since 1970-01-01 for a `YYYY-MM-DD` UTC date.
 * Throws `RangeError` for malformed or non-existent dates.
 */
export function getUtcDayIndex(utcDate: string): number {
  const match = UTC_DATE_PATTERN.exec(utcDate);
  if (match === null) {
    throw new RangeError(
      `utcDate must be formatted YYYY-MM-DD, got "${utcDate}".`
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const time = Date.UTC(year, month - 1, day);
  const parsed = new Date(time);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new RangeError(`utcDate is not a real calendar date: "${utcDate}".`);
  }
  return Math.floor(time / MS_PER_DAY);
}

/** Deterministic daily puzzle: `PUZZLE_BANK[dayIndex % PUZZLE_BANK.length]`. */
export function getPuzzleForUtcDate(utcDate: string): BankedPuzzle {
  const dayIndex = getUtcDayIndex(utcDate);
  const size = PUZZLE_BANK.length;
  const puzzle = PUZZLE_BANK[((dayIndex % size) + size) % size];
  if (puzzle === undefined) {
    throw new Error('PUZZLE_BANK is empty.');
  }
  return puzzle;
}

/**
 * Returns the selected candidate, or the verified fallback when the id is
 * missing or unrecognized. Never throws on an unknown id.
 */
export function resolveActiveCandidate(
  puzzle: BankedPuzzle,
  selectedCandidateId?: string | null
): SpoofCandidate {
  const selected =
    typeof selectedCandidateId === 'string'
      ? puzzle.candidates.find((c) => c.candidateId === selectedCandidateId)
      : undefined;
  if (selected !== undefined) return selected;
  const fallback =
    puzzle.candidates.find(
      (c) => c.candidateId === puzzle.defaultCandidateId
    ) ?? puzzle.candidates[0];
  if (fallback === undefined) {
    throw new Error(`Puzzle ${puzzle.id} has no candidates.`);
  }
  return fallback;
}
