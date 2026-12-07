import { memo, useId } from 'react';
import type { ReactElement } from 'react';
import type { CityRestorationState, CityStageCode } from '../../shared/community';

/**
 * Layered "Neon Metropolis" banner. Pure inline SVG (no images, no external
 * resources). Depth stack, back to front:
 *   1. sky + stage-reactive horizon mist
 *   2. far silhouettes with aviation beacons
 *   3. midground towers with lit window strips grouped by colour
 *   4. foreground lattice pylons and catenary power lines
 *   5. stage 4 searchlight beams
 * The stage is applied as one class on the <svg>; CSS fades each window group
 * and cable layer, so a stage change is a 600 ms opacity transition, not a re-layout.
 */

const WIDTH = 800;
const HEIGHT = 180;
const GROUND = 172;

/** Deterministic hash so the layout is identical on every render and device. */
function mix(a: number, b: number, c: number): number {
  return (Math.imul(a + 1, 73856093) ^ Math.imul(b + 1, 19349663) ^ Math.imul(c + 1, 83492791)) >>> 0;
}

// ---------------------------------------------------------------------------
// Layer 2: far silhouettes
// ---------------------------------------------------------------------------

type Roof = 'flat' | 'slope' | 'step' | 'spire' | 'taper';
type FarTower = { x: number; w: number; top: number; roof: Roof };

const FAR_TOWERS: readonly FarTower[] = [
  { x: 0, w: 46, top: 96, roof: 'step' },
  { x: 52, w: 34, top: 58, roof: 'spire' },
  { x: 104, w: 52, top: 84, roof: 'slope' },
  { x: 170, w: 30, top: 40, roof: 'taper' },
  { x: 214, w: 48, top: 92, roof: 'flat' },
  { x: 300, w: 36, top: 30, roof: 'spire' },
  { x: 352, w: 54, top: 76, roof: 'step' },
  { x: 430, w: 30, top: 22, roof: 'taper' },
  { x: 470, w: 50, top: 88, roof: 'slope' },
  { x: 556, w: 34, top: 48, roof: 'spire' },
  { x: 604, w: 46, top: 82, roof: 'step' },
  { x: 664, w: 32, top: 36, roof: 'taper' },
  { x: 716, w: 50, top: 74, roof: 'slope' },
  { x: 770, w: 30, top: 100, roof: 'flat' },
];

function farPath({ x, w, top, roof }: FarTower): string {
  const r = x + w;
  const base = `L${r} ${HEIGHT} L${x} ${HEIGHT} Z`;
  switch (roof) {
    case 'flat':
      return `M${x} ${top} L${r} ${top} ${base}`;
    case 'slope':
      return `M${x} ${top + 12} L${r} ${top} ${base}`;
    case 'step': {
      const q = w / 4;
      return `M${x} ${top + 14} L${x + q} ${top + 14} L${x + q} ${top} L${r - q} ${top} L${r - q} ${top + 8} L${r} ${top + 8} ${base}`;
    }
    case 'spire': {
      const c = x + w / 2;
      return `M${x} ${top + 18} L${x + 6} ${top + 10} L${c - 3} ${top + 10} L${c} ${top - 14} L${c + 3} ${top + 10} L${r - 6} ${top + 10} L${r} ${top + 18} ${base}`;
    }
    case 'taper': {
      const c = x + w / 2;
      return `M${x} ${top + 30} L${c - 5} ${top + 4} L${c} ${top - 10} L${c + 5} ${top + 4} L${r} ${top + 30} ${base}`;
    }
  }
}

/** Highest point of a far tower, where its beacon sits. */
function farApex({ x, w, top, roof }: FarTower): { x: number; y: number } {
  const c = x + w / 2;
  if (roof === 'spire') return { x: c, y: top - 16 };
  if (roof === 'taper') return { x: c, y: top - 12 };
  return { x: c, y: top - 2 };
}

