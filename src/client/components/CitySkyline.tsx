import { memo, useId } from 'react';
import type { ReactElement } from 'react';
import type { CityRestorationState, CityStageCode } from '../../shared/community';

/**
 * 4-stage "Neon Metropolis + flanking power pylons" banner. Pure inline SVG:
 * gradients, layered silhouettes, a centre suspension bridge. No images, no
 * filters, no external resources.
 */

const WIDTH = 360;
const HEIGHT = 150;
const GROUND = 132;

type Tower = { x: number; w: number; h: number };

const FRONT_TOWERS: readonly Tower[] = [
  { x: 30, w: 22, h: 56 },
  { x: 54, w: 18, h: 78 },
  { x: 74, w: 24, h: 48 },
  { x: 100, w: 20, h: 92 },
  { x: 122, w: 24, h: 64 },
  { x: 214, w: 24, h: 62 },
  { x: 240, w: 20, h: 98 },
  { x: 262, w: 24, h: 52 },
  { x: 288, w: 18, h: 76 },
  { x: 308, w: 22, h: 58 },
];

const BACK_TOWERS: readonly Tower[] = [
  { x: 40, w: 18, h: 70 },
  { x: 88, w: 16, h: 84 },
  { x: 136, w: 14, h: 52 },
  { x: 208, w: 12, h: 58 },
  { x: 256, w: 16, h: 80 },
  { x: 300, w: 16, h: 66 },
];

const PYLON_XS: readonly number[] = [14, 346];
const BRIDGE = { left: 148, right: 212, deckY: 122, towerXs: [168, 192], towerTopY: 80 };

const AMBER = '#FFB020';
const LIT_STAGE_3: readonly string[] = ['#00F0FF', '#FF2A85', '#FFC837'];
const LIT_STAGE_4: readonly string[] = ['#00F0FF', '#FF2A85', '#FFC837', '#10F5A0'];

type SkyStop = { offset: number; color: string };

type Palette = {
  sky: readonly SkyStop[];
  towerFill: string;
  backFill: string;
  rim: string;
  pylon: string;
  windowOff: string;
  pill: string;
};

const PALETTES: Record<CityStageCode, Palette> = {
  CITY_OFFLINE: {
    sky: [
      { offset: 0, color: '#05030F' },
      { offset: 0.6, color: '#0B091D' },
      { offset: 1, color: '#1B1440' },
    ],
    towerFill: '#0F0D26',
    backFill: '#0C0A1F',
    rim: '#5B5FA8',
    pylon: '#262A5C',
    windowOff: '#17153A',
    pill: 'crimson',
  },
  EMERGENCY_POWER: {
    sky: [
      { offset: 0, color: '#0B091D' },
      { offset: 0.5, color: '#2A1650' },
      { offset: 0.82, color: '#8A3A22' },
      { offset: 1, color: '#FFB020' },
    ],
    towerFill: '#120F28',
    backFill: '#0E0B22',
    rim: '#8A5A4A',
    pylon: '#2C2450',
    windowOff: '#1A1738',
    pill: 'amber',
  },
  MAIN_GRID: {
    sky: [
      { offset: 0, color: '#2A1B6E' },
      { offset: 0.55, color: '#1F3FA8' },
      { offset: 1, color: '#0E2A6B' },
    ],
    towerFill: '#101040',
    backFill: '#0C0C34',
    rim: '#4A78D8',
    pylon: '#2C3C8A',
    windowOff: '#1A1E5A',
    pill: 'cyan',
  },
  CITY_ILLUMINATED: {
    sky: [
      { offset: 0, color: '#120A3A' },
      { offset: 0.5, color: '#2B1A7A' },
      { offset: 1, color: '#0B6E8A' },
    ],
    towerFill: '#161046',
    backFill: '#100B38',
    rim: '#7EF0FF',
    pylon: '#3A4CB0',
    windowOff: '#1B1A5A',
    pill: 'emerald',
  },
};

