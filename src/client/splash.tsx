import './index.css';
import { requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { StateResponse } from '../shared/gameApi';
import { fetchState } from './api/client';
import { CitySkyline, StagePill } from './components/CitySkyline';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IntercomBar } from './components/IntercomBar';
import { formatElapsed } from './game/format';

/** Players learn the whole game here, before any official clock starts. */
const PREMISE = 'Wire IN → OUT through all 36 tiles, hitting 1→2→3→4. One duplicate number is a lie.';

/**
 * Inline feed view. Shows public, already-visible facts only (city stage,
 * leaderboard leader, attribution). Never any puzzle data, and never /api/start.
 */
export function Splash() {
  const [state, setState] = useState<StateResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchState(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setState(result.data);
      else setFailed(true);
    });
    return () => {
      controller.abort();
    };
  }, []);

  const leader = state === null ? undefined : state.leaderboard[0];
  const beatLine =
    state === null
      ? null
      : leader === undefined || state.totalSolvers === 0
        ? { label: 'SHIFT OPEN', value: 'CLAIM #1' }
        : { label: '#1 TO BEAT', value: `${formatElapsed(leader.elapsedMs)} · u/${leader.username}` };

  const attribution =
    state === null
      ? null
      : state.sabotageAttribution.mode === 'CHAMPION' && state.sabotageAttribution.saboteurUsername !== null
        ? `SABOTAGED BY u/${state.sabotageAttribution.saboteurUsername}`
        : 'AUTO-SABOTEUR ARMED';

  return (
    <main className="splash">
      <header className="topbar">
        <h1 className="brand">
          <span className="brand-main">BLACKOUT</span>
          <span className="brand-sub">THE GRID IS LYING</span>
        </h1>
        {state !== null && (
          <div className="topbar-status">
            <StagePill city={state.city} />
            <span className="date-chip mono tnum" title={`Shift ${state.utcDate} UTC`}>
              {state.utcDate.slice(5)}
            </span>
          </div>
        )}
      </header>

      {state !== null ? (
        <>
          <CitySkyline city={state.city} variant="splash" utcDate={state.utcDate} />
          <IntercomBar message={state.intercom} stamp={state.city.code} />
          <div className="splash-meta">
            {beatLine !== null && (
              <span className="beat-pill mono tnum">
                <span className="beat-pill-label">{beatLine.label}</span>
                <span className="beat-pill-value">{beatLine.value}</span>
              </span>
            )}
            {attribution !== null && <span className="attribution mono">{attribution}</span>}
          </div>
        </>
      ) : (
        <div className="splash-placeholder">
          <p className="mono loading">{failed ? 'LINK DEGRADED. THE CONTROL ROOM MAY STILL OPEN.' : 'ESTABLISHING LINK…'}</p>
        </div>
      )}

      <p className="premise">{PREMISE}</p>
      <button
        type="button"
        className="btn btn--energize btn--ready splash-cta"
        onClick={(event) => requestExpandedMode(event.nativeEvent, 'game')}
      >
        <span className="energize-title">ENTER CONTROL ROOM</span>
        <span className="energize-status mono">TODAY&apos;S SHIFT CLOCK STARTS INSIDE</span>
      </button>
    </main>
  );
}

const rootElement = document.getElementById('root');
if (rootElement === null) throw new Error('Root element #root is missing.');
createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <Splash />
    </ErrorBoundary>
  </StrictMode>
);
