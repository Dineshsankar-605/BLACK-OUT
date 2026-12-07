import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IntercomBar } from '../components/IntercomBar';
import { LiveIntercom } from '../components/LiveIntercom';
import {
  HINT_TRIGGERS,
  INTERCOM_HINTS,
  INTERCOM_LINES,
  INTERCOM_TIMING,
  INTERCOM_TRIGGERS,
  PROGRESS_HALF_CELLS,
  SOLVED_LINES,
  createIntercomEngine,
  createLinePicker,
  solveVariant,
  usesHint,
} from './intercomLines';
import type { IntercomEngine, IntercomTrigger } from './intercomLines';

// ---------------------------------------------------------------------------
// Helpers: a fake clock, a seeded RNG, and a snake path across the board
// ---------------------------------------------------------------------------

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
  };
}

/** Small deterministic LCG so shuffles differ per seed but repeat per run. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Boustrophedon over the 6x6 board starting at cell 0. */
const SNAKE: readonly number[] = Array.from({ length: 36 }, (_, i) => {
  const row = Math.floor(i / 6);
  const col = row % 2 === 0 ? i % 6 : 5 - (i % 6);
  return row * 6 + col;
});
const wire = (n: number): number[] => SNAKE.slice(0, n);

/** Checkpoints far down the snake, so node hits never fire before the half-board milestone. */
const LATE_NODES = [SNAKE[30] ?? 0, SNAKE[31] ?? 0, SNAKE[32] ?? 0, SNAKE[33] ?? 0, SNAKE[34] ?? 0];

function setup(options: { nodes?: readonly number[]; completed?: boolean; seed?: number } = {}) {
  const clock = fakeClock();
  const engine = createIntercomEngine({ now: clock.now, random: seeded(options.seed ?? 7) });
  engine.newBoard({ checkpointCells: options.nodes ?? LATE_NODES, initialPath: wire(1), completed: options.completed ?? false });
  return { clock, engine };
}

/**
 * Lets any deferred line surface, then lets the cooldown expire again, so the
 * next low-priority line shows at once. Stays well under the 11 s idle mark.
 */
function settle(clock: ReturnType<typeof fakeClock>, engine: IntercomEngine) {
  clock.advance(INTERCOM_TIMING.alertHoldMs + 100);
  engine.tick();
  clock.advance(INTERCOM_TIMING.alertHoldMs + 100);
  engine.tick();
}

const pool = (trigger: Exclude<IntercomTrigger, 'SOLVED'>): readonly string[] => INTERCOM_LINES[trigger];
const render = (engine: IntercomEngine): string => renderToStaticMarkup(createElement(LiveIntercom, { engine, active: true }));
const decode = (html: string): string => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');

// ---------------------------------------------------------------------------
// Message bank
// ---------------------------------------------------------------------------

