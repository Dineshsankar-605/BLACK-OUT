import { useEffect, useRef, useState } from 'react';
import type { CityRestorationState, SolveCallout } from '../../shared/community';
import { formatElapsed } from '../game/format';

/** Everything the memo shows, whether it came from a fresh submit or a reload. */
export type MemoData = {
  elapsedMs: number;
  rank: number;
  totalSolvers: number;
  /** Today's average solve time including this player, or null when unknown. */
  averageElapsedMs: number | null;
  city: CityRestorationState;
  /** Speed-tiered badge and line. Distinct from the top intercom copy. */
  callout: SolveCallout;
};

type IncidentMemoProps = {
  memo: MemoData;
  /** Spoiler-free text built by `formatShiftReport`. */
  report: string;
  /** Called when the player taps copy, so the app can play its UI tick. */
  onUiSound: () => void;
};

type CopyState = 'idle' | 'copied' | 'manual';

/** Post-solve "OFFICIAL INCIDENT MEMO" with the speed-tiered callout and shareable report. */
export function IncidentMemo({ memo, report, onUiSound }: IncidentMemoProps) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    },
    []
  );

  // When the clipboard is blocked, show the text already selected so one tap or Ctrl+C finishes the job.
  useEffect(() => {
    if (copyState === 'manual') {
      fieldRef.current?.focus();
      fieldRef.current?.select();
    }
  }, [copyState]);

  const showCopied = (): void => {
    setCopyState('copied');
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => setCopyState('idle'), 2200);
  };

  const copyReport = async (): Promise<void> => {
    onUiSound();
    try {
      // Throws (or rejects) in sandboxed iframes without clipboard permission.
      await navigator.clipboard.writeText(report);
      showCopied();
    } catch {
      setCopyState('manual');
    }
  };

  /** Fallback for the selectable textarea: the legacy copy command still works in many WebViews. */
  const copyFromField = (): void => {
    onUiSound();
    const field = fieldRef.current;
    if (field === null) return;
    field.focus();
    field.select();
    try {
      if (document.execCommand('copy')) showCopied();
    } catch {
      // The text stays selected for a manual copy.
    }
  };

  return (
    <section className="panel memo" aria-label="Official incident memo">
      <h2 className="panel-title memo-title">OFFICIAL INCIDENT MEMO</h2>
      <dl className="memo-stats mono">
        <div>
          <dt>OFFICIAL TIME</dt>
          <dd className="memo-time tnum">{formatElapsed(memo.elapsedMs)}</dd>
        </div>
        <div>
          <dt>RANK</dt>
          <dd className="tnum">
            #{memo.rank} <span className="memo-dim">OF {memo.totalSolvers}</span>
          </dd>
        </div>
        <div>
          <dt>TODAY&apos;S AVG</dt>
          <dd className="tnum">{memo.averageElapsedMs === null ? '--:--.-' : formatElapsed(memo.averageElapsedMs)}</dd>
        </div>
        <div>
          <dt>CITY STATUS</dt>
          <dd>
            STAGE {memo.city.stage} · {memo.city.label}
          </dd>
        </div>
      </dl>
      <div className={`solve-callout solve-callout--${memo.callout.tier.toLowerCase()}`} role="status">
        <span className="solve-callout-badge mono">{memo.callout.badge}</span>
        <p className="solve-callout-line">{memo.callout.line}</p>
      </div>
      <div className="share">
        <button type="button" className="btn btn--ghost share-button" onClick={() => void copyReport()}>
          {copyState === 'copied' ? 'COPIED ✓' : '[ COPY SHIFT REPORT ]'}
        </button>
        <p className="share-note mono" role="status">
          {copyState === 'copied' ? 'Report copied. Paste it into a comment. No spoilers inside.' : 'Spoiler-free. Safe to paste anywhere.'}
        </p>
        {copyState === 'manual' && (
          <div className="share-fallback">
            <p className="mono share-note">Your browser blocked the clipboard. Copy the text below:</p>
            <textarea
              ref={fieldRef}
              className="share-field mono"
              readOnly
              rows={5}
              value={report}
              aria-label="Shift report text"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button type="button" className="btn btn--neon" onClick={copyFromField}>
              COPY
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
