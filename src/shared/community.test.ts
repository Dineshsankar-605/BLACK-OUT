import { describe, expect, it } from 'vitest';
import {
  FAST_SOLVE_MS,
  MARATHON_SOLVE_MS,
  SOLVE_CALLOUT_BADGES,
  SOLVE_CALLOUT_POOLS,
  STATUS_INTERCOM_POOLS,
  YESTERDAY_RECAP_LINES,
  buildYesterdayIncidentReport,
  calculateAverageElapsedMs,
  computeCityRestoration,
  computeCityThresholds,
  getRecapIntercom,
  getSolveCalloutTier,
  getStatusIntercom,
  selectSolveCallout,
} from './community';
import type { CityStageCode, SolveCalloutInput, SolveCalloutTier } from './community';

/** 366 consecutive UTC dates, enough to hit every pool index. */
const YEAR_OF_DATES: string[] = Array.from({ length: 366 }, (_, i) =>
  new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)
);

const BANNED_COPY = /solution|fakeCell|genuine|candidate|isFake/i;
const RUDE_COPY = /\b(stupid|idiot|dumb|trash|garbage|loser|suck|noob|damn|hell|shit|fuck)\b/i;

describe('computeCityThresholds', () => {
  it('Day 1 (nobody yesterday) is the 0 / 1 / 5 / 10 baseline', () => {
    const t = computeCityThresholds(0);
    expect(t.minSolvers).toEqual([0, 1, 5, 10]);
    expect(t.fullPowerTarget).toBe(10);
    expect(t.scalingMode).toBe('DAY_1_BASELINE');
  });

  it('a quiet day keeps the floor and uses yesterday-scaled mode', () => {
    for (const yesterday of [1, 5, 8, 12]) {
      const t = computeCityThresholds(yesterday);
      expect(t.minSolvers).toEqual([0, 1, 5, 10]);
      expect(t.scalingMode).toBe('YESTERDAY_SCALED');
    }
  });

  it('an active day (50 yesterday) is 0 / 4 / 18 / 40', () => {
    const t = computeCityThresholds(50);
    expect(t.minSolvers).toEqual([0, 4, 18, 40]);
    expect(t.fullPowerTarget).toBe(40);
  });

  it('a viral day (200 yesterday) is 0 / 16 / 72 / 160', () => {
    expect(computeCityThresholds(200).minSolvers).toEqual([0, 16, 72, 160]);
  });

  it('matches the stated formula and stays strictly increasing for every count', () => {
    for (let y = 0; y <= 1000; y++) {
      const target = Math.max(10, Math.round(0.8 * y));
      const t = computeCityThresholds(y);
      expect(t.minSolvers).toEqual([
        0,
        Math.max(1, Math.ceil(target * 0.1)),
        Math.ceil(target * 0.45),
        target,
      ]);
      expect(t.minSolvers[1]).toBeLessThan(t.minSolvers[2]);
      expect(t.minSolvers[2]).toBeLessThan(t.minSolvers[3]);
    }
  });

  it('treats invalid counts as Day 1', () => {
    expect(computeCityThresholds(-4).minSolvers).toEqual([0, 1, 5, 10]);
    expect(computeCityThresholds(Number.NaN).scalingMode).toBe('DAY_1_BASELINE');
  });
});

