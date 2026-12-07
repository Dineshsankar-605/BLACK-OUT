import { memo, useEffect, useId, useMemo, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react';
import type { PublicPuzzle } from '../../shared/puzzle';
import { allAdjacentPairs, colOf, rowOf, toIndex } from '../../shared/puzzle/grid';
import { GRID_SIZE, TOTAL_CELLS } from '../../shared/puzzle/types';
import type { BlockedEdge } from '../../shared/puzzle/types';
import type { Direction } from '../game/pathController';

/**
 * 6x6 neon board, pure inline SVG.
 *
 * Performance notes (the drag hot path):
 * - The SVG's bounding box is measured on pointerdown and cached; it is only
 *   re-measured after a resize, rotation, or scroll.
 * - Moving inside one tile does nothing: a cell is only reported when it changes.
 * - Layers that never change while drawing (frame, labels, base tiles, borders,
 *   seams) are memoized components. Only visited fills, the wire, terminals,
 *   checkpoints and the head halo re-render as the path changes.
 * - There are no SVG filters anywhere on the board.
 */

const CELL = 54;
const ORIGIN = 34;
const SPAN = CELL * GRID_SIZE;
const VIEW = ORIGIN + SPAN + 10;
/** Pointer moves this close to a cell border are ignored to avoid flicker. */
const EDGE_DEAD_ZONE = 0.1;

export type BoardPhase = 'routing' | 'connected' | 'verified' | 'fault';

export type SeamFlash = { edge: BlockedEdge; token: number };

type GridBoardProps = {
  puzzle: PublicPuzzle;
  path: readonly number[];
  phase: BoardPhase;
  /** When true the board ignores all input (after a verified solve). */
  locked: boolean;
  flash: SeamFlash | null;
  onStepToCell: (cell: number) => void;
  onRewindToCell: (cell: number) => void;
  onDirection: (direction: Direction) => void;
  onUndo: () => void;
  onClear: () => void;
  onSubmit: () => void;
};

type Box = { left: number; top: number; width: number; height: number };

function cellCenter(cell: number): { x: number; y: number } {
  return { x: ORIGIN + colOf(cell) * CELL + CELL / 2, y: ORIGIN + rowOf(cell) * CELL + CELL / 2 };
}

/** The shared border between two orthogonally adjacent cells, as a line segment. */
function seamLine(a: number, b: number): { x1: number; y1: number; x2: number; y2: number } {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  if (high - low === 1) {
    const x = ORIGIN + (colOf(low) + 1) * CELL;
    const y = ORIGIN + rowOf(low) * CELL;
    return { x1: x, y1: y, x2: x, y2: y + CELL };
  }
  const y = ORIGIN + (rowOf(low) + 1) * CELL;
  const x = ORIGIN + colOf(low) * CELL;
  return { x1: x, y1: y, x2: x + CELL, y2: y };
}

function isBlockedEdge(edges: readonly BlockedEdge[], a: number, b: number): boolean {
  return edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/** Maps a pointer position to a cell index using a cached box, or null outside the grid. */
function hitCell(box: Box, clientX: number, clientY: number, avoidBorders: boolean): number | null {
  if (box.width === 0 || box.height === 0) return null;
  const scale = Math.min(box.width, box.height) / VIEW;
  const offsetX = (box.width - VIEW * scale) / 2;
  const offsetY = (box.height - VIEW * scale) / 2;
  const x = (clientX - box.left - offsetX) / scale - ORIGIN;
  const y = (clientY - box.top - offsetY) / scale - ORIGIN;
  if (x < 0 || y < 0 || x >= SPAN || y >= SPAN) return null;
  const col = Math.floor(x / CELL);
  const row = Math.floor(y / CELL);
  if (avoidBorders) {
    const fx = x / CELL - col;
    const fy = y / CELL - row;
    if (fx < EDGE_DEAD_ZONE || fx > 1 - EDGE_DEAD_ZONE || fy < EDGE_DEAD_ZONE || fy > 1 - EDGE_DEAD_ZONE) {
      return null;
    }
  }
  return toIndex(row, col);
}

type DragState = { pointerId: number; lastCell: number | null };

/** Frame, coordinate labels and the 36 base tiles. Never changes while drawing. */
const BoardBase = memo(function BoardBase() {
  const frameX = ORIGIN - 6;
  const frameSize = SPAN + 12;
  const bracket = 16;
  const corners = [
    `M${frameX} ${frameX + bracket} V${frameX} H${frameX + bracket}`,
    `M${frameX + frameSize - bracket} ${frameX} H${frameX + frameSize} V${frameX + bracket}`,
    `M${frameX + frameSize} ${frameX + frameSize - bracket} V${frameX + frameSize} H${frameX + frameSize - bracket}`,
    `M${frameX + bracket} ${frameX + frameSize} H${frameX} V${frameX + frameSize - bracket}`,
  ];
  const labels: ReactElement[] = [];
  for (let i = 0; i < GRID_SIZE; i++) {
    labels.push(
      <text key={`c${i}`} className="board-label" x={ORIGIN + i * CELL + CELL / 2} y={ORIGIN - 14} textAnchor="middle">
        {i + 1}
      </text>,
      <text key={`r${i}`} className="board-label" x={ORIGIN - 17} y={ORIGIN + i * CELL + CELL / 2} textAnchor="middle" dominantBaseline="central">
        {i + 1}
      </text>
    );
  }
  const tiles: ReactElement[] = [];
  for (let cell = 0; cell < TOTAL_CELLS; cell++) {
    tiles.push(
      <rect
        key={cell}
        x={ORIGIN + colOf(cell) * CELL + 1.5}
        y={ORIGIN + rowOf(cell) * CELL + 1.5}
        width={CELL - 3}
        height={CELL - 3}
        rx={5}
        fill="#221D42"
      />
    );
  }
  return (
    <g>
      <rect className="frame-glow" x={frameX} y={frameX} width={frameSize} height={frameSize} rx={10} />
      <rect className="frame-line" x={frameX} y={frameX} width={frameSize} height={frameSize} rx={10} />
      <path className="frame-brackets" d={corners.join(' ')} />
      {labels}
      {tiles}
    </g>
  );
});

/** Bright open borders and dull blocked seams. Depends only on the breaker list. */
const BoardBorders = memo(function BoardBorders({ blockedEdges }: { blockedEdges: readonly BlockedEdge[] }) {
  const openEdges = useMemo(
    () => allAdjacentPairs().filter(([a, b]) => !isBlockedEdge(blockedEdges, a, b)),
    [blockedEdges]
  );
  return (
    <g>
      {/* Open borders: bright and live. Blocked seams below replace them. */}
      <g strokeLinecap="round">
        {openEdges.map(([a, b]) => {
          const line = seamLine(a, b);
          const inset = line.x1 === line.x2 ? { dx: 0, dy: 4 } : { dx: 4, dy: 0 };
          return (
            <g key={`${a}-${b}`}>
              <line
                x1={line.x1 + inset.dx}
                y1={line.y1 + inset.dy}
                x2={line.x2 - inset.dx}
                y2={line.y2 - inset.dy}
                stroke="#7DB7FF"
                strokeWidth={5}
                opacity={0.32}
              />
              <line
                x1={line.x1 + inset.dx}
                y1={line.y1 + inset.dy}
                x2={line.x2 - inset.dx}
                y2={line.y2 - inset.dy}
                stroke="#B9E4FF"
                strokeWidth={1.8}
              />
            </g>
          );
        })}
      </g>

      {/* Tripped breakers: matte, unlit, strictly on the shared border. */}
      {blockedEdges.map(([a, b]) => {
        const line = seamLine(a, b);
        const vertical = line.x1 === line.x2;
        const cx = (line.x1 + line.x2) / 2;
        const cy = (line.y1 + line.y2) / 2;
        return (
          <g key={`blocked-${a}-${b}`}>
            {vertical ? (
              <rect x={cx - 4} y={line.y1 + 4} width={8} height={CELL - 8} rx={2} fill="#262438" />
            ) : (
              <rect x={line.x1 + 4} y={cy - 4} width={CELL - 8} height={8} rx={2} fill="#262438" />
            )}
            <line
              x1={vertical ? cx : line.x1 + 6}
              y1={vertical ? line.y1 + 6 : cy}
              x2={vertical ? cx : line.x2 - 6}
              y2={vertical ? line.y2 - 6 : cy}
              stroke="#475569"
              strokeWidth={2}
            />
            <text className="seam-x" x={cx} y={cy} textAnchor="middle" dominantBaseline="central">
              ×
            </text>
          </g>
        );
      })}
    </g>
  );
});

export function GridBoard({
  puzzle,
  path,
  phase,
  locked,
  flash,
  onStepToCell,
  onRewindToCell,
  onDirection,
  onUndo,
  onClear,
  onSubmit,
}: GridBoardProps) {
  const rawId = useId();
  const gradientId = `board${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const drag = useRef<DragState | null>(null);
  const boxRef = useRef<Box | null>(null);

  const visited = new Set(path);
  const head = path[path.length - 1];
  const reachedEnd = head === puzzle.end;

  // The cached box is only valid until the layout moves. Resizes, rotations and
  // scrolling invalidate it; a window blur also drops any half-finished drag.
  useEffect(() => {
    const invalidate = (): void => {
      boxRef.current = null;
    };
    const endAll = (): void => {
      drag.current = null;
    };
    window.addEventListener('resize', invalidate);
    window.addEventListener('orientationchange', invalidate);
    window.addEventListener('scroll', invalidate, true);
    window.addEventListener('blur', endAll);
    return () => {
      window.removeEventListener('resize', invalidate);
      window.removeEventListener('orientationchange', invalidate);
      window.removeEventListener('scroll', invalidate, true);
      window.removeEventListener('blur', endAll);
    };
  }, []);

  // Desktop keyboard controls. Arrow/WASD move, Backspace/Z undo, R clear, Enter submit.
  useEffect(() => {
    if (locked) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const move: Direction | null =
        key === 'arrowup' || key === 'w'
          ? 'UP'
          : key === 'arrowdown' || key === 's'
            ? 'DOWN'
            : key === 'arrowleft' || key === 'a'
              ? 'LEFT'
              : key === 'arrowright' || key === 'd'
                ? 'RIGHT'
                : null;
      if (move !== null) {
        event.preventDefault();
        onDirection(move);
      } else if (key === 'backspace' || key === 'z') {
        event.preventDefault();
        onUndo();
      } else if (key === 'r') {
        event.preventDefault();
        onClear();
      } else if (key === 'enter') {
        // A focused button already turns Enter into a click; do not submit twice.
        if (event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        onSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [locked, onDirection, onUndo, onClear, onSubmit]);

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (locked) return;
    // Measure once per gesture; every pointermove then reuses this box.
    const rect = event.currentTarget.getBoundingClientRect();
    const box: Box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    boxRef.current = box;
    const cell = hitCell(box, event.clientX, event.clientY, false);
    if (cell === null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, lastCell: cell };
    if (visited.has(cell) && cell !== head) onRewindToCell(cell);
    else onStepToCell(cell);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const active = drag.current;
    if (locked || active === null || active.pointerId !== event.pointerId) return;
    let box = boxRef.current;
    if (box === null) {
      const rect = event.currentTarget.getBoundingClientRect();
      box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      boxRef.current = box;
    }
    const cell = hitCell(box, event.clientX, event.clientY, true);
    // Sliding inside the same tile (or along a border) does no work at all.
    if (cell === null || cell === active.lastCell) return;
    active.lastCell = cell;
    onStepToCell(cell);
  };

  // pointerup, pointercancel and lostpointercapture all end the drag, so a touch
  // interrupted by the OS or a WebView gesture can never leave the board "stuck".
  const endDrag = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (drag.current !== null && drag.current.pointerId === event.pointerId) {
      drag.current = null;
    }
  };

  const conduit = path
    .map((cell) => {
      const { x, y } = cellCenter(cell);
      return `${x},${y}`;
    })
    .join(' ');
  const headCenter = head === undefined ? null : cellCenter(head);
  const startCenter = cellCenter(puzzle.start);
  const endCenter = cellCenter(puzzle.end);
  const flashSeam = flash === null ? null : seamLine(flash.edge[0], flash.edge[1]);

  return (
    <div className={`board board--${phase}`}>
      <svg
        className="board-svg"
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        role="group"
        aria-label="Power grid. Draw one wire from IN to OUT through all 36 cells."
        tabIndex={0}
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <defs>
          <linearGradient id={`${gradientId}-halo`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#00F0FF" />
            <stop offset="1" stopColor="#FF2A85" />
          </linearGradient>
        </defs>

        <BoardBase />

        {/* Visited tiles: a soft cyan-violet tint over the base tile. */}
        <g pointerEvents="none">
          {path.map((cell) => (
            <rect
              key={cell}
              x={ORIGIN + colOf(cell) * CELL + 1.5}
              y={ORIGIN + rowOf(cell) * CELL + 1.5}
              width={CELL - 3}
              height={CELL - 3}
              rx={5}
              fill="#27306E"
            />
          ))}
        </g>

        <BoardBorders blockedEdges={puzzle.blockedEdges} />

        {flash !== null && flashSeam !== null && (
          <line
            key={flash.token}
            className="seam-flash"
            x1={flashSeam.x1}
            y1={flashSeam.y1}
            x2={flashSeam.x2}
            y2={flashSeam.y2}
            stroke="#FF2A55"
            strokeWidth={8}
            strokeLinecap="round"
          />
        )}

        {/* Electrical conduit: soft cyan underlay + sharp white-cyan core. No filters. */}
        {path.length > 1 && (
          <g fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
            <polyline points={conduit} stroke="#00F0FF" strokeWidth={16} opacity={0.3} />
            <polyline points={conduit} stroke="#E0FBFF" strokeWidth={5} />
            {/* Verified solve: a bright pulse travels IN to OUT once (hidden under reduced motion). */}
            {phase === 'verified' && (
              <polyline className="surge" points={conduit} pathLength={100} stroke="#FFFFFF" strokeWidth={9} />
            )}
          </g>
        )}

        {/* OUT terminal: intensifies when the wire reaches it. */}
        <g className={`terminal terminal--out${reachedEnd ? ' terminal--reached' : ''}`} pointerEvents="none">
          <circle className="terminal-aura" cx={endCenter.x} cy={endCenter.y} r={25} />
          <circle className="terminal-ring" cx={endCenter.x} cy={endCenter.y} r={19} />
          <circle className="terminal-ring-inner" cx={endCenter.x} cy={endCenter.y} r={15} />
          <text className="terminal-text" x={endCenter.x} y={endCenter.y} textAnchor="middle" dominantBaseline="central">
            OUT
          </text>
        </g>

        {/* IN terminal. */}
        <g className="terminal terminal--in" pointerEvents="none">
          <circle className="terminal-aura" cx={startCenter.x} cy={startCenter.y} r={25} />
          <circle className="terminal-ring" cx={startCenter.x} cy={startCenter.y} r={19} />
          <text className="terminal-text" x={startCenter.x} y={startCenter.y} textAnchor="middle" dominantBaseline="central">
            IN
          </text>
        </g>

        {/* Checkpoints. Every badge uses exactly the same markup and styling. */}
        {puzzle.checkpoints.map((checkpoint) => {
          const { x, y } = cellCenter(checkpoint.cell);
          const on = visited.has(checkpoint.cell);
          return (
            <g key={`${checkpoint.number}-${checkpoint.cell}`} pointerEvents="none">
              <circle className={`cp-ring${on ? ' cp-ring--on' : ''}`} cx={x} cy={y} r={20} />
              <circle className="cp-badge" cx={x} cy={y} r={15} />
              <text className="cp-digit" x={x} y={y} textAnchor="middle" dominantBaseline="central">
                {checkpoint.number}
              </text>
            </g>
          );
        })}

        {headCenter !== null && (
          <circle
            className="head-halo"
            cx={headCenter.x}
            cy={headCenter.y}
            r={22}
            fill="none"
            stroke={`url(#${gradientId}-halo)`}
            strokeWidth={3}
            pointerEvents="none"
          />
        )}
      </svg>
    </div>
  );
}
