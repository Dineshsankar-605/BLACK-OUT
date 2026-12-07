import type { YesterdayIncidentReport } from '../../shared/community';
import { formatElapsed } from '../game/format';
import { IntercomBar } from './IntercomBar';

type YesterdayReportPanelProps = { report: YesterdayIncidentReport };

/** Yesterday's Incident Report. Shows real prior-day numbers only, or a clear empty state. */
export function YesterdayReportPanel({ report }: YesterdayReportPanelProps) {
  if (!report.hasData) {
    return (
      <section className="panel" aria-label="Yesterday's incident report">
        <h2 className="panel-title">YESTERDAY&apos;S INCIDENT REPORT</h2>
        <p className="empty-state empty-state--big mono">{report.emptyLabel}</p>
        <p className="panel-foot mono tnum">SHIFT {report.utcDate}</p>
      </section>
    );
  }
  const { finalCityStage, champion, decoyReveal, averageElapsedMs } = report;
  return (
    <section className="panel" aria-label="Yesterday's incident report">
      <h2 className="panel-title">YESTERDAY&apos;S INCIDENT REPORT</h2>
      <div className="report-head">
        <span className="industrial-stamp industrial-stamp--none">SHIFT CLOSED</span>
        <span className="mono tnum report-date">SHIFT {report.utcDate}</span>
      </div>
      <dl className="memo-stats mono">
        <div>
          <dt>FINAL CITY STAGE</dt>
          <dd>
            STAGE {finalCityStage.stage} · {finalCityStage.label}
          </dd>
        </div>
        <div>
          <dt>VERIFIED SOLVERS</dt>
          <dd className="tnum">{report.totalSolvers}</dd>
        </div>
        <div>
          <dt>AVERAGE SOLVE TIME</dt>
          <dd className="tnum">{averageElapsedMs === null ? '--:--.-' : formatElapsed(averageElapsedMs)}</dd>
        </div>
        <div>
          <dt>#1 FASTEST</dt>
          <dd className="tnum">
            {champion === null ? 'NONE' : `${champion.username} · ${formatElapsed(champion.elapsedMs)}`}
          </dd>
        </div>
        <div>
          <dt>DECOY REVEAL</dt>
          <dd>
            {decoyReveal === null
              ? 'UNKNOWN'
              : `${decoyReveal.label} · ${
                  decoyReveal.mode === 'CHAMPION' && decoyReveal.saboteurUsername !== null
                    ? `armed by ${decoyReveal.saboteurUsername}`
                    : 'AUTO-SABOTEUR'
                }`}
          </dd>
        </div>
      </dl>
      <IntercomBar message={report.intercom} stamp={finalCityStage.code} />
    </section>
  );
}