const BEACON_TOWERS = FAR_TOWERS.filter((t) => t.roof === 'spire' || t.roof === 'taper');

// ---------------------------------------------------------------------------
// Layer 3: midground towers
// ---------------------------------------------------------------------------

type WindowPattern = 'bands' | 'columns' | 'grid';
type MidTower = { x: number; w: number; top: number; pattern: WindowPattern; utility: 'antenna' | 'tank' | 'crown' | 'none' };

const MID_TOWERS: readonly MidTower[] = [
  { x: 18, w: 58, top: 104, pattern: 'bands', utility: 'tank' },
  { x: 92, w: 44, top: 70, pattern: 'columns', utility: 'antenna' },
  { x: 200, w: 62, top: 96, pattern: 'grid', utility: 'crown' },
  { x: 318, w: 46, top: 62, pattern: 'bands', utility: 'antenna' },
  { x: 384, w: 60, top: 100, pattern: 'columns', utility: 'tank' },
  { x: 450, w: 42, top: 56, pattern: 'grid', utility: 'crown' },
  { x: 584, w: 56, top: 92, pattern: 'bands', utility: 'none' },
  { x: 650, w: 44, top: 66, pattern: 'columns', utility: 'antenna' },
  { x: 746, w: 50, top: 98, pattern: 'grid', utility: 'tank' },
];

/** Window colour groups. Each fades in at its own stage (see `.sky--s*` CSS). */
type WindowGroup = 'amber' | 'cyan' | 'magenta' | 'gold';
const WINDOW_FILL: Record<WindowGroup, string> = {
  amber: '#F59E0B',
  cyan: '#22D3EE',
  magenta: '#EC4899',
  gold: '#FBBF24',
};
const WINDOW_GROUPS: readonly WindowGroup[] = ['amber', 'cyan', 'magenta', 'gold'];

type Strip = { x: number; y: number; w: number; h: number };

/**
 * Lit windows as strips arranged into floor bands. Lower floors are biased to
 * the amber "backup generator" group so stage 2 lights the bottom of the city first.
 */
function towerWindows(tower: MidTower, index: number): Record<WindowGroup, Strip[]> {
  const groups: Record<WindowGroup, Strip[]> = { amber: [], cyan: [], magenta: [], gold: [] };
  const inner = tower.w - 10;
  const firstFloor = GROUND - 8;
  const floors = Math.floor((GROUND - tower.top - 16) / 7);
  for (let floor = 0; floor < floors; floor++) {
    const y = firstFloor - floor * 7;
    const m = mix(index, floor, tower.x);
    const lower = floor < Math.ceil(floors * 0.45);
    const roll = m % 10;
    const group: WindowGroup = lower && roll < 5 ? 'amber' : roll < 7 ? 'cyan' : roll < 9 ? 'magenta' : 'gold';
    if (tower.pattern === 'bands') {
      groups[group].push({ x: tower.x + 5, y, w: inner, h: 2 });
    } else if (tower.pattern === 'columns') {
      // Vertical mullions: short lit columns per floor.
      const cols = Math.max(2, Math.floor(inner / 7));
      for (let col = 0; col < cols; col++) {
        const g: WindowGroup = (m >>> (col + 3)) % 4 === 0 ? 'gold' : group;
        groups[g].push({ x: tower.x + 6 + col * 7, y: y - 2, w: 2, h: 4 });
      }
    } else {
      // Segmented bands: two half-strips per floor.
      const half = (inner - 4) / 2;
      groups[group].push({ x: tower.x + 5, y, w: half, h: 2 });
      const other: WindowGroup = (m >>> 5) % 2 === 0 ? group : group === 'cyan' ? 'magenta' : 'cyan';
      groups[other].push({ x: tower.x + 9 + half, y, w: half, h: 2 });
    }
  }
  return groups;
}

