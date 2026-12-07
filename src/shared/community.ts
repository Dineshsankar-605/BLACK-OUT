/**
 * Pure, deterministic community helpers: City Restoration stages (scaled from
 * yesterday's solver count), average solve time, Yesterday's Incident Report,
 * the System Intercom, and the speed-tiered post-solve callout.
 *
 * No randomness, no clock, no I/O. Every line of copy is predefined and picked
 * from real state, so it can never contradict the game's numbers.
 */

// ---------------------------------------------------------------------------
// City Restoration
// ---------------------------------------------------------------------------

export type CityStageCode =
  | 'CITY_OFFLINE'
  | 'EMERGENCY_POWER'
  | 'MAIN_GRID'
  | 'CITY_ILLUMINATED';

export type CityStageNumber = 1 | 2 | 3 | 4;

/** `DAY_1_BASELINE`: nobody solved yesterday. `YESTERDAY_SCALED`: goals follow yesterday's solvers. */
export type CityScalingMode = 'DAY_1_BASELINE' | 'YESTERDAY_SCALED';

export type CityRestorationState = {
  stage: CityStageNumber;
  code: CityStageCode;
  label: string;
  /** Verified solvers the stage was computed from. */
  totalSolvers: number;
  /** Verified solves needed for the next stage, or null at stage 4. */
  nextStageAt: number | null;
  /** Verified solves needed for stage 4 (full power) today. */
  fullPowerTarget: number;
  /** Whether today's goals are the Day 1 floor or scaled from yesterday. */
  scalingMode: CityScalingMode;
  /** Verified solvers yesterday, the input to the scaling. */
  yesterdaySolvers: number;
  /** `totalSolvers / nextStageAt` as a whole percent, 0..100. 100 at stage 4. */
  progressPercent: number;
};

type CityStageDefinition = {
  stage: CityStageNumber;
  code: CityStageCode;
  label: string;
};

const CITY_STAGES: readonly [CityStageDefinition, ...CityStageDefinition[]] = [
  { stage: 1, code: 'CITY_OFFLINE', label: 'CITY OFFLINE' },
  { stage: 2, code: 'EMERGENCY_POWER', label: 'EMERGENCY POWER' },
  { stage: 3, code: 'MAIN_GRID', label: 'MAIN GRID' },
  { stage: 4, code: 'CITY_ILLUMINATED', label: 'CITY ILLUMINATED' },
];

/** Smallest full-power goal, used on Day 1 and on quiet days. */
export const MIN_FULL_POWER_TARGET = 10;

/** Non-finite or negative input becomes 0; fractions are floored. */
function sanitizeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export type CityThresholds = {
  scalingMode: CityScalingMode;
  fullPowerTarget: number;
  /** Minimum verified solves for stages 1..4. Always strictly increasing. */
  minSolvers: readonly [number, number, number, number];
};

/**
 * `target = max(10, round(0.8 * yesterdaySolvers))`, then
 * stage 2 = `max(1, ceil(10%))`, stage 3 = `ceil(45%)`, stage 4 = `target`.
 * Integer arithmetic only, so no floating-point drift at exact multiples.
 */
export function computeCityThresholds(yesterdaySolvers: number): CityThresholds {
  const yesterday = sanitizeCount(yesterdaySolvers);
  const target = Math.max(MIN_FULL_POWER_TARGET, Math.round((yesterday * 4) / 5));
  return {
    scalingMode: yesterday === 0 ? 'DAY_1_BASELINE' : 'YESTERDAY_SCALED',
    fullPowerTarget: target,
    minSolvers: [0, Math.max(1, Math.ceil(target / 10)), Math.ceil((target * 45) / 100), target],
  };
}

/**
 * Stage from the authoritative verified-solver count and yesterday's count.
 * Day 1 (`yesterdaySolvers = 0`): 0 / 1 / 5 / 10. Yesterday 50: 0 / 4 / 18 / 40.
 */
