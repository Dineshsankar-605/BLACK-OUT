import {
  buildYesterdayIncidentReport,
  calculateAverageElapsedMs,
} from '../../shared/community';
import type { YesterdayChampion, YesterdayIncidentReport } from '../../shared/community';
import { leaderboardKey } from './keys';
import type { BlackoutRedis } from './redisTypes';
import { createSaboteurService } from './saboteurService';
import type { SaboteurService } from './saboteurService';
import { getNextUtcDate, getPreviousUtcDate } from './time';

export type CommunityDeps = {
  redis: BlackoutRedis;
  /** Server clock in epoch milliseconds. */
  now: () => number;
  /** Used to reveal yesterday's decoy. Created from the same deps if omitted. */
  saboteur?: SaboteurService;
};

export type CommunityService = {
  /** Verified solvers on `utcDate` (sorted-set cardinality). */
  getSolverCount(utcDate: string): Promise<number>;
  /**
   * Mean of the official solve times on `utcDate`, rounded to whole ms, or
   * null with no solvers. Read from the leaderboard sorted set (one score per
   * user), so a repeat submission can never be counted twice.
   */
  getAverageElapsedMs(utcDate: string): Promise<number | null>;
  /** Recap of the UTC day before `utcDate`. */
  getYesterdayIncidentReport(utcDate: string): Promise<YesterdayIncidentReport>;
};

export function createCommunityService(deps: CommunityDeps): CommunityService {
  const { redis, now } = deps;
  const saboteur = deps.saboteur ?? createSaboteurService({ redis, now });

  async function getSolverCount(utcDate: string): Promise<number> {
    return redis.zCard(leaderboardKey(utcDate));
  }

  async function getAverageElapsedMs(utcDate: string): Promise<number | null> {
    const count = await redis.zCard(leaderboardKey(utcDate));
    if (count === 0) return null;
    const rows = await redis.zRange(leaderboardKey(utcDate), 0, count - 1, { by: 'rank' });
    return calculateAverageElapsedMs(rows.map((row) => row.score));
  }

  /** Yesterday's #1, using the same tie-break as the Saboteur (earliest submission wins). */
  async function getChampion(reportUtcDate: string): Promise<YesterdayChampion | null> {
    const champion = await saboteur.getPreviousChampion(getNextUtcDate(reportUtcDate));
    return champion === null ? null : { username: champion.username, elapsedMs: champion.elapsedMs };
  }

  async function getYesterdayIncidentReport(utcDate: string): Promise<YesterdayIncidentReport> {
    const previousDate = getPreviousUtcDate(utcDate);
    const [totalSolvers, dayBeforeSolvers, averageElapsedMs, champion, sabotage] =
      await Promise.all([
        getSolverCount(previousDate),
        getSolverCount(getPreviousUtcDate(previousDate)),
        getAverageElapsedMs(previousDate),
        getChampion(previousDate),
        saboteur.getActiveSabotageForDate(previousDate),
      ]);
    return buildYesterdayIncidentReport(previousDate, {
      totalSolvers,
      dayBeforeSolvers,
      averageElapsedMs,
      champion,
      decoyReveal: {
        decoyNumber: sabotage.candidate.spoofedNumber,
        label: sabotage.candidate.label,
        mode: sabotage.attribution.mode,
        saboteurUsername: sabotage.attribution.saboteurUsername,
      },
    });
  }

  return { getSolverCount, getAverageElapsedMs, getYesterdayIncidentReport };
}
