import type { YesterdayIncidentReport } from '../../shared/community';
import { formatElapsed } from '../game/format';

type YesterdayReportPanelProps = { report: YesterdayIncidentReport };

const DAY_ONE_COPY = 'No prior shift yet — today’s stats unlock tomorrow at 00:00 UTC.';

/** Yesterday's Incident Report. Shows real prior-day numbers only, or a clear empty state. */
export function YesterdayReportPanel({ report }: YesterdayReportPanelProps) {
  if (!report.hasData) {
    return (
      <section className="panel report report--empty" aria-label="Yesterday's incident report">
        <div className="report-head">
          <h2 className="panel-title">YESTERDAY&apos;S INCIDENT REPORT</h2>
          <span className="mono tnum report-date">SHIFT {report.utcDate}</span>
        </div>
        <p className="report-empty-tag mono">{report.emptyLabel}</p>
        <p className="report-empty-copy">{DAY_ONE_COPY}</p>
      </section>
    );
  }
  const { finalCityStage, champion, decoyReveal, averageElapsedMs } = report;
  const armedBy =
    decoyReveal === null
      ? null
      : decoyReveal.mode === 'CHAMPION' && decoyReveal.saboteurUsername !== null
        ? `armed by ${decoyReveal.saboteurUsername}`
        : 'AUTO-SABOTEUR';

  return (
    <section className="panel report" aria-label="Yesterday's incident report">
      <div className="report-head">
        <h2 className="panel-title">YESTERDAY&apos;S INCIDENT REPORT</h2>
        <span className="mono tnum report-date">SHIFT {report.utcDate}</span>
      </div>
      <p className="report-stage mono">
        SHIFT CLOSED AT STAGE {finalCityStage.stage} · {finalCityStage.label}
      </p>
      <dl className="report-tiles">
        <div className="report-tile">
          <dt className="mono">TOTAL SOLVERS</dt>
          <dd className="mono tnum report-value">{report.totalSolvers}</dd>
        </div>
        <div className="report-tile">
          <dt className="mono">AVERAGE SOLVE TIME</dt>
          <dd className="mono tnum report-value">{averageElapsedMs === null ? '--:--.-' : formatElapsed(averageElapsedMs)}</dd>
        </div>
        <div className="report-tile report-tile--wide">
          <dt className="mono">#1 CHAMPION</dt>
          <dd className="mono tnum report-value report-value--name">
            {champion === null ? 'NONE' : `${champion.username} · ${formatElapsed(champion.elapsedMs)}`}
          </dd>
        </div>
        <div className="report-tile report-tile--wide report-tile--reveal">
          <dt className="mono">
            THE SABOTEUR&apos;S FAKE NODE <span className="reveal-badge">REVEALED</span>
          </dt>
          <dd className="report-reveal">
            {decoyReveal === null ? (
              'UNKNOWN'
            ) : (
              <>
                <span>{decoyReveal.label}</span>
                <span className="mono reveal-by">{armedBy}</span>
              </>
            )}
          </dd>
        </div>
      </dl>
      <p className="report-log">
        <span className="mono report-log-tag">SHIFT LOG //</span> {report.intercom}
      </p>
    </section>
  );
}
