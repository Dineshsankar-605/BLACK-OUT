import { areAdjacent, colOf, isValidCell, rowOf } from './grid';
import type { BankedPuzzle } from './bank';
import { solvePuzzle } from './solver';
import { GRID_SIZE, TOTAL_CELLS } from './types';
import type {
  BasePuzzleDefinition,
  BlockedEdge,
  Route,
  ValidationResult,
} from './types';
import { validatePuzzleDefinition, validateRoute } from './validator';

/**
 * Spoofed Node: one genuine checkpoint number is shown on the board twice.
 * Players see two nodes with the same number; only the genuine one counts.
 *
 * A candidate is only usable when the solver proves that the "forced-fake"
 * board (the fake cell standing in as that checkpoint) has no solution.
 */
export type SpoofCandidate = {
  candidateId: string;
  /** The checkpoint number that gets duplicated. */
  spoofedNumber: number;
  /** Where the decoy node is drawn. An ordinary cell on the real board. */
  fakeCell: number;
  label: string;
};

/** Shape sent to yesterday's champion on the Saboteur selection screen only. */
export type SaboteurOption = {
  candidateId: string;
  spoofedNumber: number;
  fakeCell: number;
  label: string;
};

export type PublicCheckpoint = {
  number: number;
  cell: number;
};

/**
 * The only puzzle structure that may be sent to a client.
 * Genuine and fake checkpoints are indistinguishable and carry no flags.
 */
export type PublicPuzzle = {
  puzzleId: string;
  utcDate: string;
  gridSize: typeof GRID_SIZE;
  start: number;
  end: number;
  blockedEdges: readonly BlockedEdge[];
  checkpoints: readonly PublicCheckpoint[];
};

/** Node budget for every solver call made while verifying a spoof. */
export const SPOOF_MAX_NODES = 500_000;

export type SpoofRejectionCode =
  | 'INVALID_BASE_DEFINITION'
  | 'BASE_NOT_UNIQUE'
  | 'FAKE_CELL_OUT_OF_BOUNDS'
  | 'UNKNOWN_CHECKPOINT'
  | 'FAKE_CELL_OVERLAP'
  | 'FAKE_BOARD_SOLVABLE'
  | 'FAKE_BOARD_UNPROVEN';

export type SpoofVerification =
  | { verified: true; fakeBoard: BasePuzzleDefinition }
  | { verified: false; reason: SpoofRejectionCode; message: string };

export type VerifySpoofOptions = {
  /** Node budget per solver call. Default `SPOOF_MAX_NODES`. */
  maxNodes?: number;
};

function reject(
  reason: SpoofRejectionCode,
  message: string
): SpoofVerification {
  return { verified: false, reason, message };
}

/**
 * Builds the forced-fake board: identical to `basePuzzle` except the
 * checkpoint numbered `candidate.spoofedNumber` sits on `candidate.fakeCell`.
 * Returns undefined when the base puzzle has no such checkpoint.
 */
export function buildFakeBoard(
  basePuzzle: BasePuzzleDefinition,
  candidate: Pick<SpoofCandidate, 'spoofedNumber' | 'fakeCell'>
): BasePuzzleDefinition | undefined {
  if (
    !basePuzzle.checkpoints.some((c) => c.number === candidate.spoofedNumber)
  ) {
    return undefined;
  }
  return {
    ...basePuzzle,
    checkpoints: basePuzzle.checkpoints.map((c) =>
      c.number === candidate.spoofedNumber
        ? { number: c.number, cell: candidate.fakeCell }
        : { number: c.number, cell: c.cell }
    ),
  };
}

/** Checks everything about a candidate that does not need the solver. */
function checkCandidateShape(
  basePuzzle: BasePuzzleDefinition,
  candidate: SpoofCandidate
): SpoofVerification | undefined {
  if (!isValidCell(candidate.fakeCell)) {
    return reject(
      'FAKE_CELL_OUT_OF_BOUNDS',
      `fakeCell ${candidate.fakeCell} is not a cell in 0..${TOTAL_CELLS - 1}.`
    );
  }
  if (
    !basePuzzle.checkpoints.some((c) => c.number === candidate.spoofedNumber)
  ) {
    return reject(
      'UNKNOWN_CHECKPOINT',
      `The puzzle has no checkpoint numbered ${candidate.spoofedNumber}.`
    );
  }
  if (
    candidate.fakeCell === basePuzzle.start ||
    candidate.fakeCell === basePuzzle.end ||
    basePuzzle.checkpoints.some((c) => c.cell === candidate.fakeCell)
  ) {
    return reject(
      'FAKE_CELL_OVERLAP',
      `fakeCell ${candidate.fakeCell} overlaps start, end, or a genuine checkpoint.`
    );
  }
  return undefined;
}