describe('computeCityRestoration', () => {
  type Row = { solvers: number; stage: number; code: CityStageCode; next: number | null; progress: number };

  const day1: Row[] = [
    { solvers: 0, stage: 1, code: 'CITY_OFFLINE', next: 1, progress: 0 },
    { solvers: 1, stage: 2, code: 'EMERGENCY_POWER', next: 5, progress: 20 },
    { solvers: 4, stage: 2, code: 'EMERGENCY_POWER', next: 5, progress: 80 },
    { solvers: 5, stage: 3, code: 'MAIN_GRID', next: 10, progress: 50 },
    { solvers: 9, stage: 3, code: 'MAIN_GRID', next: 10, progress: 90 },
    { solvers: 10, stage: 4, code: 'CITY_ILLUMINATED', next: null, progress: 100 },
    { solvers: 100, stage: 4, code: 'CITY_ILLUMINATED', next: null, progress: 100 },
  ];

  for (const row of day1) {
    it(`Day 1: ${row.solvers} solves -> stage ${row.stage}`, () => {
      const city = computeCityRestoration(row.solvers, 0);
      expect(city).toMatchObject({
        stage: row.stage,
        code: row.code,
        totalSolvers: row.solvers,
        nextStageAt: row.next,
        fullPowerTarget: 10,
        scalingMode: 'DAY_1_BASELINE',
        yesterdaySolvers: 0,
        progressPercent: row.progress,
      });
    });
  }

  it('defaults to the Day 1 baseline when yesterday is omitted', () => {
    expect(computeCityRestoration(5)).toEqual(computeCityRestoration(5, 0));
  });

  it('quiet day (5 yesterday) keeps 1 / 5 / 10', () => {
    const stages = Array.from({ length: 12 }, (_, n) => computeCityRestoration(n, 5).stage);
    expect(stages).toEqual([1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4]);
  });

  it('active day (50 yesterday) changes stage exactly at 4 / 18 / 40', () => {
    const at = (n: number) => computeCityRestoration(n, 50);
    expect(at(0).stage).toBe(1);
    expect(at(1).stage).toBe(1);
    expect(at(3).stage).toBe(1);
    expect(at(4).stage).toBe(2);
    expect(at(17).stage).toBe(2);
    expect(at(18).stage).toBe(3);
    expect(at(39).stage).toBe(3);
    expect(at(40).stage).toBe(4);
    expect(at(40).nextStageAt).toBeNull();
    expect(at(1).nextStageAt).toBe(4);
    expect(at(4).nextStageAt).toBe(18);
    expect(at(18).nextStageAt).toBe(40);
    expect(at(10).fullPowerTarget).toBe(40);
    expect(at(10).scalingMode).toBe('YESTERDAY_SCALED');
  });

  it('on an active day the city stays offline until the scaled stage 2 threshold (4)', () => {
    expect(computeCityRestoration(3, 50).code).toBe('CITY_OFFLINE');
    expect(computeCityRestoration(3, 50).nextStageAt).toBe(4);
    expect(computeCityRestoration(4, 50).code).toBe('EMERGENCY_POWER');
  });

  it('viral day (200 yesterday) needs 160 for full power', () => {
    expect(computeCityRestoration(159, 200).stage).toBe(3);
    expect(computeCityRestoration(160, 200).stage).toBe(4);
    expect(computeCityRestoration(72, 200).stage).toBe(3);
    expect(computeCityRestoration(71, 200).stage).toBe(2);
  });

  it('keeps progress within 0..100 and never reports 100% before the next stage', () => {
    for (const yesterday of [0, 5, 50, 200]) {
      for (let n = 0; n <= 220; n++) {
        const city = computeCityRestoration(n, yesterday);
        expect(city.progressPercent).toBeGreaterThanOrEqual(0);
        expect(city.progressPercent).toBeLessThanOrEqual(100);
        if (city.nextStageAt !== null) expect(city.progressPercent).toBeLessThan(100);
      }
    }
  });

  it('treats invalid counts as safe values', () => {
    expect(computeCityRestoration(-3).totalSolvers).toBe(0);
    expect(computeCityRestoration(Number.NaN).stage).toBe(1);
    expect(computeCityRestoration(2.9).totalSolvers).toBe(2);
    expect(computeCityRestoration(2, -50).scalingMode).toBe('DAY_1_BASELINE');
  });
});

describe('calculateAverageElapsedMs', () => {
  it('is null with no solvers', () => {
    expect(calculateAverageElapsedMs([])).toBeNull();
  });

  it('is the value itself with one solver', () => {
    expect(calculateAverageElapsedMs([48_200])).toBe(48_200);
  });

  it('is a rounded integer mean for several solvers', () => {
    expect(calculateAverageElapsedMs([40_000, 50_000, 60_000])).toBe(50_000);
    expect(calculateAverageElapsedMs([1000, 1001])).toBe(1001);
    expect(calculateAverageElapsedMs([1000, 1000, 1001])).toBe(1000);
    expect(Number.isInteger(calculateAverageElapsedMs([33_333, 44_444, 55_556]))).toBe(true);
  });

  it('ignores non-finite and non-positive entries', () => {
    expect(calculateAverageElapsedMs([Number.NaN, -5, 0, 30_000, 50_000])).toBe(40_000);
    expect(calculateAverageElapsedMs([Number.NaN, 0])).toBeNull();
  });
});

