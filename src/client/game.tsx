import './index.css';
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { StateResponse, SubmitSuccessResponse } from '../shared/gameApi';
import type { ValidationErrorCode } from '../shared/puzzle';
import { fetchState, selectSaboteurCandidate, startRun, submitRoute } from './api/client';
import { CitySkyline, StagePill } from './components/CitySkyline';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GridBoard } from './components/GridBoard';
import type { BoardPhase, SeamFlash } from './components/GridBoard';
import { DECOY_RULE, HowToPlayModal } from './components/HowToPlayModal';
import { IncidentMemo } from './components/IncidentMemo';
import type { MemoData } from './components/IncidentMemo';
import { LiveIntercom } from './components/LiveIntercom';
import { createIntercomEngine } from './lib/intercomLines';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { SaboteurPanel } from './components/SaboteurPanel';
import { YesterdayReportPanel } from './components/YesterdayReportPanel';
import { describeFailure, describeRouteFault, formatElapsed } from './game/format';
import {
  clearPath,
  createInitialPath,
  isRouteConnected,
  rewindToCell,
  stepByDirection,
  stepToCell,
  undoStep,
} from './game/pathController';
import type { Direction, PathUpdate } from './game/pathController';
import { formatShiftReport } from './game/shiftReport';
import { readStorageFlag, soundEngine, writeStorageFlag } from './game/soundEngine';

type TabId = 'GRID' | 'RANKS' | 'YESTERDAY' | 'SABOTEUR';

/** Maps a server timestamp to the local monotonic clock so the timer never trusts the device clock. */
type Anchor = { serverNowMs: number; perfMs: number };

type QuickKeyState = 'visible' | 'fading' | 'gone';

const ROLLOVER_BANNER = 'UTC MIDNIGHT ROLLOVER — LOADING NEW GRID';
const SIGN_IN_BANNER = 'SIGN IN TO REDDIT TO RECORD AN OFFICIAL TIME';
const RULE_STRIP = 'IN → OUT · ALL 36 CELLS · HIT 1→2→3→4 · ONE DUPLICATE IS A LIE';
const QUICKKEY_STORAGE_KEY = 'blackout_quickkey_dismissed';
/** The quick-key gets out of the way once the wire is 4 cells past the start. */
const QUICKKEY_AUTO_DISMISS_PATH_LENGTH = 5;
const QUICKKEY_FADE_MS = 400;