function mix(a: number, b: number, c: number): number {
  return (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0;
}

function pick(list: readonly string[], n: number): string {
  return list[n % list.length] ?? '#FFFFFF';
}

/** The lit colour of one window for a stage, or null when it is dark. */
function windowColor(
  stage: CityStageCode,
  tower: Tower,
  row: number,
  col: number,
  rows: number
): string | null {
  const m = mix(tower.x, row, col);
  switch (stage) {
    case 'CITY_OFFLINE':
      return null;
    case 'EMERGENCY_POWER':
      return row < 2 && m % 3 !== 0 ? AMBER : null;
    case 'MAIN_GRID':
      return row < Math.ceil(rows * 0.65) && m % 4 !== 0 ? pick(LIT_STAGE_3, m >>> 3) : null;
    case 'CITY_ILLUMINATED':
      return m % 7 !== 0 ? pick(LIT_STAGE_4, m >>> 3) : null;
  }
}

function TowerShape({ tower, stage, palette }: { tower: Tower; stage: CityStageCode; palette: Palette }) {
  const top = GROUND - tower.h;
  const cols = Math.max(1, Math.floor((tower.w - 4) / 6));
  const rows = Math.max(1, Math.floor((tower.h - 8) / 9));
  const windows: ReactElement[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const color = windowColor(stage, tower, row, col, rows);
      windows.push(
        <rect
          key={`${row}-${col}`}
          x={tower.x + 3 + col * 6}
          y={GROUND - 9 - row * 9}
          width={3}
          height={4}
          fill={color ?? palette.windowOff}
        />
      );
    }
  }
  return (
    <g>
      <rect x={tower.x} y={top} width={tower.w} height={tower.h} fill={palette.towerFill} />
      <line
        x1={tower.x + 0.5}
        y1={top}
        x2={tower.x + 0.5}
        y2={GROUND}
        stroke={palette.rim}
        strokeWidth={1}
        opacity={stage === 'CITY_OFFLINE' ? 0.55 : 0.35}
      />
      <line x1={tower.x} y1={top + 0.5} x2={tower.x + tower.w} y2={top + 0.5} stroke={palette.rim} strokeWidth={1} opacity={0.4} />
      {windows}
    </g>
  );
}

function Pylon({ x, color }: { x: number; color: string }) {
  const apexY = GROUND - 100;
  return (
    <g stroke={color} strokeWidth={1.4} fill="none" strokeLinejoin="round">
      <path d={`M${x - 9} ${GROUND} L${x} ${apexY} L${x + 9} ${GROUND}`} />
      <path d={`M${x - 11} ${GROUND - 86} H${x + 11}`} />
      <path d={`M${x - 9} ${GROUND - 70} H${x + 9}`} />
      <path
        d={`M${x - 7} ${GROUND - 20} L${x + 7} ${GROUND - 44} L${x - 5} ${GROUND - 62} L${x + 4} ${GROUND - 84}`}
        strokeWidth={1}
      />
      <path d={`M${x + 7} ${GROUND - 20} L${x - 7} ${GROUND - 44} L${x + 5} ${GROUND - 62}`} strokeWidth={1} />
    </g>
  );
}

function Stars() {
  const stars: ReactElement[] = [];
  for (let i = 0; i < 16; i++) {
    const m = mix(i, 7, 3);
    stars.push(
      <circle key={i} cx={8 + (m % 344)} cy={4 + ((m >>> 9) % 56)} r={0.7 + ((m >>> 5) % 3) * 0.3} fill="#CFD8FF" opacity={0.55} />
    );
  }
  return <g>{stars}</g>;
}

function Beacons() {
  const sites = [
    ...FRONT_TOWERS.filter((t) => t.h >= 76).map((t) => ({ x: t.x + t.w / 2, y: GROUND - t.h - 2 })),
    ...PYLON_XS.map((x) => ({ x, y: GROUND - 102 })),
  ];
  return (
    <g>
      {sites.map((site, index) => (
        <circle
          key={`${site.x}-${site.y}`}
          className="beacon"
          cx={site.x}
          cy={site.y}
          r={2.2}
          fill="#FF3B5C"
          style={{ animationDelay: `${(index % 4) * 0.45}s` }}
        />
      ))}
    </g>
  );
}

function StreetLights({ color }: { color: string }) {
  const lamps: ReactElement[] = [];
  for (let x = 6; x < WIDTH; x += 17) {
    lamps.push(<circle key={x} cx={x} cy={GROUND - 1.5} r={1.5} fill={color} />);
  }
  return <g opacity={0.95}>{lamps}</g>;
}