/** Built once at module load: geometry never changes, only CSS classes do. */
const MID_WINDOWS: Record<WindowGroup, Strip[]> = (() => {
  const all: Record<WindowGroup, Strip[]> = { amber: [], cyan: [], magenta: [], gold: [] };
  MID_TOWERS.forEach((tower, index) => {
    const groups = towerWindows(tower, index);
    for (const g of WINDOW_GROUPS) all[g].push(...groups[g]);
  });
  return all;
})();

function Utility({ tower }: { tower: MidTower }) {
  const c = tower.x + tower.w / 2;
  switch (tower.utility) {
    case 'antenna':
      return <path d={`M${c} ${tower.top} V${tower.top - 16} M${c - 5} ${tower.top - 8} H${c + 5}`} strokeWidth={1.2} fill="none" />;
    case 'tank':
      return <rect x={tower.x + 8} y={tower.top - 7} width={12} height={7} rx={1.5} />;
    case 'crown':
      return <path d={`M${tower.x + 4} ${tower.top} L${c} ${tower.top - 10} L${tower.x + tower.w - 4} ${tower.top} Z`} />;
    case 'none':
      return null;
  }
}

// ---------------------------------------------------------------------------
// Layer 4: pylons and power lines
// ---------------------------------------------------------------------------

const PYLON_XS: readonly number[] = [75, 275, 525, 725];
const PYLON_TOP = 92;
const PYLON_PEAK = 78;
const UPPER_ARM = { y: 98, half: 26 };
const LOWER_ARM = { y: 116, half: 20 };
const INSULATOR = 6;

/** Half-width of the tapered lattice legs at height `y`. */
function legHalf(y: number): number {
  return 4 + ((y - PYLON_TOP) * 12) / (HEIGHT - PYLON_TOP);
}

const BRACE_LEVELS: readonly number[] = [HEIGHT, 154, 132, 116, 102, PYLON_TOP];

function Pylon({ x }: { x: number }) {
  const lines: ReactElement[] = [];
  for (let i = 0; i < BRACE_LEVELS.length - 1; i++) {
    const y1 = BRACE_LEVELS[i] ?? HEIGHT;
    const y2 = BRACE_LEVELS[i + 1] ?? PYLON_TOP;
    const h1 = legHalf(y1);
    const h2 = legHalf(y2);
    lines.push(
      <path key={i} d={`M${x - h1} ${y1} L${x + h2} ${y2} M${x + h1} ${y1} L${x - h2} ${y2} M${x - h2} ${y2} H${x + h2}`} />
    );
  }
  const arms = [UPPER_ARM, LOWER_ARM];
  return (
    <g>
      <path d={`M${x - legHalf(HEIGHT)} ${HEIGHT} L${x - 4} ${PYLON_TOP} L${x} ${PYLON_PEAK} L${x + 4} ${PYLON_TOP} L${x + legHalf(HEIGHT)} ${HEIGHT}`} strokeWidth={1.6} />
      <g strokeWidth={0.8}>{lines}</g>
      {arms.map((arm) => (
        <g key={arm.y}>
          <path d={`M${x - arm.half} ${arm.y} H${x + arm.half} M${x - arm.half} ${arm.y} L${x - legHalf(arm.y)} ${arm.y + 6} M${x + arm.half} ${arm.y} L${x + legHalf(arm.y)} ${arm.y + 6}`} strokeWidth={1.3} />
          <path d={`M${x - arm.half + 1} ${arm.y} v${INSULATOR} M${x + arm.half - 1} ${arm.y} v${INSULATOR}`} strokeWidth={2} strokeLinecap="round" />
        </g>
      ))}
    </g>
  );
}

/** Catenary-like quadratic span between two attachment points. */
function span(x1: number, x2: number, y: number, sag: number): string {
  return `M${x1} ${y} Q${(x1 + x2) / 2} ${y + sag} ${x2} ${y}`;
}