/** Estimated server time, refreshed on an interval. Only components that call this re-render. */
function useServerNow(anchor: Anchor | null, intervalMs: number): number | null {
  const [perfNow, setPerfNow] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setPerfNow(performance.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return anchor === null ? null : anchor.serverNowMs + Math.max(0, perfNow - anchor.perfMs);
}

type ElapsedClockProps = {
  anchor: Anchor | null;
  startedAtMs: number | null;
  /** The official time once solved; the clock freezes on it. */
  frozenMs: number | null;
  preview: boolean;
};

export function ElapsedClock({ anchor, startedAtMs, frozenMs, preview }: ElapsedClockProps) {
  const serverNow = useServerNow(anchor, 100);
  let elapsedMs = 0;
  if (frozenMs !== null) elapsedMs = frozenMs;
  else if (startedAtMs !== null && serverNow !== null) elapsedMs = Math.max(0, serverNow - startedAtMs);
  return (
    <div className="clock">
      <span className="clock-label mono">{preview ? 'PREVIEW MODE' : frozenMs !== null ? 'OFFICIAL TIME' : 'SHIFT CLOCK'}</span>
      <span className="clock-value mono tnum" aria-label="Elapsed time">
        {formatElapsed(elapsedMs)}
      </span>
    </div>
  );
}

type SaboteurTabProps = {
  state: StateResponse;
  anchor: Anchor | null;
  busy: boolean;
  error: string | null;
  onSelect: (candidateId: string) => void;
};

export function SaboteurTab({ state, anchor, busy, error, onSelect }: SaboteurTabProps) {
  const nowMs = useServerNow(anchor, 500);
  return <SaboteurPanel saboteur={state.saboteur} nowMs={nowMs} busy={busy} error={error} onSelect={onSelect} />;
}

function buildMemo(state: StateResponse, result: SubmitSuccessResponse | null): MemoData | null {
  const player = state.player;
  if (player !== null && player.completed && player.elapsedMs !== null && player.rank !== null && state.solveCallout !== null) {
    return {
      elapsedMs: player.elapsedMs,
      rank: player.rank,
      totalSolvers: state.totalSolvers,
      averageElapsedMs: state.averageElapsedMs,
      city: state.city,
      callout: state.solveCallout,
    };
  }
  if (result !== null) {
    return {
      elapsedMs: result.elapsedMs,
      rank: result.rank,
      totalSolvers: result.totalSolvers,
      averageElapsedMs: result.averageElapsedMs,
      city: result.city,
      callout: result.solveCallout,
    };
  }
  return null;
}

type EnergizeCopy = { title: string; status: string | null };

/** Two-line copy for the primary button. */
function energizeCopy(args: {
  authenticated: boolean;
  completed: boolean;
  submitting: boolean;
  pathLength: number;
  atOut: boolean;
  connected: boolean;
}): EnergizeCopy {
  const title = 'ENERGIZE GRID';
  if (args.completed) return { title: 'GRID VERIFIED', status: null };
  if (!args.authenticated) return { title, status: 'SIGN IN TO ENERGIZE' };
  if (args.submitting) return { title, status: 'VERIFYING CIRCUIT…' };
  if (args.connected) return { title, status: 'CIRCUIT LOCKED — ENGAGE' };
  if (args.atOut && args.pathLength < 36) return { title, status: `${36 - args.pathLength} CELLS UNPOWERED — FILL ALL 36` };
  if (args.pathLength >= 36) return { title, status: 'FINISH AT OUT TERMINAL' };
  return { title, status: 'ROUTE ALL 36 CELLS' };
}

/** "2026-12-07" → "12-07" for the compact header chip. */
function shortDate(utcDate: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(utcDate) ? utcDate.slice(5) : utcDate;
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9v6h4l5 4V5L8 9H4z" />
      {muted ? <path d="M17 9l5 6M22 9l-5 6" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />}
    </svg>
  );
}

const TAB_ORDER: readonly TabId[] = ['GRID', 'RANKS', 'YESTERDAY', 'SABOTEUR'];