describe('intercom message bank', () => {
  const all = [
    ...Object.values(INTERCOM_LINES).flat(),
    ...Object.values(INTERCOM_HINTS).flat(),
    ...Object.values(SOLVED_LINES).flat(),
  ];

  it('covers all 8 triggers with at least 5 lines each (victory split into 4 speed pools)', () => {
    expect(INTERCOM_TRIGGERS).toHaveLength(8);
    for (const lines of Object.values(INTERCOM_LINES)) expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(Object.values(SOLVED_LINES).flat().length).toBeGreaterThanOrEqual(10);
    for (const lines of Object.values(SOLVED_LINES)) expect(lines.length).toBeGreaterThanOrEqual(3);
  });

  it('contains the requested lines verbatim', () => {
    const required = [
      'POWER GRID IS OFFLINE. NO PRESSURE, JUST 4 MILLION PEOPLE IN THE DARK.',
      'AH SHIT, HERE WE GO AGAIN.',
      'STILL THINKING? THE ENTIRE SECTOR IS RUNNING ON VIBES AND AA BATTERIES.',
      "IT'S BEEN 84 YEARS... SECTOR 7 STARTED BURNING FURNITURE FOR LIGHT.",
      'CTRL+Z IN REAL LIFE. RESPECTABLE.',
      'ERROR 400: SKILL ISSUE DETECTED IN SECTOR 3. TRY AGAIN.',
      'POWER SURGE RISING — LAND IT ON OUT TO SEAL THE DEAL.',
      'SPEEDRUN WORLD RECORD PACE. MISSION PASSED · RESPECT +999.',
      'GG EZ. LIGHTS ARE BACK ON AND THE OVERLORD IS SATISFIED.',
      'NEVER IN DOUBT. (DO NOT CHECK THE TIMER.) CITY RESTORED.',
      'MISSION PASSED · RESPECT +999 // GRID STABILIZED. STAY ALERT, OPERATOR.',
    ];
    for (const line of required) expect(all).toContain(line);
  });

  it('has no duplicates, no blanks, and every line fits the 3-line banner (<= 80 chars)', () => {
    expect(new Set(all).size).toBe(all.length);
    for (const line of all) {
      expect(line.trim().length).toBeGreaterThan(10);
      expect(line.length).toBeLessThanOrEqual(80);
      expect(line).toBe(line.toUpperCase());
    }
  });
});

// ---------------------------------------------------------------------------
// The 8 triggers
// ---------------------------------------------------------------------------

