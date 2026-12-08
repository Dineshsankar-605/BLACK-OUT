import { memo } from 'react';
import type { ReactElement } from 'react';
import type { CityStageCode } from '../../shared/community';

/** Reaction stamps. Each is mapped to real state by the caller. */
export type IntercomStamp = CityStageCode | 'RANK_1';

type StampArt = { label: string; tone: string; art: ReactElement };

/** All artwork below is original vector geometry drawn for this game. */
const STAMPS: Record<IntercomStamp, StampArt> = {
  CITY_OFFLINE: {
    label: 'CITY OFFLINE',
    tone: 'crimson',
    art: (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M24 8a11 11 0 0 0-6 20v4h12v-4a11 11 0 0 0-6-20z" />
        <path d="M19 36h10M21 40h6" />
        <path d="M9 9l30 30" />
      </g>
    ),
  },
  EMERGENCY_POWER: {
    label: 'EMERGENCY POWER',
    tone: 'amber',
    art: (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <rect x="8" y="14" width="30" height="22" rx="3" />
        <path d="M38 21h3v8h-3" />
        <path d="M24 17l-6 10h7l-3 8 9-12h-7l3-6z" />
      </g>
    ),
  },
  MAIN_GRID: {
    label: 'MAIN GRID',
    tone: 'cyan',
    art: (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 42L24 6l10 36" />
        <path d="M10 18h28M13 28h22" />
        <path d="M16 42l16-14M32 42L16 28" />
        <path d="M4 12l6 6M44 12l-6 6" />
      </g>
    ),
  },
  CITY_ILLUMINATED: {
    label: 'CITY ILLUMINATED',
    tone: 'emerald',
    art: (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="24" cy="24" r="8" />
        <path d="M24 5v6M24 37v6M5 24h6M37 24h6M10 10l4 4M34 34l4 4M38 10l-4 4M14 34l-4 4" />
      </g>
    ),
  },
  RANK_1: {
    label: 'RANK 1',
    tone: 'gold',
    art: (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 8h20v12a10 10 0 0 1-20 0V8z" />
        <path d="M14 12H8v4a6 6 0 0 0 6 6M34 12h6v4a6 6 0 0 1-6 6" />
        <path d="M24 30v7M16 41h16" />
        <path d="M22 14l3-2v10" />
      </g>
    ),
  },
};

type StampProps = { kind: IntercomStamp };

function Stamp({ kind }: StampProps) {
  const stamp = STAMPS[kind];
  return (
    <span className={`stamp stamp--${stamp.tone}`} title={stamp.label}>
      <svg viewBox="0 0 48 48" width="26" height="26" role="img" aria-label={stamp.label} stroke="currentColor" strokeWidth="2.8">
        {stamp.art}
      </svg>
    </span>
  );
}

type IntercomBarProps = {
  message: string;
  /** Optional reaction stamp (the splash card shows one; the game banner does not). */
  stamp?: IntercomStamp;
  /** Which trigger produced the line. Drives the text tone and is exposed for tests. */
  trigger?: string;
  /** Victory pool, when the trigger is SOLVED. */
  variant?: string | null;
  /** The line is a gameplay hint (styled as a tip). */
  hint?: boolean;
};

function toneFor(trigger: string | undefined): 'alert' | 'win' | 'live' {
  if (trigger === 'INVALID_ROUTE') return 'alert';
  if (trigger === 'SOLVED') return 'win';
  return 'live';
}

function IntercomBarView({ message, stamp, trigger, variant, hint = false }: IntercomBarProps) {
  return (
    <div
      className={`intercom intercom--${toneFor(trigger)}${hint ? ' intercom--hint' : ''}`}
      role="status"
      aria-live="polite"
      data-trigger={trigger}
      data-variant={variant ?? undefined}
      data-hint={hint ? 'true' : undefined}
    >
      <div className="intercom-frame">
        <div className="intercom-screen">
          <div className="intercom-head">
            <span className="intercom-head-side">
              {stamp !== undefined ? <Stamp key={stamp} kind={stamp} /> : <span className="intercom-ticks" aria-hidden="true" />}
            </span>
            <span className="intercom-badge mono">INTERCOM</span>
            <span className="intercom-live mono" aria-hidden="true">
              <span className="intercom-live-prefix">INTERCOM // </span>
              <span className="intercom-live-tag">LIVE</span>
              <span className="intercom-live-dot" />
            </span>
          </div>
          {/* Keyed by the line: a calm fade plays only when it really changes. */}
          <p key={message} className="intercom-text mono">
            {message}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Slim chamfered Intercom banner. Purely passive: never a dialog, popup or
 * toast. Its height is fixed by CSS, so swapping lines never moves the board.
 */
export const IntercomBar = memo(IntercomBarView);