function BridgeShape({ stage, deckColor }: { stage: CityStageCode; deckColor: string }) {
  const lit = stage !== 'CITY_OFFLINE';
  const tops = BRIDGE.towerXs;
  const cable = lit ? deckColor : '#2C2F6B';
  const lights: ReactElement[] = [];
  for (let x = BRIDGE.left + 4; x < BRIDGE.right; x += 6) {
    lights.push(<circle key={x} cx={x} cy={BRIDGE.deckY - 1.5} r={1} fill={lit ? deckColor : '#262A5C'} />);
  }
  return (
    <g>
      <rect x={BRIDGE.left} y={BRIDGE.deckY} width={BRIDGE.right - BRIDGE.left} height={3} fill={lit ? deckColor : '#262A5C'} opacity={lit ? 0.9 : 1} />
      {tops.map((x) => (
        <rect key={x} x={x - 1.5} y={BRIDGE.towerTopY} width={3} height={BRIDGE.deckY - BRIDGE.towerTopY} fill={lit ? deckColor : '#262A5C'} />
      ))}
      <path
        d={`M${BRIDGE.left} ${BRIDGE.deckY} Q${tops[0] ?? 168} ${BRIDGE.towerTopY + 2} ${tops[0] ?? 168} ${BRIDGE.towerTopY} Q${(BRIDGE.left + BRIDGE.right) / 2} ${BRIDGE.deckY - 4} ${tops[1] ?? 192} ${BRIDGE.towerTopY} Q${tops[1] ?? 192} ${BRIDGE.towerTopY + 2} ${BRIDGE.right} ${BRIDGE.deckY}`}
        fill="none"
        stroke={cable}
        strokeWidth={1.2}
      />
      {lights}
    </g>
  );
}

function PowerLines({ id }: { id: string }) {
  const y1 = GROUND - 86;
  const y2 = GROUND - 70;
  const leftX = (PYLON_XS[0] ?? 14) + 11;
  const rightX = (PYLON_XS[1] ?? 346) - 11;
  return (
    <g fill="none" strokeLinecap="round">
      <path d={`M${leftX} ${y1} Q180 ${y1 + 26} ${rightX} ${y1}`} stroke={`url(#${id}-line)`} strokeWidth={5} opacity={0.28} />
      <path d={`M${leftX} ${y1} Q180 ${y1 + 26} ${rightX} ${y1}`} stroke="#B8FBFF" strokeWidth={1.3} />
      <path d={`M${leftX - 2} ${y2} Q180 ${y2 + 20} ${rightX + 2} ${y2}`} stroke={`url(#${id}-line)`} strokeWidth={5} opacity={0.28} />
      <path d={`M${leftX - 2} ${y2} Q180 ${y2 + 20} ${rightX + 2} ${y2}`} stroke="#B8FBFF" strokeWidth={1.3} />
    </g>
  );
}

function Spotlights({ id }: { id: string }) {
  const sources = FRONT_TOWERS.filter((t) => t.h >= 76);
  return (
    <g>
      {sources.map((tower, index) => {
        const cx = tower.x + tower.w / 2;
        const y = GROUND - tower.h;
        const lean = index % 2 === 0 ? 34 : -34;
        return (
          <polygon
            key={tower.x}
            points={`${cx - 3},${y} ${cx + 3},${y} ${cx + lean + 12},${y - 96} ${cx + lean - 12},${y - 96}`}
            fill={`url(#${id}-beam)`}
          />
        );
      })}
    </g>
  );
}

function Aurora({ id }: { id: string }) {
  return (
    <g opacity={0.5}>
      <ellipse cx={90} cy={26} rx={120} ry={14} fill={`url(#${id}-aurora-a)`} transform="rotate(-8 90 26)" />
      <ellipse cx={270} cy={20} rx={110} ry={12} fill={`url(#${id}-aurora-b)`} transform="rotate(6 270 20)" />
    </g>
  );
}

type SkylineProps = {
  city: CityRestorationState;
  /** Compact mode is used by the inline feed splash. */
  compact?: boolean;
};