export function computeCityRestoration(
  totalSolvers: number,
  yesterdaySolvers = 0
): CityRestorationState {
  const solvers = sanitizeCount(totalSolvers);
  const thresholds = computeCityThresholds(yesterdaySolvers);
  let index = 0;
  thresholds.minSolvers.forEach((minimum, i) => {
    if (solvers >= minimum) index = i;
  });
  const current = CITY_STAGES[index] ?? CITY_STAGES[0];
  const nextStageAt = thresholds.minSolvers[index + 1] ?? null;
  return {
    stage: current.stage,
    code: current.code,
    label: current.label,
    totalSolvers: solvers,
    nextStageAt,
    fullPowerTarget: thresholds.fullPowerTarget,
    scalingMode: thresholds.scalingMode,
    yesterdaySolvers: sanitizeCount(yesterdaySolvers),
    progressPercent:
      nextStageAt === null
        ? 100
        : Math.min(100, Math.max(0, Math.floor((solvers / nextStageAt) * 100))),
  };
}

// ---------------------------------------------------------------------------
// Average solve time
// ---------------------------------------------------------------------------

/**
 * Mean of verified solve durations as a rounded integer, or null with no
 * solvers. Non-finite and non-positive entries are ignored.
 */
export function calculateAverageElapsedMs(elapsedMs: readonly number[]): number | null {
  let sum = 0;
  let count = 0;
  for (const value of elapsedMs) {
    if (Number.isFinite(value) && value > 0) {
      sum += value;
      count += 1;
    }
  }
  return count === 0 ? null : Math.round(sum / count);
}

// ---------------------------------------------------------------------------
// Yesterday's Incident Report
// ---------------------------------------------------------------------------

export type YesterdayChampion = {
  username: string;
  elapsedMs: number;
};

/** Yesterday's decoy, safe to show once that day is over. */
export type YesterdayDecoyReveal = {
  /** The checkpoint number that was duplicated yesterday. */
  decoyNumber: number;
  label: string;
  mode: 'CHAMPION' | 'FALLBACK';
  saboteurUsername: string | null;
};

export type YesterdayIncidentReport =
  | {
      hasData: false;
      utcDate: string;
      emptyLabel: 'NO INCIDENT DATA';
      totalSolvers: 0;
      averageElapsedMs: null;
      finalCityStage: null;
      champion: null;
      decoyReveal: null;
      intercom: null;
    }
  | {
      hasData: true;
      utcDate: string;
      emptyLabel: null;
      totalSolvers: number;
      averageElapsedMs: number | null;
      finalCityStage: CityRestorationState;
      champion: YesterdayChampion | null;
      decoyReveal: YesterdayDecoyReveal | null;
      intercom: string;
    };

export type YesterdayReportInput = {
  /** Verified solvers on the report date. */
  totalSolvers: number;
  /** Verified solvers the day before the report date (scales that day's goals). */
  dayBeforeSolvers: number;
  averageElapsedMs: number | null;
  champion: YesterdayChampion | null;
  decoyReveal: YesterdayDecoyReveal | null;
};

/**
 * Builds the report for `utcDate` (the previous day) from stored data only.
 * Carries no route information.
 */
export function buildYesterdayIncidentReport(
  utcDate: string,
  input: YesterdayReportInput
): YesterdayIncidentReport {
  const solvers = sanitizeCount(input.totalSolvers);
  if (solvers === 0) {
    return {
      hasData: false,
      utcDate,
      emptyLabel: 'NO INCIDENT DATA',
      totalSolvers: 0,
      averageElapsedMs: null,
      finalCityStage: null,
      champion: null,
      decoyReveal: null,
      intercom: null,
    };
  }
  return {
    hasData: true,
    utcDate,
    emptyLabel: null,
    totalSolvers: solvers,
    averageElapsedMs: input.averageElapsedMs,
    finalCityStage: computeCityRestoration(solvers, input.dayBeforeSolvers),
    champion: input.champion,
    decoyReveal: input.decoyReveal,
    intercom: getRecapIntercom(utcDate),
  };
}

// ---------------------------------------------------------------------------
// Copy helpers
// ---------------------------------------------------------------------------

type Pool<T> = readonly [T, ...T[]];

/** Deterministic index: sum of the date's character codes, modulo the pool size. */
function pickByDate<T>(utcDate: string, pool: Pool<T>): T {
  let sum = 0;
  for (const character of utcDate) sum += character.charCodeAt(0);
  return pool[sum % pool.length] ?? pool[0];
}

/** FNV-1a 32-bit hash, unsigned. Deterministic across runtimes. */
function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function pickByHash<T>(seed: string, pool: Pool<T>): T {
  return pool[hashString(seed) % pool.length] ?? pool[0];
}