describe('STATUS_INTERCOM_POOLS (top bar)', () => {
  it('has the exact line counts per stage', () => {
    expect(STATUS_INTERCOM_POOLS.CITY_OFFLINE).toHaveLength(6);
    expect(STATUS_INTERCOM_POOLS.EMERGENCY_POWER).toHaveLength(5);
    expect(STATUS_INTERCOM_POOLS.MAIN_GRID).toHaveLength(5);
    expect(STATUS_INTERCOM_POOLS.CITY_ILLUMINATED).toHaveLength(5);
  });

  it('keeps the signature game and meme references', () => {
    const all = Object.values(STATUS_INTERCOM_POOLS).flat().join('\n');
    for (const needle of ['Bravo Six', 'impostor', 'Redstone', 'MISSION PASSED', 'Victory Royale', 'Press F']) {
      expect(all).toContain(needle);
    }
  });

  it('is deterministic, in-pool, and never leaks puzzle internals or rude wording', () => {
    for (const code of Object.keys(STATUS_INTERCOM_POOLS) as CityStageCode[]) {
      for (const date of YEAR_OF_DATES) {
        const line = getStatusIntercom(date, code);
        expect(STATUS_INTERCOM_POOLS[code]).toContain(line);
        expect(getStatusIntercom(date, code)).toBe(line);
      }
      for (const line of STATUS_INTERCOM_POOLS[code]) {
        expect(line).not.toMatch(BANNED_COPY);
        expect(line).not.toMatch(RUDE_COPY);
      }
    }
  });

  it('uses every line across a year of dates', () => {
    for (const code of Object.keys(STATUS_INTERCOM_POOLS) as CityStageCode[]) {
      const seen = new Set(YEAR_OF_DATES.map((d) => getStatusIntercom(d, code)));
      expect(seen.size).toBe(STATUS_INTERCOM_POOLS[code].length);
    }
  });
});

describe('recap intercom', () => {
  it('has the three yesterday lines and picks deterministically', () => {
    expect(YESTERDAY_RECAP_LINES).toHaveLength(3);
    for (const date of YEAR_OF_DATES) {
      expect(YESTERDAY_RECAP_LINES).toContain(getRecapIntercom(date));
    }
    expect(new Set(YEAR_OF_DATES.map(getRecapIntercom)).size).toBe(3);
  });
});

describe('buildYesterdayIncidentReport', () => {
  const champion = { username: 'night_shift_01', elapsedMs: 38_400 };
  const decoyReveal = {
    decoyNumber: 2,
    label: 'Spoof checkpoint 2 at row 3, column 1',
    mode: 'CHAMPION',
    saboteurUsername: 'night_shift_01',
  } as const;

  it('reports an empty state when nobody solved', () => {
    expect(
      buildYesterdayIncidentReport('2026-12-05', {
        totalSolvers: 0,
        dayBeforeSolvers: 30,
        averageElapsedMs: null,
        champion: null,
        decoyReveal,
      })
    ).toEqual({
      hasData: false,
      utcDate: '2026-12-05',
      emptyLabel: 'NO INCIDENT DATA',
      totalSolvers: 0,
      averageElapsedMs: null,
      finalCityStage: null,
      champion: null,
      decoyReveal: null,
      intercom: null,
    });
  });

  it('carries solvers, average, champion, decoy reveal and a scaled final stage', () => {
    const report = buildYesterdayIncidentReport('2026-12-05', {
      totalSolvers: 18,
      dayBeforeSolvers: 50,
      averageElapsedMs: 61_250,
      champion,
      decoyReveal,
    });
    if (!report.hasData) throw new Error('expected data');
    expect(report.totalSolvers).toBe(18);
    expect(report.averageElapsedMs).toBe(61_250);
    expect(report.champion).toEqual(champion);
    expect(report.decoyReveal).toEqual(decoyReveal);
    // The day before had 50 solvers, so 18 solves was exactly stage 3 (MAIN GRID).
    expect(report.finalCityStage.code).toBe('MAIN_GRID');
    expect(report.finalCityStage.fullPowerTarget).toBe(40);
    expect(YESTERDAY_RECAP_LINES).toContain(report.intercom);
  });

  it('has no vote or verdict fields', () => {
    const report = buildYesterdayIncidentReport('2026-12-05', {
      totalSolvers: 3,
      dayBeforeSolvers: 0,
      averageElapsedMs: 70_000,
      champion,
      decoyReveal: null,
    });
    expect(JSON.stringify(report)).not.toMatch(/verdict|vote/i);
  });
});