describe('intercom triggers', () => {
  it('1. BOOT: a fresh engine and a new board show a BOOT line at once (never blank)', () => {
    const fresh = createIntercomEngine({ random: seeded(1) });
    expect(fresh.current().trigger).toBe('BOOT');
    expect(pool('BOOT')).toContain(fresh.current().text);

    const { engine } = setup();
    expect(engine.current().trigger).toBe('BOOT');
    const html = render(engine);
    expect(html).toContain('data-trigger="BOOT"');
    expect(pool('BOOT')).toContain(decode(html.match(/class="intercom-text mono">([^<]+)</)?.[1] ?? ''));
  });

  it('2. FIRST_MOVE: the wire leaving the IN cell', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    engine.observePath(wire(2));
    expect(engine.current().trigger).toBe('FIRST_MOVE');
    expect(pool('FIRST_MOVE')).toContain(engine.current().text);
    // Only the first step: further steps do not repeat it.
    clock.advance(5_000);
    engine.observePath(wire(3));
    expect(engine.current().trigger).toBe('FIRST_MOVE');
  });

  it('2b. FIRST_MOVE inside the boot cooldown waits, then appears on the next tick', () => {
    const { clock, engine } = setup();
    engine.observePath(wire(2));
    expect(engine.current().trigger).toBe('BOOT');
    clock.advance(INTERCOM_TIMING.cooldownMs);
    engine.tick();
    expect(engine.current().trigger).toBe('FIRST_MOVE');
  });

  it('3 + 4. IDLE_STUCK after ~11 s and DEEPLY_STUCK after ~25 s without progress, once each', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    engine.observePath(wire(2));
    clock.advance(INTERCOM_TIMING.idleMs - 600);
    engine.tick();
    expect(engine.current().trigger).toBe('FIRST_MOVE');
    clock.advance(600);
    engine.tick();
    expect(engine.current().trigger).toBe('IDLE_STUCK');
    expect(pool('IDLE_STUCK')).toContain(engine.current().text);
    expect(render(engine)).toContain('data-trigger="IDLE_STUCK"');

    const idleId = engine.current().id;
    clock.advance(5_000);
    engine.tick();
    expect(engine.current().id).toBe(idleId);

    clock.advance(INTERCOM_TIMING.deepStuckMs - INTERCOM_TIMING.idleMs - 5_000);
    engine.tick();
    expect(engine.current().trigger).toBe('DEEPLY_STUCK');
    // Deeply stuck leads with real guidance.
    expect(engine.current().hint).toBe(true);
    expect(INTERCOM_HINTS.DEEPLY_STUCK).toContain(engine.current().text);
    expect(render(engine)).toContain('data-hint="true"');
    expect(render(engine)).toContain('data-trigger="DEEPLY_STUCK"');

    const deepId = engine.current().id;
    clock.advance(60_000);
    engine.tick();
    expect(engine.current().id).toBe(deepId);
  });

  it('3b. any wire change or interaction restarts the idle clock', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    engine.observePath(wire(2));
    clock.advance(9_000);
    engine.observePath(wire(3));
    clock.advance(9_000);
    engine.activity();
    clock.advance(9_000);
    engine.tick();
    expect(engine.current().trigger).toBe('FIRST_MOVE');
  });

  it('5. BACKTRACK: clear, a 3+ cell rewind, and 4 single undos in a row', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    engine.observePath(wire(2));
    for (let n = 3; n <= 10; n++) engine.observePath(wire(n));
    settle(clock, engine);

    engine.observePath(wire(1)); // CLEAR
    expect(engine.current().trigger).toBe('BACKTRACK');
    expect(pool('BACKTRACK')).toContain(engine.current().text);
    expect(render(engine)).toContain('data-trigger="BACKTRACK"');

    for (let n = 2; n <= 10; n++) engine.observePath(wire(n));
    settle(clock, engine);
    engine.observePath(wire(6)); // rewind by tapping an earlier tile
    expect(engine.current().trigger).toBe('BACKTRACK');

    for (let n = 7; n <= 12; n++) engine.observePath(wire(n));
    settle(clock, engine);
    const before = engine.current().id;
    engine.observePath(wire(11));
    engine.observePath(wire(10));
    engine.observePath(wire(9));
    expect(engine.current().id).toBe(before);
    engine.observePath(wire(8)); // 4th single undo
    expect(engine.current().trigger).toBe('BACKTRACK');
    expect(engine.current().id).not.toBe(before);
  });

  it('5b. a single undo is not a backtrack', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    for (let n = 2; n <= 6; n++) engine.observePath(wire(n));
    settle(clock, engine);
    const before = engine.current();
    engine.observePath(wire(5));
    engine.observePath(wire(6));
    engine.observePath(wire(5));
    expect(engine.current()).toBe(before);
  });

  it('5c. cooldown: two backtracks within 1.8 s show one, the second waits for the cooldown', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    for (let n = 2; n <= 12; n++) engine.observePath(wire(n));
    settle(clock, engine);
    engine.observePath(wire(8));
    const first = engine.current();
    expect(first.trigger).toBe('BACKTRACK');
    clock.advance(400);
    engine.observePath(wire(4));
    expect(engine.current()).toBe(first);
    clock.advance(INTERCOM_TIMING.cooldownMs - 400);
    engine.tick();
    expect(engine.current().trigger).toBe('BACKTRACK');
    expect(engine.current().id).toBe(first.id + 1);
    expect(engine.current().text).not.toBe(first.text);
  });

  it('6. INVALID_ROUTE overrides at once, even inside the cooldown, and holds off low-priority lines', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    engine.observePath(wire(2));
    expect(engine.current().trigger).toBe('FIRST_MOVE');
    clock.advance(10);
    engine.invalidRoute();
    expect(engine.current().trigger).toBe('INVALID_ROUTE');
    expect(pool('INVALID_ROUTE')).toContain(engine.current().text);
    const html = render(engine);
    expect(html).toContain('data-trigger="INVALID_ROUTE"');
    expect(html).toContain('intercom--alert');

    // A backtrack right after the rejection waits until the hold ends.
    for (let n = 3; n <= 8; n++) engine.observePath(wire(n));
    engine.observePath(wire(1));
    clock.advance(INTERCOM_TIMING.alertHoldMs - 500);
    engine.tick();
    expect(engine.current().trigger).toBe('INVALID_ROUTE');
    clock.advance(600);
    engine.tick();
    expect(engine.current().trigger).toBe('BACKTRACK');

    // A second rejection shows a different line.
    const previous = engine.current().text;
    engine.invalidRoute();
    const second = engine.current().text;
    engine.invalidRoute();
    expect(engine.current().text).not.toBe(second);
    expect(second).not.toBe(previous);
  });

  it('7. PROGRESS at half the board (18 cells), once until the wire drops back', () => {
    const { clock, engine } = setup();
    settle(clock, engine);
    for (let n = 2; n < PROGRESS_HALF_CELLS; n++) engine.observePath(wire(n));
    settle(clock, engine);
    expect(engine.current().trigger).not.toBe('PROGRESS');
    engine.observePath(wire(PROGRESS_HALF_CELLS));
    expect(engine.current().trigger).toBe('PROGRESS');
    expect(pool('PROGRESS')).toContain(engine.current().text);
    expect(render(engine)).toContain('data-trigger="PROGRESS"');

    const id = engine.current().id;
    settle(clock, engine);
    for (let n = PROGRESS_HALF_CELLS + 1; n <= 24; n++) engine.observePath(wire(n));
    expect(engine.current().id).toBe(id);
  });

  it('7b. PROGRESS when the wire touches 3 numbered nodes', () => {
    const nodes = [SNAKE[3] ?? 0, SNAKE[6] ?? 0, SNAKE[9] ?? 0, SNAKE[25] ?? 0, SNAKE[30] ?? 0];
    const { clock, engine } = setup({ nodes });
    settle(clock, engine);
    for (let n = 2; n <= 9; n++) engine.observePath(wire(n));
    settle(clock, engine);
    expect(engine.current().trigger).not.toBe('PROGRESS');
    engine.observePath(wire(10));
    expect(engine.current().trigger).toBe('PROGRESS');
  });

  it('8. SOLVED on a 200 solve: immediate, by speed, and final', () => {
    const cases: [number, 'FAST' | 'STANDARD' | 'SLOW'][] = [
      [12_000, 'FAST'],
      [45_000, 'STANDARD'],
      [95_000, 'SLOW'],
    ];
    for (const [elapsedMs, variant] of cases) {
      const { clock, engine } = setup();
      settle(clock, engine);
      engine.observePath(wire(2));
      engine.solved(elapsedMs, 'submit');
      expect(engine.current().trigger).toBe('SOLVED');
      expect(engine.current().variant).toBe(variant);
      expect(SOLVED_LINES[variant]).toContain(engine.current().text);
      const html = render(engine);
      expect(html).toContain('data-trigger="SOLVED"');
      expect(html).toContain(`data-variant="${variant}"`);
      expect(html).toContain('intercom--win');

      // Nothing replaces the victory line afterwards.
      const solvedMessage = engine.current();
      engine.observePath(wire(1));
      engine.invalidRoute();
      engine.solved(1_000, 'reload');
      clock.advance(120_000);
      engine.tick();
      expect(engine.current()).toBe(solvedMessage);
    }
  });

  it('8b. SOLVED on reload: a completed /api/state shows the RELOAD line immediately, no BOOT', () => {
    const { engine } = setup({ completed: true });
    expect(engine.current().trigger).toBe('SOLVED');
    expect(engine.current().variant).toBe('RELOAD');
    expect(SOLVED_LINES.RELOAD).toContain(engine.current().text);
    expect(render(engine)).toContain('data-variant="RELOAD"');

    // A board solved elsewhere (dev autosolve, another tab) and picked up on reload.
    const other = setup();
    other.engine.solved(null, 'reload');
    expect(other.engine.current().variant).toBe('RELOAD');
  });

  it('a new board after a solve starts over with BOOT', () => {
    const { engine } = setup();
    engine.solved(30_000, 'submit');
    engine.newBoard({ checkpointCells: LATE_NODES, initialPath: wire(1), completed: false });
    expect(engine.current().trigger).toBe('BOOT');
  });

  it('notifies subscribers only when the line changes', () => {
    const { clock, engine } = setup();
    let calls = 0;
    const unsubscribe = engine.subscribe(() => {
      calls += 1;
    });
    settle(clock, engine);
    engine.observePath(wire(2));
    engine.observePath(wire(3));
    engine.tick();
    expect(calls).toBe(1);
    unsubscribe();
    engine.invalidRoute();
    expect(calls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Gameplay hints
// ---------------------------------------------------------------------------

describe('intercom hints', () => {
  it('has 4+ general hints for each stuck/error/backtrack trigger, covering the real rules', () => {
    expect(HINT_TRIGGERS).toEqual(['IDLE_STUCK', 'DEEPLY_STUCK', 'INVALID_ROUTE', 'BACKTRACK']);
    for (const trigger of HINT_TRIGGERS) expect(INTERCOM_HINTS[trigger].length).toBeGreaterThanOrEqual(4);
    const text = Object.values(INTERCOM_HINTS).flat().join(' ');
    // Strict node order, the decoy twin, covering every cell, ending on OUT, working backward, corners.
    for (const idea of ['IN → 1 → 2 → 3 → 4 → OUT', 'TWIN', 'FAKE NODE', '36 CELLS', '36TH CELL', 'BACKWARD FROM OUT', 'CORNER']) {
      expect(text).toContain(idea);
    }
  });

  it('never points at a specific tile (hints are general, not today''s path)', () => {
    for (const line of Object.values(INTERCOM_HINTS).flat()) {
      expect(line).not.toMatch(/\bROW\b|\bCOLUMN\b|\bCOL\b|SECTOR|R\dC\d|\(\d,\s*\d\)/);
    }
  });

  it('escalates from jokes to hints as the same trouble repeats', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => usesHint('INVALID_ROUTE', n))).toEqual([false, true, true, false, true, true, false]);
    expect([1, 2, 3, 4].map((n) => usesHint('DEEPLY_STUCK', n))).toEqual([true, true, false, true]);
  });

  it('repeated INVALID_ROUTE: joke, then hints, then a joke again, each line different', () => {
    const { engine } = setup();
    const seen: { hint: boolean; text: string }[] = [];
    for (let i = 0; i < 4; i++) {
      engine.invalidRoute();
      const m = engine.current();
      expect(m.trigger).toBe('INVALID_ROUTE');
      seen.push({ hint: m.hint, text: m.text });
    }
    expect(seen.map((x) => x.hint)).toEqual([false, true, true, false]);
    expect(pool('INVALID_ROUTE')).toContain(seen[0]?.text);
    expect(INTERCOM_HINTS.INVALID_ROUTE).toContain(seen[1]?.text);
    expect(INTERCOM_HINTS.INVALID_ROUTE).toContain(seen[2]?.text);
    for (let i = 1; i < seen.length; i++) expect(seen[i]?.text).not.toBe(seen[i - 1]?.text);
    const html = renderToStaticMarkup(createElement(IntercomBar, { message: 'X', trigger: 'INVALID_ROUTE', hint: true }));
    expect(html).toContain('intercom--hint');
  });

  it('repeated idling and backtracking also turn into hints, and a new board starts over', () => {
    const { clock, engine } = setup();
    const idleHints: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      settle(clock, engine);
      engine.observePath(wire(i % 2 === 0 ? 2 : 3));
      clock.advance(INTERCOM_TIMING.idleMs);
      engine.tick();
      expect(engine.current().trigger).toBe('IDLE_STUCK');
      idleHints.push(engine.current().hint);
    }
    expect(idleHints).toEqual([false, true, true]);

    const backtrackHints: boolean[] = [];
    for (let i = 0; i < 2; i++) {
      for (let n = 2; n <= 8; n++) engine.observePath(wire(n));
      settle(clock, engine);
      engine.observePath(wire(1));
      expect(engine.current().trigger).toBe('BACKTRACK');
      backtrackHints.push(engine.current().hint);
      settle(clock, engine);
    }
    expect(backtrackHints).toEqual([false, true]);

    engine.newBoard({ checkpointCells: LATE_NODES, initialPath: wire(1), completed: false });
    engine.invalidRoute();
    expect(engine.current().hint).toBe(false);
  });

  it('other triggers never carry the hint flag', () => {
    const { clock, engine } = setup();
    expect(engine.current().hint).toBe(false);
    settle(clock, engine);
    engine.observePath(wire(2));
    expect(engine.current()).toMatchObject({ trigger: 'FIRST_MOVE', hint: false });
    engine.solved(30_000, 'submit');
    expect(engine.current()).toMatchObject({ trigger: 'SOLVED', hint: false });
  });
});