/** Three spans between the four pylons, one per conductor height. */
function cablePaths(arm: { y: number; half: number }, sag: number): string {
  const y = arm.y + INSULATOR;
  const parts: string[] = [];
  for (let i = 0; i < PYLON_XS.length - 1; i++) {
    const a = PYLON_XS[i] ?? 0;
    const b = PYLON_XS[i + 1] ?? WIDTH;
    parts.push(span(a + arm.half - 1, b - arm.half + 1, y, sag));
  }
  // Lead-in and lead-out so the lines run off both edges of the frame.
  const first = PYLON_XS[0] ?? 0;
  const last = PYLON_XS[PYLON_XS.length - 1] ?? WIDTH;
  parts.push(`M-10 ${y + sag * 0.5} Q${(first - arm.half) / 2} ${y + sag * 0.55} ${first - arm.half + 1} ${y}`);
  parts.push(`M${last + arm.half - 1} ${y} Q${(last + arm.half + WIDTH) / 2} ${y + sag * 0.55} ${WIDTH + 10} ${y + sag * 0.5}`);
  return parts.join(' ');
}

const UPPER_CABLES = cablePaths(UPPER_ARM, 30);
const LOWER_CABLES = cablePaths(LOWER_ARM, 26);

// ---------------------------------------------------------------------------
// Layer 1 extras and layer 5
// ---------------------------------------------------------------------------

const STARS: readonly { x: number; y: number; r: number }[] = Array.from({ length: 22 }, (_, i) => {
  const m = mix(i, 11, 5);
  return { x: 6 + (m % 788), y: 4 + ((m >>> 10) % 60), r: 0.6 + ((m >>> 4) % 3) * 0.3 };
});

const BEAMS: readonly { x: number; lean: number; tone: 'cyan' | 'magenta' }[] = [
  { x: 186, lean: -70, tone: 'cyan' },
  { x: 318, lean: 50, tone: 'magenta' },
  { x: 446, lean: -40, tone: 'cyan' },
  { x: 610, lean: 64, tone: 'magenta' },
];

/** Sky stops follow the 4-stage reference: dusky indigo, orange dawn glow, violet-blue grid, magenta neon. */
type StageLook = { pill: string; horizon: string; horizonOpacity: number; skyTop: string; skyMid: string; skyBottom: string };

const STAGE_LOOK: Record<CityStageCode, StageLook> = {
  CITY_OFFLINE: { pill: 'crimson', horizon: '#6366F1', horizonOpacity: 0.3, skyTop: '#0B0A22', skyMid: '#1B1744', skyBottom: '#3A2F6E' },
  EMERGENCY_POWER: { pill: 'amber', horizon: '#F97316', horizonOpacity: 0.6, skyTop: '#0A0E26', skyMid: '#1F1B3D', skyBottom: '#7C2D12' },
  MAIN_GRID: { pill: 'cyan', horizon: '#22D3EE', horizonOpacity: 0.5, skyTop: '#1A0F5C', skyMid: '#3B1D8F', skyBottom: '#1D4ED8' },
  CITY_ILLUMINATED: { pill: 'emerald', horizon: '#EC4899', horizonOpacity: 0.62, skyTop: '#2A0E63', skyMid: '#6B21A8', skyBottom: '#A21CAF' },
};

const STAGE_CLASS: Record<CityStageCode, string> = {
  CITY_OFFLINE: 's1',
  EMERGENCY_POWER: 's2',
  MAIN_GRID: 's3',
  CITY_ILLUMINATED: 's4',
};

// ---------------------------------------------------------------------------
// Stage pill (used by the game and splash headers)
// ---------------------------------------------------------------------------

const SHORT_LABEL: Record<CityStageCode, string> = {
  CITY_OFFLINE: 'OFFLINE',
  EMERGENCY_POWER: 'EMERGENCY',
  MAIN_GRID: 'MAIN GRID',
  CITY_ILLUMINATED: 'ILLUMINATED',
};

