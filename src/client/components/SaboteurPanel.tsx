import { useState } from 'react';
import type { SaboteurState } from '../../shared/gameApi';
import type { SaboteurOption } from '../../shared/puzzle';
import { formatCountdown } from '../game/format';

type SaboteurPanelProps = {
  saboteur: SaboteurState;
  /** Server-anchored "now" in epoch milliseconds, used for the cutoff countdown. */
  nowMs: number | null;
  busy: boolean;
  error: string | null;
  onSelect: (candidateId: string) => void;
};

const STATUS_TEXT: Record<SaboteurState['status'], string> = {
  NO_CHAMPION: 'NO CHAMPION YESTERDAY',
  OPEN: 'SELECTION OPEN',
  LOCKED: 'FAULT LOCKED',
  EXPIRED: 'SELECTION CLOSED',
};

/** The daily cycle in three scannable steps. */
const HANDOFF_STEPS: readonly { n: string; title: string; copy: string }[] = [
  { n: '01', title: 'WIN #1 BY 00:00 UTC', copy: 'The fastest verified time at midnight locks in the Saboteur crown.' },
  {
    n: '02',
    title: 'PICK BEFORE 23:55 UTC NEXT DAY',
    copy: 'The locked champion gets 23h 55m to plant 1 of 3 traps for the following day’s grid.',
  },
  {
    n: '03',
    title: 'AUTO-FALLBACK GUARANTEE',
    copy: 'On Day 1, or if the champion misses 23:55 UTC, AUTO-SABOTEUR arms the grid automatically.',
  },
];

type OptionCardProps = {
  option: SaboteurOption;
  selected: boolean;
  /** Whether choosing is possible at all (window open, not yet locked). */
  selectable: boolean;
  busy: boolean;
  onChoose: () => void;
};

function OptionCard({ option, selected, selectable, busy, onChoose }: OptionCardProps) {
  return (
    <li className={`option${selected ? ' option--selected' : ''}`}>
      <div className="option-body">
        <p className="option-label mono">{option.label}</p>
        <p className="option-meta mono tnum">NODE {option.spoofedNumber} DECOY</p>
      </div>
      {selected ? (
        <span className="option-lock mono">LOCKED</span>
      ) : selectable ? (
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onChoose}>
          SELECT
        </button>
      ) : null}
    </li>
  );
}

/**
 * Saboteur control. Everyone sees the champion and the cutoff countdown; only
 * yesterday's champion ever sees the three verified options.
 */
export function SaboteurPanel({ saboteur, nowMs, busy, error, onSelect }: SaboteurPanelProps) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const remainingMs = nowMs === null ? null : Math.max(0, saboteur.cutoffAtMs - nowMs);
  const pending = saboteur.options.find((option) => option.candidateId === pendingId) ?? null;

  const confirm = (): void => {
    if (pending === null) return;
    onSelect(pending.candidateId);
    setPendingId(null);
  };

  return (
    <section className="panel saboteur" aria-label="Saboteur control">
      <h2 className="panel-title">SABOTEUR CONTROL</h2>
      <ol className="handoff" aria-label="Midnight handoff">
        {HANDOFF_STEPS.map((step) => (
          <li key={step.n} className="handoff-step">
            <span className="handoff-badge mono tnum" aria-hidden="true">
              {step.n}
            </span>
            <div className="handoff-body">
              <p className="handoff-title mono">{step.title}</p>
              <p className="handoff-copy">{step.copy}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="saboteur-head">
        <span className={`status-badge status-badge--${saboteur.status.toLowerCase()}`}>{STATUS_TEXT[saboteur.status]}</span>
        <span className="mono tnum saboteur-clock">
          CUTOFF 23:55 UTC {saboteur.status === 'OPEN' && remainingMs !== null ? `· ${formatCountdown(remainingMs)}` : ''}
        </span>
      </div>

      <p className="mono saboteur-line">
        {saboteur.championUsername === null
          ? "NO VERIFIED SOLVER YESTERDAY. AUTO-SABOTEUR ARMS TOMORROW'S GRID."
          : `YESTERDAY'S CHAMPION: u/${saboteur.championUsername}`}
      </p>

      {saboteur.status === 'LOCKED' && (
        <p className="mono saboteur-line">TOMORROW&apos;S FAULT IS LOCKED. THE REST OF THE GRID WILL FIND OUT AT MIDNIGHT UTC.</p>
      )}
      {saboteur.status === 'EXPIRED' && (
        <p className="mono saboteur-line">THE WINDOW CLOSED. AUTO-SABOTEUR TAKES OVER TOMORROW.</p>
      )}
      {saboteur.status === 'OPEN' && !saboteur.isCurrentUserChampion && saboteur.championUsername !== null && (
        <p className="mono saboteur-line">THE CHAMPION IS CHOOSING TOMORROW&apos;S FAULT. ONLY THEY CAN SEE THE OPTIONS.</p>
      )}

      {saboteur.isCurrentUserChampion && saboteur.options.length > 0 && (
        <>
          <p className="mono saboteur-line saboteur-line--hot">
            {saboteur.canSelect
              ? 'YOU ARE THE CHAMPION. PICK ONE DECOY FOR TOMORROW. IT CAN ONLY BE LOCKED ONCE.'
              : 'YOUR CHOICE FOR TOMORROW:'}
          </p>
          <ul className="options">
            {saboteur.options.map((option) => (
              <OptionCard
                key={option.candidateId}
                option={option}
                selected={saboteur.selectedCandidateId === option.candidateId}
                selectable={saboteur.canSelect}
                busy={busy}
                onChoose={() => setPendingId(option.candidateId)}
              />
            ))}
          </ul>
        </>
      )}

      {pending !== null && saboteur.canSelect && (
        <div className="confirm" role="alertdialog" aria-label="Confirm sabotage">
          <p className="mono">LOCK THIS SABOTAGE? {pending.label.toUpperCase()}. THIS CANNOT BE CHANGED.</p>
          <div className="confirm-buttons">
            <button type="button" className="btn btn--neon" disabled={busy} onClick={confirm}>
              CONFIRM LOCK
            </button>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setPendingId(null)}>
              CANCEL
            </button>
          </div>
        </div>
      )}

      {error !== null && (
        <p className="inline-error mono" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