// ---------------------------------------------------------------------------
// System Intercom (city-stage vibe; passive, never a popup)
// ---------------------------------------------------------------------------

export const STATUS_INTERCOM_POOLS: Record<CityStageCode, Pool<string>> = {
  CITY_OFFLINE: [
    'Bravo Six, going dark. Literally. Someone wire this grid.',
    'Ah, here we go again. Fresh blackout, fresh decoy.',
    'Wake up, operator. We have a city to power.',
    'There is 1 impostor checkpoint among us. Trust no duplicate.',
    'This is fine. Totally pitch black, totally fine.',
    "Press F for the city's Wi-Fi until someone cracks this board.",
  ],
  EMERGENCY_POWER: [
    "It ain't much, but it's honest wiring.",
    'Backup generators online. Running on 30 FPS and pure hope.',
    'Hold on, let them cook. Streetlights are flickering back.',
    'Redstone engineers are watching closely. Keep the current flowing.',
    'Emergency power up. The Saboteur is starting to sweat.',
  ],
  MAIN_GRID: [
    'We are so back. Half the skyline just booted up.',
    'The duplicate checkpoint is a lie—and the city figured it out.',
    'Unlimited power! Well, mostly power. Push for full grid.',
    'Main grid holding. The decoy node tried its best and got cooked.',
    "Now we're playing with voltage. One more wave lights the whole city.",
  ],
  CITY_ILLUMINATED: [
    'MISSION PASSED! Respect +100. Full city power restored.',
    'GRID RESTORED. Humanity and air conditioning recovered.',
    'GG EZ. Neon Metropolis running at 100% voltage.',
    'Absolute cinema. Every tower on the horizon is lit.',
    'Victory Royale for the power grid. Saboteur officially in shambles.',
  ],
};

/** Status line for the top intercom bar, from the real city stage and the date. */
export function getStatusIntercom(utcDate: string, cityStage: CityStageCode): string {
  return pickByDate(utcDate, STATUS_INTERCOM_POOLS[cityStage]);
}

export const YESTERDAY_RECAP_LINES: Pool<string> = [
  "F in the chat for everyone baited by yesterday's impostor node.",
  "Yesterday's decoy claimed victims, yet the city still powered through.",
  "Another shift in the books. Yesterday's #1 is plotting tomorrow's trap.",
];

/** Recap line for Yesterday's Incident Report panel. */
export function getRecapIntercom(utcDate: string): string {
  return pickByDate(utcDate, YESTERDAY_RECAP_LINES);
}

// ---------------------------------------------------------------------------
// Post-solve callout (speed-tiered, truthful)
// ---------------------------------------------------------------------------

export const FAST_SOLVE_MS = 60_000;
export const MARATHON_SOLVE_MS = 300_000;

export type SolveCalloutTier =
  | 'TOP_RUN'
  | 'FIRST_SOLVER'
  | 'ABOVE_AVERAGE'
  | 'SCENIC_ROUTE'
  | 'MARATHON';

export type SolveCallout = {
  tier: SolveCalloutTier;
  badge: string;
  line: string;
};

export type SolveCalloutInput = {
  utcDate: string;
  elapsedMs: number;
  /** 1-based rank on today's leaderboard. */
  rank: number;
  /** Verified solvers today, including this player. */
  totalSolvers: number;
  /** Today's average solve time, including this player. */
  averageElapsedMs: number | null;
};

type CalloutLine = {
  text: string;
  /** Only truthful when the run is under 60 seconds. */
  needsSubMinute?: boolean;
  /** Only truthful when the run is slower than a known average. */
  needsBehindAverage?: boolean;
};

export const SOLVE_CALLOUT_BADGES: Record<SolveCalloutTier, string> = {
  TOP_RUN: 'MISSION PASSED · RESPECT +999',
  FIRST_SOLVER: 'FIRST BLOOD · BENCHMARK SET',
  ABOVE_AVERAGE: 'MISSION PASSED · ABOVE AVG',
  SCENIC_ROUTE: 'MISSION PASSED · SCENIC ROUTE',
  MARATHON: '84 YEARS LATER · STILL COUNTS',
};