export function App() {
  const [state, setState] = useState<StateResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [path, setPath] = useState<number[]>([]);
  const [tab, setTab] = useState<TabId>('GRID');

  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<SubmitSuccessResponse | null>(null);
  const [routeFault, setRouteFault] = useState<ValidationErrorCode | null>(null);
  const [faultFlash, setFaultFlash] = useState(false);
  const [flash, setFlash] = useState<SeamFlash | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [startAttempt, setStartAttempt] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [saboteurError, setSaboteurError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Reactive Intercom. Created once; lives outside React state so drawing never re-renders the app for it. */
  const [intercom] = useState(() => createIntercomEngine());
  const [muted, setMuted] = useState(() => soundEngine.isMuted());
  const [quickKey, setQuickKey] = useState<QuickKeyState>(() =>
    readStorageFlag(QUICKKEY_STORAGE_KEY) ? 'gone' : 'visible'
  );

  const pathRef = useRef<number[]>([]);
  const boardKeyRef = useRef<string | null>(null);
  const flashToken = useRef(0);
  const submittingRef = useRef(false);
  const selectingRef = useRef(false);
  const quickKeyRef = useRef<QuickKeyState>(quickKey);
  const stateAbort = useRef<AbortController | null>(null);
  const timers = useRef<number[]>([]);
  /** True while any pointer is held down, so layout never shifts under a drag. */
  const pointerDownRef = useRef(false);

  useEffect(() => {
    const pending = timers.current;
    const aborts = stateAbort;
    return () => {
      for (const id of pending) window.clearTimeout(id);
      aborts.current?.abort();
    };
  }, []);

  // Audio unlocks on the first real gesture, never before.
  useEffect(() => {
    const unlock = (): void => soundEngine.unlock();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Tracks whether a finger or mouse button is down (capture phase, so nothing can swallow it).
  useEffect(() => {
    const down = (): void => {
      pointerDownRef.current = true;
    };
    const up = (): void => {
      pointerDownRef.current = false;
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', up);
    };
  }, []);

  /** Unmount-safe timeout. Fired ids leave the list, so it never grows over a long session. */
  const later = useCallback((fn: () => void, ms: number): void => {
    const id = window.setTimeout(() => {
      const pending = timers.current;
      const at = pending.indexOf(id);
      if (at !== -1) pending.splice(at, 1);
      fn();
    }, ms);
    timers.current.push(id);
  }, []);

  const dismissQuickKey = useCallback((): void => {
    if (quickKeyRef.current !== 'visible') return;
    quickKeyRef.current = 'fading';
    setQuickKey('fading');
    writeStorageFlag(QUICKKEY_STORAGE_KEY, true);
    // It fades first, then leaves the layout. Removing it shifts the board upward, so
    // wait until the player lets go; otherwise a drag in progress would land on the wrong tiles.
    const settle = (): void => {
      if (pointerDownRef.current) {
        later(settle, 150);
        return;
      }
      quickKeyRef.current = 'gone';
      setQuickKey('gone');
    };
    later(settle, QUICKKEY_FADE_MS);
  }, [later]);

  /** Installs fresh server state. A new day or puzzle resets the local wire. */
  const applyState = useCallback((next: StateResponse): void => {
    setState(next);
    setAnchor({ serverNowMs: next.serverNowMs, perfMs: performance.now() });
    const key = `${next.utcDate}:${next.puzzle.puzzleId}`;
    const alreadySolved = next.player?.completed === true;
    if (boardKeyRef.current !== key) {
      boardKeyRef.current = key;
      const initial = createInitialPath(next.puzzle);
      pathRef.current = initial;
      setPath(initial);
      setSubmitResult(null);
      setRouteFault(null);
      setFaultFlash(false);
      setStartError(null);
      setActionError(null);
      // BOOT line, or the RELOAD victory line when this board was already solved.
      intercom.newBoard({
        checkpointCells: next.puzzle.checkpoints.map((checkpoint) => checkpoint.cell),
        initialPath: initial,
        completed: alreadySolved,
      });
    } else if (alreadySolved) {
      // Solved elsewhere (another tab, dev autosolve). No-op if this tab already announced it.
      intercom.solved(null, 'reload');
    }
  }, [intercom]);

  /**
   * Fetches state. Starting a new fetch cancels the previous one, and a reply
   * that was cancelled (tab switched, unmounted) is dropped, so a late response
   * can never overwrite newer state.
   */
  const reload = useCallback(async (): Promise<StateResponse | null> => {
    stateAbort.current?.abort();
    const controller = new AbortController();
    stateAbort.current = controller;
    const result = await fetchState(controller.signal);
    if (controller.signal.aborted) return null;
    if (result.ok) {
      applyState(result.data);
      setLoadError(null);
      return result.data;
    }
    setLoadError(describeFailure(result.error));
    return null;
  }, [applyState]);

  const handleRollover = useCallback(async (): Promise<void> => {
    setBanner(ROLLOVER_BANNER);
    await reload();
    later(() => setBanner(null), 4000);
  }, [reload, later]);

  // Initial load. State is only set from the promise callback, never synchronously.
  useEffect(() => {
    const controller = new AbortController();
    stateAbort.current = controller;
    void fetchState(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        applyState(result.data);
        setLoadError(null);
      } else {
        setLoadError(describeFailure(result.error));
      }
    });
    return () => {
      controller.abort();
    };
  }, [applyState]);

  // Auto-start the official shift once, as soon as an authenticated player sees today's board.
  const needsStart =
    state !== null &&
    state.authenticated &&
    state.player !== null &&
    !state.player.completed &&
    state.player.startedAtMs === null;

  useEffect(() => {
    if (!needsStart) return undefined;
    let cancelled = false;
    void (async () => {
      const result = await startRun();
      if (cancelled) return;
      if (result.ok) {
        setStartError(null);
        await reload();
      } else if (result.error.kind === 'day_rollover') {
        await handleRollover();
      } else {
        setStartError(describeFailure(result.error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needsStart, startAttempt, reload, handleRollover]);

  const puzzle = state === null ? null : state.puzzle;
  const completed = state !== null && (state.player?.completed === true || submitResult !== null);
  const connected = puzzle !== null && isRouteConnected(puzzle, path);
  const canSubmit = state !== null && state.authenticated && !completed && connected && !submitting;

  // One soft hum when the wire first reaches OUT with all 36 cells. Not repeated while it stays connected.
  useEffect(() => {
    if (connected && !completed) soundEngine.playCircuitConnected();
  }, [connected, completed]);

  const commit = useCallback(
    (update: PathUpdate): void => {
      const previousLength = pathRef.current.length;
      if (update.changed) {
        pathRef.current = update.path;
        setPath(update.path);
        setRouteFault(null);
        if (update.path.length > previousLength) soundEngine.playStep(update.path.length);
        else soundEngine.playUndo();
        if (update.path.length >= QUICKKEY_AUTO_DISMISS_PATH_LENGTH) dismissQuickKey();
        intercom.observePath(update.path);
      }
      if (update.blockedEdge !== null) {
        intercom.activity();
        soundEngine.playBreakerHit();
        flashToken.current += 1;
        const token = flashToken.current;
        setFlash({ edge: update.blockedEdge, token });
        later(() => setFlash((current) => (current !== null && current.token === token ? null : current)), 300);
      }
    },
    [later, dismissQuickKey, intercom]
  );

  const onStepToCell = useCallback(
    (cell: number): void => {
      if (puzzle !== null) commit(stepToCell(puzzle, pathRef.current, cell));
    },
    [puzzle, commit]
  );
  const onRewindToCell = useCallback(
    (cell: number): void => commit(rewindToCell(pathRef.current, cell)),
    [commit]
  );
  const onDirection = useCallback(
    (direction: Direction): void => {
      if (puzzle !== null) commit(stepByDirection(puzzle, pathRef.current, direction));
    },
    [puzzle, commit]
  );
  const onUndo = useCallback((): void => commit(undoStep(pathRef.current)), [commit]);
  const onClear = useCallback((): void => {
    if (puzzle === null) return;
    commit({ path: clearPath(puzzle), changed: true, blockedEdge: null });
  }, [puzzle, commit]);

  const submit = useCallback(async (): Promise<void> => {
    // The ref blocks a second submit in the same tick, before React re-renders `canSubmit`.
    if (state === null || !canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setActionError(null);
    const result = await submitRoute(pathRef.current, state.utcDate);
    submittingRef.current = false;
    setSubmitting(false);
    if (result.ok) {
      soundEngine.playSolved();
      intercom.solved(result.data.elapsedMs, 'submit');
      setSubmitResult(result.data);
      setRouteFault(null);
      await reload();
      return;
    }
    const error = result.error;
    if (error.kind === 'invalid_route') {
      intercom.invalidRoute();
      soundEngine.playFault();
      setRouteFault(error.reason);
      setFaultFlash(true);
      later(() => setFaultFlash(false), 350);
    } else if (error.kind === 'day_rollover') {
      await handleRollover();
    } else {
      setActionError(describeFailure(error));
    }
  }, [state, canSubmit, reload, handleRollover, later, intercom]);

  const onSubmit = useCallback((): void => {
    void submit();
  }, [submit]);

  const onSelectSaboteur = useCallback(
    async (candidateId: string): Promise<void> => {
      if (state === null || selectingRef.current) return;
      selectingRef.current = true;
      soundEngine.playClick();
      setSelecting(true);
      setSaboteurError(null);
      const result = await selectSaboteurCandidate(candidateId, state.utcDate);
      if (result.ok) {
        // Show the lock at once from the server's reply, so SELECT never re-enables on stale state.
        const locked = result.data.saboteur;
        setState((current) => (current === null ? current : { ...current, saboteur: locked }));
        await reload();
      } else if (result.error.kind === 'day_rollover') {
        await handleRollover();
      } else {
        setSaboteurError(describeFailure(result.error));
      }
      // Released only after the UI reflects the outcome.
      selectingRef.current = false;
      setSelecting(false);
    },
    [state, reload, handleRollover]
  );

  const selectTab = (next: TabId): void => {
    soundEngine.playClick();
    setTab(next);
    if (next !== 'GRID') void reload();
  };

  const toggleMute = (): void => {
    const next = !muted;
    soundEngine.setMuted(next);
    setMuted(next);
    if (!next) {
      soundEngine.unlock();
      soundEngine.playClick();
    }
  };

  const openHelp = (): void => {
    soundEngine.playClick();
    setHelpOpen(true);
  };
  const closeHelp = useCallback((): void => setHelpOpen(false), []);

  if (state === null || puzzle === null) {
    return (
      <main className="shell shell--center">
        <h1 className="brand brand--hero">
          <span className="brand-main">BLACKOUT</span>
          <span className="brand-sub">THE GRID IS LYING</span>
        </h1>
        {loadError === null ? (
          <p className="mono loading">ESTABLISHING LINK TO THE GRID…</p>
        ) : (
          <>
            <p className="banner banner--fault mono" role="alert">
              {loadError}
            </p>
            <button type="button" className="btn btn--neon" onClick={() => void reload()}>
              RETRY LINK
            </button>
          </>
        )}
      </main>
    );
  }

  const player = state.player;
  const phase: BoardPhase = completed ? 'verified' : faultFlash ? 'fault' : connected ? 'connected' : 'routing';
  const memo = completed ? buildMemo(state, submitResult) : null;
  const cta = energizeCopy({
    authenticated: state.authenticated,
    completed,
    submitting,
    pathLength: path.length,
    atOut: path[path.length - 1] === puzzle.end,
    connected,
  });
  const frozenMs = player !== null && player.completed ? player.elapsedMs : submitResult !== null ? submitResult.elapsedMs : null;
  const report =
    memo === null
      ? ''
      : formatShiftReport({
          utcDate: state.utcDate,
          elapsedMs: memo.elapsedMs,
          rank: memo.rank,
          totalSolvers: memo.totalSolvers,
          cityStage: memo.city.stage,
          cityLabel: memo.city.label,
          averageElapsedMs: memo.averageElapsedMs,
        });

  return (
    <main className="shell">
      <header className="header">
        <div className="topbar">
          <h1 className="brand">
            <span className="brand-main">BLACKOUT</span>
            <span className="brand-sub">THE GRID IS LYING</span>
          </h1>
          <div className="topbar-status">
            <StagePill city={state.city} />
            <span className="date-chip mono tnum" title={`Shift ${state.utcDate} UTC`}>
              {shortDate(state.utcDate)}
            </span>
          </div>
          <div className="controls">
            <button type="button" className="icon-btn mono" aria-label="How to play" title="How to play" onClick={openHelp}>
              ?
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={muted ? 'Unmute sound' : 'Mute sound'}
              aria-pressed={muted}
              title={muted ? 'Sound off' : 'Sound on'}
              onClick={toggleMute}
            >
              <SpeakerIcon muted={muted} />
            </button>
          </div>
        </div>
        <CitySkyline city={state.city} utcDate={state.utcDate} />
      </header>

      {banner !== null && (
        <p className="banner banner--info mono" role="status">
          {banner}
        </p>
      )}
      {loadError !== null && (
        <p className="banner banner--fault mono" role="alert">
          {loadError}{' '}
          <button type="button" className="btn btn--ghost btn--tiny" onClick={() => void reload()}>
            RETRY
          </button>
        </p>
      )}

      <nav className="tabs" role="tablist" aria-label="Control room sections">
        {TAB_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`tab mono${tab === id ? ' tab--active' : ''}`}
            onClick={() => selectTab(id)}
          >
            {id === 'RANKS' ? `RANKS ${state.totalSolvers}` : id}
            {id === 'SABOTEUR' && state.saboteur.canSelect && <span className="tab-dot" aria-label="Selection available" />}
          </button>
        ))}
      </nav>

      {tab === 'GRID' && (
        <section className="tab-panel tab-panel--grid" aria-label="Grid">
          {!state.authenticated && (
            <p className="banner banner--warn mono" role="status">
              {SIGN_IN_BANNER}
            </p>
          )}
          {startError !== null && (
            <p className="banner banner--fault mono" role="alert">
              COULD NOT START THE SHIFT CLOCK: {startError}{' '}
              <button type="button" className="btn btn--ghost btn--tiny" onClick={() => setStartAttempt((n) => n + 1)}>
                RETRY
              </button>
            </p>
          )}

          <div className="telemetry">
            <ElapsedClock
              anchor={anchor}
              startedAtMs={player === null ? null : player.startedAtMs}
              frozenMs={frozenMs}
              preview={!state.authenticated}
            />
            <div className="cells">
              <span className="cells-label mono">CELLS</span>
              <span className="cells-value mono tnum">
                {path.length}
                <span className="cells-total">/36</span>
              </span>
            </div>
          </div>

          <p className="rule-strip mono">{RULE_STRIP}</p>
          {quickKey !== 'gone' && (
            <div className={`quickkey${quickKey === 'fading' ? ' quickkey--fading' : ''}`}>
              <div className="quickkey-chips">
                <span className="chip chip--pass mono">Bright edge = pass</span>
                <span className="chip chip--block mono">Dull × = blocked</span>
                <span className="chip chip--fake mono">2 matching #s = 1 fake</span>
              </div>
              <p className="quickkey-rule">{DECOY_RULE}</p>
              <button type="button" className="btn btn--ghost btn--tiny quickkey-dismiss" onClick={dismissQuickKey}>
                Got it
              </button>
            </div>
          )}

          {/* One shared width: the Intercom's edges line up exactly with the board's. */}
          <div className="play-stage">
            <LiveIntercom engine={intercom} active={!helpOpen} />
            <GridBoard
              puzzle={puzzle}
              path={path}
              phase={phase}
              locked={completed || helpOpen}
              flash={flash}
              onStepToCell={onStepToCell}
              onRewindToCell={onRewindToCell}
              onDirection={onDirection}
              onUndo={onUndo}
              onClear={onClear}
              onSubmit={onSubmit}
            />

            {routeFault !== null && (
              <p className="banner banner--fault mono" role="alert">
                {describeRouteFault(routeFault)}
              </p>
            )}
            {actionError !== null && (
              <p className="banner banner--fault mono" role="alert">
                {actionError}
              </p>
            )}

            <div className="actions">
              <div className="actions-row">
                <button type="button" className="btn btn--undo" disabled={completed || path.length <= 1} onClick={onUndo}>
                  UNDO
                </button>
                <button
                  type="button"
                  className="btn btn--clear"
                  disabled={completed || path.length <= 1}
                  onClick={onClear}
                  title="Clears your wire only. The official clock keeps running."
                >
                  CLEAR
                </button>
              </div>
              <button
                type="button"
                className={`btn btn--energize${canSubmit ? ' btn--ready' : ''}${completed ? ' btn--verified' : ''}`}
                disabled={!canSubmit}
                onClick={onSubmit}
              >
                <span className="energize-title">{cta.title}</span>
                {cta.status !== null && <span className="energize-status mono tnum">{cta.status}</span>}
              </button>
              <p className="micro mono">CLEAR KEEPS THE CLOCK RUNNING</p>
            </div>
          </div>

          {memo !== null && (
            <IncidentMemo
              memo={memo}
              report={report}
              onUiSound={() => soundEngine.playClick()}
            />
          )}
        </section>
      )}

      {tab === 'RANKS' && (
        <section className="tab-panel" aria-label="Ranks">
          <LeaderboardPanel leaderboard={state.leaderboard} totalSolvers={state.totalSolvers} player={player} />
        </section>
      )}

      {tab === 'YESTERDAY' && (
        <section className="tab-panel" aria-label="Yesterday">
          <YesterdayReportPanel report={state.yesterdayReport} />
        </section>
      )}

      {tab === 'SABOTEUR' && (
        <section className="tab-panel" aria-label="Saboteur">
          <SaboteurTab
            state={state}
            anchor={anchor}
            busy={selecting}
            error={saboteurError}
            onSelect={(candidateId) => void onSelectSaboteur(candidateId)}
          />
        </section>
      )}

      <HowToPlayModal open={helpOpen} onClose={closeHelp} />
    </main>
  );
}

const rootElement = document.getElementById('root');
if (rootElement === null) throw new Error('Root element #root is missing.');
createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
