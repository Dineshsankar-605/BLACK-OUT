import { useEffect, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';

/** Shared with the first-visit quick-key so both say exactly the same thing. */
export const DECOY_RULE = 'Still wire through the fake tile — just ignore its number.';

type HowToPlayModalProps = {
  open: boolean;
  onClose: () => void;
};

/** Mini 3x3 board: bright borders pass, a dull x seam blocks. */
function StepOneArt() {
  const tiles: ReactElement[] = [];
  for (let i = 0; i < 9; i++) {
    tiles.push(<rect key={i} x={(i % 3) * 22 + 3} y={Math.floor(i / 3) * 22 + 3} width={18} height={18} rx={3} fill="#221D42" />);
  }
  return (
    <svg viewBox="0 0 72 72" className="howto-art" role="img" aria-label="Drag along bright edges. A dull cross blocks the way.">
      {tiles}
      <g stroke="#B9E4FF" strokeWidth={1.6} strokeLinecap="round">
        <line x1={22} y1={5} x2={22} y2={19} />
        <line x1={44} y1={5} x2={44} y2={19} />
        <line x1={5} y1={22} x2={19} y2={22} />
        <line x1={5} y1={44} x2={19} y2={44} />
        <line x1={27} y1={44} x2={41} y2={44} />
      </g>
      <rect x={20} y={49} width={4} height={14} rx={1} fill="#262438" />
      <text x={22} y={56} textAnchor="middle" dominantBaseline="central" fontSize={9} fontWeight={700} fill="#64748B">
        ×
      </text>
      <polyline points="12,12 12,34 34,34 34,12" fill="none" stroke="#E0FBFF" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={34} cy={12} r={3.4} fill="none" stroke="#00F0FF" strokeWidth={1.4} />
    </svg>
  );
}

/** Mini 6x6 board with a snake from IN to OUT. */
function StepTwoArt() {
  const tiles: ReactElement[] = [];
  for (let i = 0; i < 36; i++) {
    tiles.push(<rect key={i} x={(i % 6) * 11 + 3} y={Math.floor(i / 6) * 11 + 3} width={9} height={9} rx={2} fill="#27306E" />);
  }
  const points: string[] = [];
  for (let row = 0; row < 6; row++) {
    const cols = row % 2 === 0 ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0];
    for (const col of cols) points.push(`${col * 11 + 7.5},${row * 11 + 7.5}`);
  }
  return (
    <svg viewBox="0 0 72 72" className="howto-art" role="img" aria-label="Fill all 36 tiles from IN to OUT.">
      {tiles}
      <polyline points={points.join(' ')} fill="none" stroke="#E0FBFF" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <text x={7.5} y={7.5} textAnchor="middle" dominantBaseline="central" fontSize={5} fontWeight={800} fill="#10F5A0">
        IN
      </text>
      <text x={7.5} y={62.5} textAnchor="middle" dominantBaseline="central" fontSize={4.4} fontWeight={800} fill="#FF2A85">
        OUT
      </text>
    </svg>
  );
}

/** Four gold badges, one number shown twice. Deliberately does not say which one is real. */
function StepThreeArt() {
  const badges = [
    { x: 12, label: '1' },
    { x: 28, label: '1' },
    { x: 44, label: '2' },
    { x: 60, label: '3' },
  ];
  return (
    <svg viewBox="0 0 72 72" className="howto-art" role="img" aria-label="One number appears twice. Only one of them fits the 1, 2, 3, 4 order.">
      {badges.map((badge, index) => (
        <g key={`${badge.label}-${index}`}>
          <circle cx={badge.x} cy={26} r={8} fill="#FFC837" />
          <text x={badge.x} y={26} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={800} fill="#1A1405">
            {badge.label}
          </text>
        </g>
      ))}
      <path d="M6 46h60" stroke="#8E98CF" strokeWidth={1.2} strokeDasharray="3 3" />
      <text x={36} y={58} textAnchor="middle" fontSize={7} fontWeight={700} fill="#00F0FF">
        1 → 2 → 3 → 4
      </text>
    </svg>
  );
}

/**
 * First-timer visual guide. It is a plain overlay: opening or closing it never
 * touches the drawn wire or the clock. Escape, a backdrop click, or the close
 * button dismisses it.
 */
export function HowToPlayModal({ open, onClose }: HowToPlayModalProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  const onBackdropClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="howto-title">
        <div className="modal-head">
          <h2 id="howto-title" className="panel-title">
            HOW TO RESTORE THE GRID
          </h2>
          <button type="button" className="icon-btn modal-x" aria-label="Close how to play" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <ol className="howto-steps">
          <li className="howto-step">
            <StepOneArt />
            <p className="mono">
              <strong>1. DRAG THE WIRE.</strong> Follow bright edges. A dull × seam blocks the current. Drag back or tap an earlier tile to undo.
            </p>
          </li>
          <li className="howto-step">
            <StepTwoArt />
            <p className="mono">
              <strong>2. FILL EVERY TILE.</strong> Go from IN to OUT through all 36 tiles, one pass each.
            </p>
          </li>
          <li className="howto-step">
            <StepThreeArt />
            <p className="mono">
              <strong>3. SPOT THE TRAP.</strong> One number appears twice and only one fits. Follow 1 → 2 → 3 → 4, then hit ENERGIZE GRID.{' '}
              <span className="howto-decoy">{DECOY_RULE}</span>
            </p>
          </li>
        </ol>
        <button ref={closeRef} type="button" className="btn btn--neon modal-close" onClick={onClose}>
          GOT IT
        </button>
      </div>
    </div>
  );
}