function checkBaseIsUnique(
  basePuzzle: BasePuzzleDefinition,
  maxNodes: number
): SpoofVerification | undefined {
  if (!validatePuzzleDefinition(basePuzzle).valid) {
    return reject(
      'INVALID_BASE_DEFINITION',
      'The base puzzle definition is malformed.'
    );
  }
  const genuine = solvePuzzle(basePuzzle, { maxSolutions: 2, maxNodes });
  if (genuine.solutionCount !== 1 || genuine.capped) {
    return reject(
      'BASE_NOT_UNIQUE',
      `The base puzzle must have exactly one verified solution (solutionCount=${genuine.solutionCount}, capped=${genuine.capped}).`
    );
  }
  return undefined;
}

function checkFakeBoard(
  basePuzzle: BasePuzzleDefinition,
  candidate: SpoofCandidate,
  maxNodes: number
): SpoofVerification {
  const fakeBoard = buildFakeBoard(basePuzzle, candidate);
  if (fakeBoard === undefined) {
    return reject(
      'UNKNOWN_CHECKPOINT',
      `The puzzle has no checkpoint numbered ${candidate.spoofedNumber}.`
    );
  }
  const result = solvePuzzle(fakeBoard, { maxSolutions: 1, maxNodes });
  if (result.solutionCount >= 1) {
    return reject(
      'FAKE_BOARD_SOLVABLE',
      `The forced-fake board has a solution, so the decoy at cell ${candidate.fakeCell} could be a real route.`
    );
  }
  if (result.capped) {
    // A node-budget timeout is not proof that no route exists.
    return reject(
      'FAKE_BOARD_UNPROVEN',
      `The solver hit its node budget (${maxNodes}) before proving the forced-fake board unsolvable.`
    );
  }
  return { verified: true, fakeBoard };
}

/**
 * Solver-verifies a Spoofed Node candidate. Accepts only when:
 * 1. `fakeCell` is a valid cell distinct from start, end and every genuine checkpoint;
 * 2. the genuine board has exactly one solution and the search was not capped;
 * 3. the forced-fake board has zero solutions and the search was not capped.
 */
export function verifySpoofCandidate(
  basePuzzle: BasePuzzleDefinition,
  candidate: SpoofCandidate,
  options: VerifySpoofOptions = {}
): SpoofVerification {
  const maxNodes = options.maxNodes ?? SPOOF_MAX_NODES;
  const shape = checkCandidateShape(basePuzzle, candidate);
  if (shape !== undefined) return shape;
  const base = checkBaseIsUnique(basePuzzle, maxNodes);
  if (base !== undefined) return base;
  return checkFakeBoard(basePuzzle, candidate, maxNodes);
}

function makeCandidate(
  basePuzzle: BasePuzzleDefinition,
  spoofedNumber: number,
  fakeCell: number
): SpoofCandidate {
  return {
    candidateId: `${basePuzzle.id}-N${spoofedNumber}-C${fakeCell}`,
    spoofedNumber,
    fakeCell,
    label: `Spoof checkpoint ${spoofedNumber} at row ${rowOf(fakeCell) + 1}, column ${colOf(fakeCell) + 1}`,
  };
}

/**
 * Every candidate (spoofed number x fake cell) that passes `verifySpoofCandidate`,
 * in deterministic order (number ascending, then cell ascending).
 */
export function findVerifiedSpoofCandidates(
  basePuzzle: BasePuzzleDefinition,
  options: VerifySpoofOptions = {}
): SpoofCandidate[] {
  const maxNodes = options.maxNodes ?? SPOOF_MAX_NODES;
  if (checkBaseIsUnique(basePuzzle, maxNodes) !== undefined) return [];
  const verified: SpoofCandidate[] = [];
  const numbers = basePuzzle.checkpoints
    .map((c) => c.number)
    .sort((a, b) => a - b);
  for (const spoofedNumber of numbers) {
    for (let fakeCell = 0; fakeCell < TOTAL_CELLS; fakeCell++) {
      const candidate = makeCandidate(basePuzzle, spoofedNumber, fakeCell);
      if (checkCandidateShape(basePuzzle, candidate) !== undefined) continue;
      if (checkFakeBoard(basePuzzle, candidate, maxNodes).verified) {
        verified.push(candidate);
      }
    }
  }
  return verified;
}

