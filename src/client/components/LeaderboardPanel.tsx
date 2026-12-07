import type { LeaderboardEntry, PlayerState } from '../../shared/gameApi';
import { formatElapsed } from '../game/format';

type LeaderboardPanelProps = {
  leaderboard: readonly LeaderboardEntry[];
  totalSolvers: number;
  /** The viewer's own result, shown when they are outside the top 25. */
  player: PlayerState | null;
};

/** Top 25 fastest verified solvers. Times are monospace, tabular. */
export function LeaderboardPanel({ leaderboard, totalSolvers, player }: LeaderboardPanelProps) {
  const inTopList = leaderboard.some((entry) => entry.isCurrentUser);
  const showOwnRow =
    player !== null && player.completed && player.rank !== null && player.elapsedMs !== null && !inTopList;

  return (
    <section className="panel" aria-label="Daily leaderboard">
      <h2 className="panel-title">TOP VERIFIED OPERATORS</h2>
      {leaderboard.length === 0 ? (
        <p className="empty-state mono">NO VERIFIED SOLVERS YET. THE BOARD IS YOURS.</p>
      ) : (
        <table className="ranks mono tnum">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">OPERATOR</th>
              <th scope="col" className="ranks-time">
                TIME
              </th>
            </tr>
          </thead>
          <tbody>
            {leaderboard.map((entry) => (
              <tr key={entry.rank} className={entry.isCurrentUser ? 'ranks-row ranks-row--me' : 'ranks-row'}>
                <td>{entry.rank}</td>
                <td className="ranks-name">
                  u/{entry.username}
                  {entry.isCurrentUser ? ' (YOU)' : ''}
                </td>
                <td className="ranks-time">{formatElapsed(entry.elapsedMs)}</td>
              </tr>
            ))}
            {showOwnRow && player !== null && player.rank !== null && player.elapsedMs !== null && (
              <tr className="ranks-row ranks-row--me ranks-row--own">
                <td>{player.rank}</td>
                <td className="ranks-name">YOU</td>
                <td className="ranks-time">{formatElapsed(player.elapsedMs)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      <p className="panel-foot mono tnum">{totalSolvers} VERIFIED SOLVERS TODAY</p>
    </section>
  );
}