function CitySkylineView({ city, compact = false }: SkylineProps) {
  const rawId = useId();
  const id = `sky${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const stage = city.code;
  const palette = PALETTES[stage];
  const lit = stage !== 'CITY_OFFLINE';
  const deckColor = stage === 'EMERGENCY_POWER' ? AMBER : stage === 'MAIN_GRID' ? '#00F0FF' : '#10F5A0';
  const pylonLit = stage === 'MAIN_GRID' || stage === 'CITY_ILLUMINATED';

  const remaining = city.nextStageAt === null ? null : Math.max(0, city.nextStageAt - city.totalSolvers);
  const progressLabel =
    city.nextStageAt === null
      ? 'FULL POWER RESTORED'
      : `${city.totalSolvers}/${city.nextStageAt} VERIFIED SOLVES TO NEXT STAGE · FULL POWER AT ${city.fullPowerTarget} (${city.scalingMode === 'DAY_1_BASELINE' ? 'DAY 1 BASELINE' : 'SCALED FROM YESTERDAY'})`;

  return (
    <section className={`skyline${compact ? ' skyline--compact' : ''}`} aria-label={`City status: ${city.label}`}>
      <div className="skyline-frame">
        <svg
          className="skyline-svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="xMidYMid slice"
          role="img"
          aria-label={`${city.label}. ${city.totalSolvers} verified solvers.`}
        >
          <defs>
            <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
              {palette.sky.map((stop) => (
                <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
              ))}
            </linearGradient>
            <radialGradient id={`${id}-horizon`} cx="0.5" cy="1" r="0.75">
              <stop offset="0" stopColor="#FFB020" stopOpacity="0.85" />
              <stop offset="0.6" stopColor="#FF6A2B" stopOpacity="0.28" />
              <stop offset="1" stopColor="#FF6A2B" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={`${id}-line`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#00F0FF" />
              <stop offset="1" stopColor="#FF2A85" />
            </linearGradient>
            <linearGradient id={`${id}-beam`} x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="#E0FBFF" stopOpacity="0.5" />
              <stop offset="1" stopColor="#00F0FF" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}-water`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#00F0FF" />
              <stop offset="0.35" stopColor="#FF2A85" />
              <stop offset="0.65" stopColor="#FFC837" />
              <stop offset="1" stopColor="#10F5A0" />
            </linearGradient>
            <linearGradient id={`${id}-aurora-a`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#8B5CFF" stopOpacity="0" />
              <stop offset="0.5" stopColor="#8B5CFF" stopOpacity="0.8" />
              <stop offset="1" stopColor="#00F0FF" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}-aurora-b`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#00F0FF" stopOpacity="0" />
              <stop offset="0.5" stopColor="#10F5A0" stopOpacity="0.7" />
              <stop offset="1" stopColor="#FF2A85" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}-dark-water`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#0A0820" />
              <stop offset="1" stopColor="#05030F" />
            </linearGradient>
          </defs>

          <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill={`url(#${id}-sky)`} />
          {stage !== 'CITY_ILLUMINATED' && <Stars />}
          {stage === 'CITY_ILLUMINATED' && <Aurora id={id} />}
          {stage === 'EMERGENCY_POWER' && (
            <ellipse cx={180} cy={GROUND} rx={200} ry={70} fill={`url(#${id}-horizon)`} />
          )}

          {BACK_TOWERS.map((tower) => (
            <rect key={tower.x} x={tower.x} y={GROUND - tower.h} width={tower.w} height={tower.h} fill={palette.backFill} />
          ))}
          {stage === 'CITY_ILLUMINATED' && <Spotlights id={id} />}
          {FRONT_TOWERS.map((tower) => (
            <TowerShape key={tower.x} tower={tower} stage={stage} palette={palette} />
          ))}

          <BridgeShape stage={stage} deckColor={deckColor} />
          {PYLON_XS.map((x) => (
            <Pylon key={x} x={x} color={pylonLit ? '#7DEBFF' : palette.pylon} />
          ))}
          {pylonLit && <PowerLines id={id} />}

          <rect x="0" y={GROUND} width={WIDTH} height={HEIGHT - GROUND} fill={`url(#${id}-dark-water)`} />
          {stage === 'CITY_ILLUMINATED' && (
            <rect x="0" y={GROUND + 2} width={WIDTH} height={HEIGHT - GROUND - 2} fill={`url(#${id}-water)`} opacity={0.6} />
          )}
          {lit && <StreetLights color={stage === 'EMERGENCY_POWER' ? AMBER : '#FFC837'} />}
          {stage === 'CITY_OFFLINE' && <Beacons />}
        </svg>
        <span className={`stage-pill stage-pill--${palette.pill}`}>
          STAGE {city.stage} · {city.label}
        </span>
        <span className="skyline-count tnum">{city.totalSolvers} VERIFIED</span>
      </div>
      {!compact && (
        <div className="progress" aria-label="Progress to next city stage">
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${city.progressPercent}%` }} />
          </div>
          <span className="progress-label tnum">
            {progressLabel}
            {remaining !== null ? ` (${city.progressPercent}%)` : ''}
          </span>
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