describe('selectSolveCallout tiers', () => {
  const base: SolveCalloutInput = {
    utcDate: '2026-12-06',
    elapsedMs: 90_000,
    rank: 3,
    totalSolvers: 6,
    averageElapsedMs: 80_000,
  };
  const run = (override: Partial<SolveCalloutInput>) => selectSolveCallout({ ...base, ...override });
  const linesOf = (tier: SolveCalloutTier): string[] => SOLVE_CALLOUT_POOLS[tier].map((l) => l.text);

  it('Tier 1: rank #1 with at least 2 solvers', () => {
    const callout = run({ rank: 1, totalSolvers: 2, elapsedMs: 100_000, averageElapsedMs: 110_000 });
    expect(callout.tier).toBe('TOP_RUN');
    expect(callout.badge).toBe('MISSION PASSED · RESPECT +999');
    expect(linesOf('TOP_RUN')).toContain(callout.line);
  });

  it('Tier 1: any run under 60 seconds, even a lone solver or a slower rank', () => {
    expect(run({ elapsedMs: 59_999, rank: 4 }).tier).toBe('TOP_RUN');
    expect(run({ elapsedMs: 35_000, rank: 1, totalSolvers: 1, averageElapsedMs: 35_000 }).tier).toBe('TOP_RUN');
  });

  it('Tier 2: the only solver of the day, 60 s up to 5 min', () => {
    const callout = run({ rank: 1, totalSolvers: 1, elapsedMs: 120_000, averageElapsedMs: 120_000 });
    expect(callout.tier).toBe('FIRST_SOLVER');
    expect(callout.badge).toBe('FIRST BLOOD · BENCHMARK SET');
    expect(linesOf('FIRST_SOLVER')).toContain(callout.line);
    expect(run({ rank: 1, totalSolvers: 1, elapsedMs: 299_999 }).tier).toBe('FIRST_SOLVER');
  });

  it('Tier 3: at or under today\'s average (not #1, 60 s to 5 min)', () => {
    const callout = run({ rank: 3, elapsedMs: 80_000, averageElapsedMs: 80_000 });
    expect(callout.tier).toBe('ABOVE_AVERAGE');
    expect(callout.badge).toBe('MISSION PASSED · ABOVE AVG');
    expect(linesOf('ABOVE_AVERAGE')).toContain(callout.line);
    expect(run({ elapsedMs: 70_000 }).tier).toBe('ABOVE_AVERAGE');
  });

  it('Tier 4: slower than average and under 5 minutes gets the gentle roast', () => {
    const callout = run({ elapsedMs: 200_000, averageElapsedMs: 100_000 });
    expect(callout.tier).toBe('SCENIC_ROUTE');
    expect(callout.badge).toBe('MISSION PASSED · SCENIC ROUTE');
    expect(linesOf('SCENIC_ROUTE')).toContain(callout.line);
    expect(run({ elapsedMs: 299_999, averageElapsedMs: 100_000 }).tier).toBe('SCENIC_ROUTE');
    expect(run({ elapsedMs: 80_001, averageElapsedMs: 80_000 }).tier).toBe('SCENIC_ROUTE');
  });

  it('Tier 5: 5 minutes or more is the marathon roast', () => {
    const callout = run({ elapsedMs: MARATHON_SOLVE_MS, averageElapsedMs: 400_000, rank: 2 });
    expect(callout.tier).toBe('MARATHON');
    expect(callout.badge).toBe('84 YEARS LATER · STILL COUNTS');
    expect(linesOf('MARATHON')).toContain(callout.line);
    // Even a lone solver or a below-average marathon is still a marathon.
    expect(run({ elapsedMs: 420_000, rank: 1, totalSolvers: 1 }).tier).toBe('MARATHON');
    expect(run({ elapsedMs: 305_000, averageElapsedMs: 900_000, rank: 2 }).tier).toBe('MARATHON');
  });

  it('checks tiers in order at the boundaries', () => {
    expect(getSolveCalloutTier({ ...base, elapsedMs: FAST_SOLVE_MS - 1 })).toBe('TOP_RUN');
    expect(getSolveCalloutTier({ ...base, elapsedMs: FAST_SOLVE_MS, averageElapsedMs: 200_000 })).toBe(
      'ABOVE_AVERAGE'
    );
    expect(getSolveCalloutTier({ ...base, elapsedMs: MARATHON_SOLVE_MS - 1, averageElapsedMs: 10_000 })).toBe(
      'SCENIC_ROUTE'
    );
  });

  it('is deterministic and covers every line of every tier', () => {
    expect(run({})).toEqual(run({}));
    for (const tier of Object.keys(SOLVE_CALLOUT_POOLS) as SolveCalloutTier[]) {
      expect(SOLVE_CALLOUT_BADGES[tier].length).toBeGreaterThan(0);
    }
    const seen = new Set<string>();
    for (let ms = 100_000; ms < 100_000 + 4000; ms += 7) {
      seen.add(run({ elapsedMs: ms, averageElapsedMs: 300_000, rank: 3 }).line);
    }
    expect(seen.size).toBe(SOLVE_CALLOUT_POOLS.ABOVE_AVERAGE.length);
  });

  it('strict truthfulness: slow runs never get fast, #1 or above-average copy', () => {
    const fastBadges = [
      SOLVE_CALLOUT_BADGES.TOP_RUN,
      SOLVE_CALLOUT_BADGES.FIRST_SOLVER,
      SOLVE_CALLOUT_BADGES.ABOVE_AVERAGE,
    ];
    for (let ms = 60_000; ms <= 900_000; ms += 1_237) {
      for (const average of [null, 45_000, 100_000, 400_000]) {
        for (const rank of [2, 5]) {
          const callout = run({ elapsedMs: ms, averageElapsedMs: average, rank, totalSolvers: 9 });
          if (average === null || ms > average || ms >= MARATHON_SOLVE_MS) {
            expect(fastBadges).not.toContain(callout.badge);
          }
          if (ms >= MARATHON_SOLVE_MS) expect(callout.tier).toBe('MARATHON');
        }
      }
    }
  });

  it('never claims sub-minute unless the run was under 60 seconds', () => {
    for (let ms = FAST_SOLVE_MS; ms < 400_000; ms += 997) {
      for (let seed = 0; seed < 6; seed++) {
        const callout = selectSolveCallout({
          utcDate: `2026-12-${String(1 + seed).padStart(2, '0')}`,
          elapsedMs: ms,
          rank: 1,
          totalSolvers: 3,
          averageElapsedMs: 200_000,
        });
        expect(callout.line).not.toMatch(/sub-minute/i);
      }
    }
    const subMinuteLines = new Set<string>();
    for (let ms = 1000; ms < 59_000; ms += 331) subMinuteLines.add(run({ elapsedMs: ms }).line);
    expect([...subMinuteLines].some((line) => /sub-minute/i.test(line))).toBe(true);
  });

  it('never says "behind average" unless the run really is behind a known average', () => {
    for (let ms = 60_000; ms < 300_000; ms += 811) {
      for (const average of [null, ms - 1, ms, ms + 1, 500_000]) {
        const callout = run({ elapsedMs: ms, averageElapsedMs: average, rank: 4 });
        if (!(average !== null && ms > average)) expect(callout.line).not.toMatch(/behind average/i);
      }
    }
  });

  it('keeps the tone warm: no rude words and no puzzle internals in any callout line', () => {
    for (const tier of Object.keys(SOLVE_CALLOUT_POOLS) as SolveCalloutTier[]) {
      for (const line of linesOf(tier)) {
        expect(line).not.toMatch(RUDE_COPY);
        expect(line).not.toMatch(BANNED_COPY);
      }
    }
  });

  it('never repeats a top intercom line', () => {
    const intercom = new Set(Object.values(STATUS_INTERCOM_POOLS).flat());
    for (const tier of Object.keys(SOLVE_CALLOUT_POOLS) as SolveCalloutTier[]) {
      for (const line of linesOf(tier)) expect(intercom.has(line)).toBe(false);
    }
    for (const line of YESTERDAY_RECAP_LINES) expect(intercom.has(line)).toBe(false);
  });
});
