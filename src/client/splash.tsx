import './index.css';
import { requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { StateResponse } from '../shared/gameApi';
import { fetchState } from './api/client';
import { CitySkyline } from './components/CitySkyline';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IntercomBar } from './components/IntercomBar';
import { formatElapsed } from './game/format';

/** Players learn the whole game here, before any official clock starts. */
const PREMISE = 'Drag IN → OUT across all 36 tiles in 1→2→3→4 order. One duplicate checkpoint is a lie.';

/**
 * Decorative only. A fixed pattern that is NOT derived from today's puzzle,
 * so nothing here (no IN/OUT, checkpoints, or breakers) can be studied
 * before the timer starts.
 */
const DECOR_TILE = 18;
const DECOR_PATH: readonly number[] = [0, 1, 2, 8, 9, 15, 16, 22, 28, 29, 35, 34];

export function DecorativeGrid() {
  const tiles: ReactElement[] = [];
  for (let i = 0; i < 36; i++) {
    tiles.push(
      <rect
        key={i}
        x={(i % 6) * DECOR_TILE + 2}
        y={Math.floor(i / 6) * DECOR_TILE + 2}
        width={DECOR_TILE - 4}
        height={DECOR_TILE - 4}
        rx={3}
        fill="#221D42"
      />
    );
  }
  const points = DECOR_PATH.map((cell) => {
    const x = (cell % 6) * DECOR_TILE + DECOR_TILE / 2;
    const y = Math.floor(cell / 6) * DECOR_TILE + DECOR_TILE / 2;
    return `${x},${y}`;
  }).join(' ');
  const size = DECOR_TILE * 6;
  return (
    <svg className="decor-grid" viewBox={`-6 -6 ${size + 12} ${size + 12}`} role="img" aria-label="Decorative circuit grid">
      <rect className="frame-line decor-frame" x={-2} y={-2} width={size + 4} height={size + 4} rx={8} />
      {tiles}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <polyline className="decor-glow" points={points} stroke="#00F0FF" strokeWidth={8} opacity={0.3} />
        <polyline className="decor-core" points={points} stroke="#E0FBFF" strokeWidth={2.4} />
      </g>
    </svg>
  );
}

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

  // Public leaderboard facts only. Never any puzzle data, and never /api/start.
  const leader = state === null ? undefined : state.leaderboard[0];
  const beatLine =
    state === null
      ? null
      : leader === undefined || state.totalSolvers === 0
        ? 'SHIFT OPEN · CLAIM #1'
        : `#1 TO BEAT ${formatElapsed(leader.elapsedMs)} · u/${leader.username}`;

  const attribution =
    state === null
      ? null
      : state.sabotageAttribution.mode === 'CHAMPION' && state.sabotageAttribution.saboteurUsername !== null
        ? `SABOTAGED BY u/${state.sabotageAttribution.saboteurUsername}`
        : 'AUTO-FAULT PROTOCOL';

  return (
    <main className="splash">
      <h1 className="title-plate title-plate--small">
        <span className="title-main">BLACKOUT</span>
        <span className="title-sub">THE GRID IS LYING</span>
        {state !== null && <span className="date-badge mono tnum">SHIFT {state.utcDate} UTC</span>}
      </h1>

      {state !== null ? (
        <>
          <CitySkyline city={state.city} compact />
          <div className="splash-row">
            <DecorativeGrid />
            <div className="splash-side">
              <IntercomBar message={state.intercom} stamp={state.city.code} />
              {attribution !== null && <span className="attribution mono">{attribution}</span>}
              {beatLine !== null && <span className="beat-line mono tnum">{beatLine}</span>}
            </div>
          </div>
        </>
      ) : (
        <div className="splash-row">
          <DecorativeGrid />
          <p className="mono loading">{failed ? 'LINK DEGRADED. THE CONTROL ROOM MAY STILL OPEN.' : 'ESTABLISHING LINK…'}</p>
        </div>
      )}

      <p className="premise mono">{PREMISE}</p>
      <button
        type="button"
        className="btn btn--energize btn--ready splash-cta"
        onClick={(event) => requestExpandedMode(event.nativeEvent, 'game')}
      >
        [ ENTER CONTROL ROOM ]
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