/** Colour-coded city stage status. Shows a shorter label on narrow screens. */
export function StagePill({ city }: { city: CityRestorationState }) {
  return (
    <span className={`stage-pill stage-pill--${STAGE_LOOK[city.code].pill} mono`} title={`Stage ${city.stage}: ${city.label}`}>
      <span className="stage-pill-dot" aria-hidden="true" />
      <span className="stage-pill-long">{city.label}</span>
      <span className="stage-pill-short" aria-hidden="true">
        {SHORT_LABEL[city.code]}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Skyline
// ---------------------------------------------------------------------------

type SkylineProps = {
  city: CityRestorationState;
  /** `splash` is the taller feed hero without the progress footer. */
  variant?: 'game' | 'splash';
  /** Shift date; shown inside the card on narrow screens where the header chip is hidden. */
  utcDate?: string;
};

function progressCopy(city: CityRestorationState): string {
  const scaling = city.scalingMode === 'DAY_1_BASELINE' ? 'DAY 1 BASELINE' : '80% OF YESTERDAY';
  if (city.nextStageAt === null) return `FULL POWER RESTORED · ${city.totalSolvers} VERIFIED`;
  return `${city.totalSolvers}/${city.nextStageAt} TO NEXT STAGE · FULL POWER: ${city.fullPowerTarget} (${scaling})`;
}

function CitySkylineView({ city, variant = 'game', utcDate }: SkylineProps) {
  const rawId = useId();
  const id = `sky${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const stage = city.code;
  const look = STAGE_LOOK[stage];
  const stageClass = STAGE_CLASS[stage];
  const splash = variant === 'splash';

  return (
    <section className={`skyline skyline--${variant}`} aria-label={`City status: ${city.label}`}>
      <svg
        className={`skyline-svg sky--${stageClass}`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMax slice"
        role="img"
        aria-label={`Stage ${city.stage}, ${city.label}. ${city.totalSolvers} verified solvers.`}
      >
        <defs>
          <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={look.skyTop} />
            <stop offset="0.55" stopColor={look.skyMid} />
            <stop offset="1" stopColor={look.skyBottom} />
          </linearGradient>
          <radialGradient id={`${id}-mist`} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor={look.horizon} stopOpacity="1" />
            <stop offset="0.55" stopColor={look.horizon} stopOpacity="0.35" />
            <stop offset="1" stopColor={look.horizon} stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${id}-mist2`} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#22D3EE" stopOpacity="0.9" />
            <stop offset="1" stopColor="#22D3EE" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`${id}-beam-cyan`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#22D3EE" stopOpacity="1" />
            <stop offset="1" stopColor="#22D3EE" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${id}-beam-magenta`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#EC4899" stopOpacity="1" />
            <stop offset="1" stopColor="#EC4899" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${id}-water`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#22D3EE" />
            <stop offset="0.35" stopColor="#EC4899" />
            <stop offset="0.65" stopColor="#FBBF24" />
            <stop offset="1" stopColor="#22D3EE" />
          </linearGradient>
          <linearGradient id={`${id}-ground`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#070A1A" />
            <stop offset="1" stopColor="#03040C" />
          </linearGradient>
          {/* The only filter: a light 2px glow for energized cables. */}
          <filter id={`${id}-glow`} x="-5%" y="-50%" width="110%" height="200%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* 1. Sky and horizon mist */}
        <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill={`url(#${id}-sky)`} />
        <g className="sky-stars" fill="#CBD5FF">
          {STARS.map((s) => (
            <circle key={`${s.x}-${s.y}`} cx={s.x} cy={s.y} r={s.r} />
          ))}
        </g>
        <ellipse className="sky-mist" cx={400} cy={178} rx={520} ry={92} fill={`url(#${id}-mist)`} opacity={look.horizonOpacity} />
        <ellipse className="sky-mist sky-mist--aura" cx={210} cy={178} rx={300} ry={70} fill={`url(#${id}-mist2)`} />

        {/* 5 (behind the towers so they cut the light). Stage 4 searchlights */}
        <g className="sky-beams">
          {BEAMS.map((b) => (
            <polygon
              key={b.x}
              points={`${b.x - 3},${GROUND} ${b.x + 3},${GROUND} ${b.x + b.lean + 20},0 ${b.x + b.lean - 20},0`}
              fill={`url(#${id}-beam-${b.tone})`}
            />
          ))}
        </g>

        {/* 2. Far silhouettes */}
        <g className="sky-far">
          {FAR_TOWERS.map((t) => (
            <path key={t.x} d={farPath(t)} />
          ))}
        </g>
        <g className="sky-beacons">
          {BEACON_TOWERS.map((t, index) => {
            const apex = farApex(t);
            return (
              <circle
                key={t.x}
                className="beacon"
                cx={apex.x}
                cy={apex.y}
                r={1.6}
                fill={index % 2 === 0 ? '#EF4444' : '#F59E0B'}
                style={{ animationDelay: `${(index % 4) * 0.6}s` }}
              />
            );
          })}
        </g>

        {/* 3. Midground towers */}
        <g className="sky-mid">
          {MID_TOWERS.map((t) => (
            <g key={t.x}>
              <rect x={t.x} y={t.top} width={t.w} height={HEIGHT - t.top} />
              <Utility tower={t} />
            </g>
          ))}
        </g>
        <g className="sky-rim" fill="none" strokeWidth={1}>
          {MID_TOWERS.map((t) => (
            <path key={t.x} d={`M${t.x + 0.5} ${HEIGHT} V${t.top + 0.5} H${t.x + t.w - 0.5}`} />
          ))}
        </g>
        {WINDOW_GROUPS.map((group) => (
          <g key={group} className={`win win--${group}`} fill={WINDOW_FILL[group]}>
            {MID_WINDOWS[group].map((s) => (
              <rect key={`${s.x}-${s.y}`} x={s.x} y={s.y} width={s.w} height={s.h} />
            ))}
          </g>
        ))}

        {/* Ground */}
        <rect x="0" y={GROUND} width={WIDTH} height={HEIGHT - GROUND} fill={`url(#${id}-ground)`} />
        <rect className="sky-street" x="0" y={GROUND} width={WIDTH} height={1.2} />
        {/* Stage 4: neon reflections on the waterline. */}
        <rect className="sky-water" x="0" y={GROUND + 2} width={WIDTH} height={HEIGHT - GROUND - 2} fill={`url(#${id}-water)`} />

        {/* 4. Pylons and power lines */}
        <g className="sky-pylons" fill="none" strokeLinejoin="round">
          {PYLON_XS.map((x) => (
            <Pylon key={x} x={x} />
          ))}
        </g>
        <g className="sky-cables" fill="none" strokeLinecap="round">
          <path className="cable cable--upper" d={UPPER_CABLES} />
          <path className="cable cable--lower" d={LOWER_CABLES} />
        </g>
        <g className="sky-current" fill="none" strokeLinecap="round" filter={`url(#${id}-glow)`}>
          <path className="current current--lower" d={LOWER_CABLES} />
          <path className="current current--upper" d={UPPER_CABLES} />
        </g>
        <g className="sky-core" fill="none" strokeLinecap="round">
          <path d={LOWER_CABLES} />
          <path d={UPPER_CABLES} />
        </g>
      </svg>

      <span className="skyline-count mono tnum">
        {utcDate !== undefined && <span className="skyline-date">{utcDate.slice(5)} UTC · </span>}
        {city.totalSolvers} VERIFIED
      </span>

      {!splash && (
        <div className="skyline-footer" aria-label="Progress to next city stage">
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${city.progressPercent}%` }} />
          </div>
          <span className="progress-label mono tnum">{progressCopy(city)}</span>
        </div>
      )}
    </section>
  );
}

/**
 * Memoized: the skyline only changes when the city state does, so dragging the
 * wire (which re-renders the game screen on every step) never re-renders it.
 */
export const CitySkyline = memo(CitySkylineView);