export const SOLVE_CALLOUT_POOLS: Record<SolveCalloutTier, readonly [CalloutLine, ...CalloutLine[]]> = {
  TOP_RUN: [
    { text: 'MISSION PASSED! Any% speedrun WR pace—did you even blink?' },
    { text: "Sub-minute reflexes? Somebody check this operator's gaming chair.", needsSubMinute: true },
    { text: "He's beginning to believe. The decoy never stood a chance." },
    { text: 'Built different, wired right. Certified S-Rank operator.' },
  ],
  FIRST_SOLVER: [
    { text: 'MISSION PASSED! First solver on the board—everyone else chases your ghost.' },
    { text: 'Player 1 has entered the substation. You just sparked the whole city.' },
    { text: 'First clear locked in. Set the pace and watch the subreddit try to beat it.' },
  ],
  ABOVE_AVERAGE: [
    { text: "MISSION PASSED! Faster than today's average—certified big brain energy." },
    { text: 'Dodged the impostor node and beat the city average. Clean W.' },
    { text: "Task succeeded successfully. Even GLaDOS couldn't bait you." },
    { text: 'Smooth operator. Left the Saboteur staring at a blank screen.' },
  ],
  SCENIC_ROUTE: [
    { text: 'MISSION PASSED! ...eventually. The city aged two weeks, but we\'ll take it.' },
    { text: 'Taking the scenic tour of the 6x6 grid—respect the sightseeing.' },
    { text: 'Be honest: did you trust the fake checkpoint twice? Safe space, no judgment.' },
    { text: 'Not a speedrun, more of a cozy casual playthrough. Power is power!' },
    {
      text: 'A wizard is never late—wait, no, you were definitely behind average. Still a W.',
      needsBehindAverage: true,
    },
  ],
  MARATHON: [
    { text: "It's been 84 years... but the lights are finally on!" },
    { text: 'MISSION PASSED! The city ran out of candles waiting, yet you came through.' },
    { text: "Five minutes on a 6x6 grid? That wasn't a solve, that was a whole side-quest." },
    { text: 'Went AFK for coffee mid-wire and still finished. True endurance athlete.' },
    { text: 'The backup generators retired before you hit Energize—glad you made it though!' },
    { text: 'Slowest wire in the West, zero rage-quits, 36/36 powered. Respect.' },
  ],
};

/**
 * Which tier a verified run falls in. Checked in order:
 * 1. rank #1 with at least 2 solvers, or under 60 s
 * 2. the only solver today, under 5 min
 * 3. at or under today's average, under 5 min
 * 4. anything else under 5 min
 * 5. 5 min or more
 */
export function getSolveCalloutTier(input: SolveCalloutInput): SolveCalloutTier {
  const { elapsedMs, rank, totalSolvers, averageElapsedMs } = input;
  if ((rank === 1 && totalSolvers >= 2) || elapsedMs < FAST_SOLVE_MS) return 'TOP_RUN';
  if (elapsedMs >= MARATHON_SOLVE_MS) return 'MARATHON';
  if (totalSolvers === 1) return 'FIRST_SOLVER';
  if (averageElapsedMs !== null && elapsedMs <= averageElapsedMs) return 'ABOVE_AVERAGE';
  return 'SCENIC_ROUTE';
}

/**
 * Post-solve badge and line from the real run. The line is chosen by a hash
 * of the date and elapsed time, and lines that make a claim (sub-minute,
 * behind average) are only eligible when that claim is true.
 */
export function selectSolveCallout(input: SolveCalloutInput): SolveCallout {
  const tier = getSolveCalloutTier(input);
  const behindAverage = input.averageElapsedMs !== null && input.elapsedMs > input.averageElapsedMs;
  const subMinute = input.elapsedMs < FAST_SOLVE_MS;
  const eligible = SOLVE_CALLOUT_POOLS[tier].filter(
    (candidate) =>
      (candidate.needsSubMinute !== true || subMinute) &&
      (candidate.needsBehindAverage !== true || behindAverage)
  );
  const [first, ...rest] = eligible;
  const pool: Pool<CalloutLine> = first === undefined ? SOLVE_CALLOUT_POOLS[tier] : [first, ...rest];
  const picked = pickByHash(`${input.utcDate}:${Math.floor(input.elapsedMs)}`, pool);
  return { tier, badge: SOLVE_CALLOUT_BADGES[tier], line: picked.text };
}