function quadrantOf(cell: number): number {
  return (
    (rowOf(cell) < GRID_SIZE / 2 ? 0 : 2) +
    (colOf(cell) < GRID_SIZE / 2 ? 0 : 1)
  );
}

/**
 * Greedily picks `count` candidates with distinct fake cells. Prefers, in
 * order of weight: not orthogonally adjacent to the genuine node (strongly),
 * a spoofed number not yet used, and a board quadrant not yet used.
 * Ties keep the earliest candidate, so the result is deterministic.
 */
export function selectSpoofCandidates(
  basePuzzle: BasePuzzleDefinition,
  verified: readonly SpoofCandidate[],
  count = 3
): SpoofCandidate[] {
  const genuineCells = new Map<number, number>(
    basePuzzle.checkpoints.map((c): [number, number] => [c.number, c.cell])
  );
  const chosen: SpoofCandidate[] = [];
  while (chosen.length < count) {
    let best: SpoofCandidate | undefined;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const candidate of verified) {
      if (chosen.some((c) => c.fakeCell === candidate.fakeCell)) continue;
      const genuineCell = genuineCells.get(candidate.spoofedNumber);
      if (genuineCell === undefined) continue;
      let score = 0;
      if (areAdjacent(candidate.fakeCell, genuineCell)) score -= 10;
      if (!chosen.some((c) => c.spoofedNumber === candidate.spoofedNumber))
        score += 3;
      if (
        !chosen.some(
          (c) => quadrantOf(c.fakeCell) === quadrantOf(candidate.fakeCell)
        )
      ) {
        score += 2;
      }
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    if (best === undefined) break;
    chosen.push(best);
  }
  return chosen;
}

/** Finds, verifies and selects Saboteur candidates for a unique-solution puzzle. */
export function generateSpoofCandidates(
  basePuzzle: BasePuzzleDefinition,
  count = 3,
  options: VerifySpoofOptions = {}
): SpoofCandidate[] {
  return selectSpoofCandidates(
    basePuzzle,
    findVerifiedSpoofCandidates(basePuzzle, options),
    count
  );
}

export function toSaboteurOption(candidate: SpoofCandidate): SaboteurOption {
  return {
    candidateId: candidate.candidateId,
    spoofedNumber: candidate.spoofedNumber,
    fakeCell: candidate.fakeCell,
    label: candidate.label,
  };
}

/**
 * Anti-leak serializer: the only way a puzzle should reach a client.
 *
 * Checkpoints are the genuine ones plus the decoy, sorted strictly by
 * `(number, cell)`, so neither position nor shape reveals which is fake.
 * Throws `RangeError` if `candidate` is not one of the puzzle's verified
 * candidates, so an unverified decoy can never be served.
 */
export function toPublicPuzzle(
  puzzle: BankedPuzzle,
  candidate: SpoofCandidate,
  utcDate: string
): PublicPuzzle {
  const known = puzzle.candidates.some(
    (c) =>
      c.candidateId === candidate.candidateId &&
      c.spoofedNumber === candidate.spoofedNumber &&
      c.fakeCell === candidate.fakeCell
  );
  if (!known) {
    throw new RangeError(
      `Candidate ${candidate.candidateId} does not belong to puzzle ${puzzle.id}.`
    );
  }
  const checkpoints: PublicCheckpoint[] = puzzle.basePuzzle.checkpoints.map(
    (c) => ({
      number: c.number,
      cell: c.cell,
    })
  );
  checkpoints.push({
    number: candidate.spoofedNumber,
    cell: candidate.fakeCell,
  });
  checkpoints.sort((a, b) => a.number - b.number || a.cell - b.cell);
  return {
    puzzleId: puzzle.id,
    utcDate,
    gridSize: GRID_SIZE,
    start: puzzle.basePuzzle.start,
    end: puzzle.basePuzzle.end,
    blockedEdges: puzzle.basePuzzle.blockedEdges.map(([a, b]): BlockedEdge => [
      a,
      b,
    ]),
    checkpoints,
  };
}

/**
 * Authoritative submission check. Always validates against the genuine
 * `basePuzzle`: genuine checkpoints in ascending order, ordinary traversal
 * through the decoy cell allowed. The active candidate never changes the
 * verdict, so a tampered candidate id cannot alter validation.
 */
export function validateSubmissionForBankedPuzzle(
  puzzle: BankedPuzzle,
  _candidateId: string | null | undefined,
  path: Route
): ValidationResult {
  return validateRoute(puzzle.basePuzzle, path);
}