// ---------------------------------------------------------------------------
// Non-repeating rotation
// ---------------------------------------------------------------------------

describe('intercom rotation', () => {
  it('triggering the same category twice returns two different messages', () => {
    for (const trigger of ['INVALID_ROUTE', 'BACKTRACK', 'BOOT'] as const) {
      for (let seed = 1; seed <= 25; seed++) {
        const picker = createLinePicker(seeded(seed));
        const a = picker.pick(trigger, pool(trigger));
        const b = picker.pick(trigger, pool(trigger));
        expect(b).not.toBe(a);
      }
    }
  });

  it('never repeats a line twice in a row, and uses every line before repeating', () => {
    for (const seed of [3, 11, 42, 99]) {
      const picker = createLinePicker(seeded(seed));
      const lines = pool('PROGRESS');
      let previous = '';
      const firstCycle = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const line = picker.pick('PROGRESS', lines);
        expect(line).not.toBe(previous);
        if (i < lines.length) firstCycle.add(line);
        previous = line;
      }
      expect(firstCycle.size).toBe(lines.length);
    }
  });

  it('works with Math.random too', () => {
    const picker = createLinePicker();
    let previous = '';
    for (let i = 0; i < 100; i++) {
      const line = picker.pick('FAST', SOLVED_LINES.FAST);
      expect(line).not.toBe(previous);
      previous = line;
    }
  });

  it('picks the victory pool from the official time', () => {
    expect(solveVariant(19_999)).toBe('FAST');
    expect(solveVariant(20_000)).toBe('STANDARD');
    expect(solveVariant(60_000)).toBe('STANDARD');
    expect(solveVariant(60_001)).toBe('SLOW');
    expect(solveVariant(null)).toBe('RELOAD');
    expect(solveVariant(Number.NaN)).toBe('RELOAD');
  });
});

// ---------------------------------------------------------------------------
// Banner markup
// ---------------------------------------------------------------------------

describe('IntercomBar banner', () => {
  it('renders the slim chamfered banner: INTERCOM badge, INTERCOM // LIVE, one passive status region', () => {
    const html = renderToStaticMarkup(createElement(IntercomBar, { message: 'TEST LINE', trigger: 'BOOT' }));
    expect(html).toContain('class="intercom intercom--live"');
    expect(html).toContain('class="intercom-frame"');
    expect(html).toContain('class="intercom-screen"');
    expect(html).toContain('>INTERCOM</span>');
    expect(html).toContain('INTERCOM // ');
    expect(html).toContain('>LIVE</span>');
    expect(html).toContain('class="intercom-text mono">TEST LINE</p>');
    expect((html.match(/role="status"/g) ?? []).length).toBe(1);
    expect(html).not.toMatch(/role="(dialog|alertdialog|alert)"|aria-modal|<button/);
    // No stamp unless asked for (the splash card passes one).
    expect(html).not.toContain('class="stamp');
    expect(renderToStaticMarkup(createElement(IntercomBar, { message: 'x', stamp: 'MAIN_GRID' }))).toContain('class="stamp stamp--cyan"');
  });
});
