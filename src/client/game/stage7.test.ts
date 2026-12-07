import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeCityRestoration, selectSolveCallout } from '../../shared/community';
import type { SolveCallout } from '../../shared/community';
import type { SaboteurState, StateResponse } from '../../shared/gameApi';
import type { PublicPuzzle, SaboteurOption } from '../../shared/puzzle';
import { REQUEST_TIMEOUT_MS, fetchState, selectSaboteurCandidate, startRun, submitRoute } from '../api/client';
import { CitySkyline, StagePill } from '../components/CitySkyline';
import { ErrorBoundary, ErrorFallback } from '../components/ErrorBoundary';
import { GridBoard } from '../components/GridBoard';
import { DECOY_RULE, HowToPlayModal } from '../components/HowToPlayModal';
import { IncidentMemo } from '../components/IncidentMemo';
import { IntercomBar } from '../components/IntercomBar';
import type { IntercomStamp } from '../components/IntercomBar';
import { LeaderboardPanel } from '../components/LeaderboardPanel';
import { SaboteurPanel } from '../components/SaboteurPanel';
import { YesterdayReportPanel } from '../components/YesterdayReportPanel';
import { formatShiftReport } from './shiftReport';
import type { ShiftReportInput } from './shiftReport';
import {
  MASTER_GAIN,
  MUTE_STORAGE_KEY,
  createSoundEngine,
  createWebAudioSynth,
  readStorageFlag,
  safeLocalStorage,
  stepFrequency,
  writeStorageFlag,
} from './soundEngine';
import type { StorageLike, Synth, ToneSpec } from './soundEngine';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const noop = (): void => undefined;

// ---------------------------------------------------------------------------
// formatShiftReport
// ---------------------------------------------------------------------------

describe('formatShiftReport', () => {
  const base: ShiftReportInput = {
    utcDate: '2026-12-06',
    elapsedMs: 42_500,
    rank: 3,
    totalSolvers: 12,
    averageElapsedMs: 56_700,
    cityStage: 2,
    cityLabel: 'EMERGENCY POWER',
  };

  /** Words and shapes that would only appear if puzzle internals leaked in. */
  const SPOILER_WORDS =
    /GRID-\d|\bcell\s*#?\d|\brow\s*\d|\bcolumn|checkpoint|genuine|solution|\broute(?! complete)|\bpath|breaker|seam|candidate|puzzle|fakeCell|spoofed|\[\d|\d+\s*,\s*\d+/i;
  /** The uppercase IN / OUT terminal labels (case-sensitive: "Verified in" is fine). */
  const TERMINAL_TOKENS = /\b(IN|OUT)\b/;
  const FAST_HOOK = "MISSION PASSED ⚡ Beat today's avg — did the decoy node bait you?";
  const SLOW_HOOK = 'Scenic route complete ⚡ Did the fake node trap you too?';
  const MARATHON_HOOK = "It's been 84 years ⚡ Finally wired all 36 cells — tell me I wasn't alone.";

  it('produces the exact five-line report for a run that beat the average', () => {
    expect(formatShiftReport(base)).toBe(
      [
        'BLACKOUT: THE GRID IS LYING · Shift 2026-12-06 (UTC)',
        'Verified in 00:42.5 · Rank #3 of 12',
        "Today's avg: 00:56.7 · 14.2s faster than avg",
        'City: Stage 2 · EMERGENCY POWER',
        FAST_HOOK,
      ].join('\n')
    );
  });

  it('reports a slow run (under 5 minutes) as behind the average with the scenic-route hook', () => {
    const text = formatShiftReport({ ...base, elapsedMs: 120_000, averageElapsedMs: 71_400 });
    expect(text).toContain('Verified in 02:00.0');
    expect(text).toContain("Today's avg: 01:11.4 · 48.6s behind avg");
    expect(text.split('\n')[4]).toBe(SLOW_HOOK);
    expect(text).not.toContain('Beat');
  });

  it('reports a marathon (5 minutes or more) with the 84-years hook, even when above average', () => {
    for (const averageElapsedMs of [200_000, 900_000]) {
      const text = formatShiftReport({ ...base, elapsedMs: 420_000, averageElapsedMs });
      expect(text).toContain('Verified in 07:00.0');
      expect(text.split('\n')[4]).toBe(MARATHON_HOOK);
    }
    expect(formatShiftReport({ ...base, elapsedMs: 300_000 }).split('\n')[4]).toBe(MARATHON_HOOK);
    expect(formatShiftReport({ ...base, elapsedMs: 299_999, averageElapsedMs: 100_000 }).split('\n')[4]).toBe(SLOW_HOOK);
  });

  it('calls the only solver an opening benchmark and never claims to beat an average', () => {
    const text = formatShiftReport({ ...base, rank: 1, totalSolvers: 1, elapsedMs: 120_000, averageElapsedMs: 120_000 });
    expect(text).toContain('Opening benchmark');
    expect(text).not.toContain('faster than avg');
    expect(text).not.toContain('behind avg');
    expect(text).not.toContain("Beat today's avg");
  });

  it('never claims to beat the average or to be slow when that is not true', () => {
    // 50 s but behind a 40 s average: neither "beat" nor "scenic route".
    const fastButBehind = formatShiftReport({ ...base, elapsedMs: 50_000, averageElapsedMs: 40_000, totalSolvers: 5 });
    expect(fastButBehind).toContain('10.0s behind avg');
    expect(fastButBehind).not.toContain("Beat today's avg");
    expect(fastButBehind).not.toContain('Scenic route');
    // Exactly on average counts as not behind.
    expect(formatShiftReport({ ...base, elapsedMs: 70_000, averageElapsedMs: 70_000 })).toContain('Right on avg');
    // Missing average never invents a comparison.
    const unknown = formatShiftReport({ ...base, averageElapsedMs: null });
    expect(unknown).toContain("Today's avg: --:--.- · Average pending");
    expect(unknown).not.toMatch(/faster than avg|behind avg/);
  });

  it('has no verdict or vote line', () => {
    expect(formatShiftReport(base)).not.toMatch(/verdict|vote/i);
  });

  it('covers every city stage', () => {
    for (const solvers of [0, 1, 5, 15]) {
      const city = computeCityRestoration(solvers);
      const text = formatShiftReport({ ...base, cityStage: city.stage, cityLabel: city.label });
      expect(text).toContain(`City: Stage ${city.stage} · ${city.label}`);
    }
  });

  it('covers first place, middle ranks, and large boards', () => {
    expect(formatShiftReport({ ...base, rank: 1, totalSolvers: 1 })).toContain('Rank #1 of 1');
    expect(formatShiftReport({ ...base, rank: 25, totalSolvers: 400 })).toContain('Rank #25 of 400');
    expect(formatShiftReport({ ...base, elapsedMs: 3_725_400 })).toContain('Verified in 62:05.4');
  });

  it('stays 100% spoiler-free for fast, slow, marathon, first-solver and unknown-average runs', () => {
    const runs: Partial<ShiftReportInput>[] = [
      { elapsedMs: 30_000 },
      { elapsedMs: 42_500 },
      { elapsedMs: 120_000, averageElapsedMs: 71_400 },
      { elapsedMs: 420_000 },
      { elapsedMs: 3_725_400 },
      { rank: 1, totalSolvers: 1 },
      { averageElapsedMs: null },
    ];
    for (const run of runs) {
      for (const stage of [1, 2, 3, 4]) {
        for (const rank of [1, 2, 30]) {
          const text = formatShiftReport({ ...base, totalSolvers: 40, ...run, cityStage: stage, rank });
          const label = JSON.stringify({ run, stage, rank });
          expect(text, label).not.toMatch(SPOILER_WORDS);
          expect(text, label).not.toMatch(TERMINAL_TOKENS);
          expect(text.split('\n'), label).toHaveLength(5);
        }
      }
    }
  });

  it('is deterministic and pure', () => {
    expect(formatShiftReport(base)).toBe(formatShiftReport({ ...base }));
  });

  it('survives hostile numbers without NaN or negative values', () => {
    const text = formatShiftReport({
      ...base,
      elapsedMs: Number.NaN,
      rank: -4,
      totalSolvers: Number.NaN,
      cityStage: 99,
      averageElapsedMs: Number.NaN,
    });
    expect(text).not.toMatch(/NaN|undefined|Infinity|#-\d/);
    expect(text).toContain('Rank #1 of 1');
    expect(text).toContain('Stage 4');
    expect(text).toContain('Verified in 00:00.0');
    const lower = formatShiftReport({ ...base, cityStage: -3 });
    expect(lower).toContain('Stage 1');
    const noElapsed = formatShiftReport({ ...base, elapsedMs: Number.NaN });
    expect(noElapsed).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('never lets total fall below the rank', () => {
    expect(formatShiftReport({ ...base, rank: 9, totalSolvers: 2 })).toContain('Rank #9 of 9');
  });
});

// ---------------------------------------------------------------------------
// soundEngine
// ---------------------------------------------------------------------------

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function recordingSynth() {
  const batches: ToneSpec[][] = [];
  const state = { resumes: 0 };
  const synth: Synth = {
    play: (tones) => {
      batches.push([...tones]);
    },
    resume: () => {
      state.resumes++;
    },
  };
  return { synth, batches, state };
}

describe('soundEngine: events and tuning', () => {
  function engineWithSynth() {
    const recorder = recordingSynth();
    const engine = createSoundEngine({ storage: memoryStorage(), createSynth: () => recorder.synth });
    return { engine, ...recorder };
  }

  it('keeps the master gain subtle', () => {
    expect(MASTER_GAIN).toBeGreaterThanOrEqual(0.07);
    expect(MASTER_GAIN).toBeLessThanOrEqual(0.12);
  });

  it('plays a step tone that rises from 260 Hz to 620 Hz across cells 1..36', () => {
    expect(stepFrequency(1)).toBe(260);
    expect(stepFrequency(36)).toBe(620);
    let previous = 0;
    for (let length = 1; length <= 36; length++) {
      const hz = stepFrequency(length);
      expect(hz).toBeGreaterThan(previous);
      previous = hz;
    }
    expect(stepFrequency(0)).toBe(260);
    expect(stepFrequency(999)).toBe(620);
    expect(stepFrequency(Number.NaN)).toBe(260);

    const { engine, batches } = engineWithSynth();
    engine.playStep(1);
    engine.playStep(36);
    expect(batches[0]?.[0]?.from).toBe(260);
    expect(batches[1]?.[0]?.from).toBe(620);
  });

  it('undo ticks downward', () => {
    const { engine, batches } = engineWithSynth();
    engine.playUndo();
    const tone = batches[0]?.[0];
    expect(tone).toBeDefined();
    if (tone !== undefined) expect(tone.to).toBeLessThan(tone.from);
  });

  it('breaker hit is a dull ~110 Hz thud of about 85 ms', () => {
    const { engine, batches } = engineWithSynth();
    engine.playBreakerHit();
    const tone = batches[0]?.[0];
    expect(tone?.from).toBe(110);
    expect(tone?.duration).toBeCloseTo(0.085, 3);
    expect(tone?.wave).toBe('sine');
  });

  it('circuit-connected is a two-tone harmonic lock', () => {
    const { engine, batches } = engineWithSynth();
    engine.playCircuitConnected();
    const tones = batches[0] ?? [];
    expect(tones).toHaveLength(2);
    const [low, high] = tones;
    expect(low?.start).toBe(high?.start);
    if (low !== undefined && high !== undefined) expect(high.from / low.from).toBeCloseTo(1.5, 5);
  });

  it('solved is a three-note ascending arpeggio', () => {
    const { engine, batches } = engineWithSynth();
    engine.playSolved();
    const tones = batches[0] ?? [];
    expect(tones).toHaveLength(3);
    expect(tones.map((t) => t.from)).toEqual([...tones.map((t) => t.from)].sort((a, b) => a - b));
    expect(tones.map((t) => t.start)).toEqual([...tones.map((t) => t.start)].sort((a, b) => a - b));
    expect(new Set(tones.map((t) => t.from)).size).toBe(3);
  });

  it('fault is a double low buzz', () => {
    const { engine, batches } = engineWithSynth();
    engine.playFault();
    const tones = batches[0] ?? [];
    expect(tones).toHaveLength(2);
    for (const tone of tones) expect(tone.from).toBeLessThan(200);
    expect(tones[1]?.start).toBeGreaterThan(tones[0]?.start ?? 0);
  });

  it('click is a short soft tap', () => {
    const { engine, batches } = engineWithSynth();
    engine.playClick();
    const tone = batches[0]?.[0];
    expect(tone?.duration).toBeLessThan(0.08);
    expect(tone?.peak).toBeLessThanOrEqual(0.5);
  });

  it('every tone is audible, bounded, and short', () => {
    const { engine, batches } = engineWithSynth();
    engine.playStep(10);
    engine.playUndo();
    engine.playBreakerHit();
    engine.playCircuitConnected();
    engine.playSolved();
    engine.playFault();
    engine.playClick();
    expect(batches).toHaveLength(7);
    for (const tone of batches.flat()) {
      expect(tone.from).toBeGreaterThan(20);
      expect(tone.to).toBeGreaterThan(20);
      expect(tone.duration).toBeGreaterThan(0);
      expect(tone.duration).toBeLessThan(1);
      expect(tone.peak).toBeGreaterThan(0);
      expect(tone.peak).toBeLessThanOrEqual(1);
      expect(tone.start).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('soundEngine: mute and lazy unlock', () => {
  it('persists mute in localStorage under blackout_muted', () => {
    const storage = memoryStorage();
    const engine = createSoundEngine({ storage, createSynth: () => null });
    expect(engine.isMuted()).toBe(false);
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    expect(MUTE_STORAGE_KEY).toBe('blackout_muted');
    expect(storage.data.get('blackout_muted')).toBe('1');

    const reloaded = createSoundEngine({ storage, createSynth: () => null });
    expect(reloaded.isMuted()).toBe(true);

    reloaded.setMuted(false);
    expect(storage.data.get('blackout_muted')).toBe('0');
    expect(createSoundEngine({ storage, createSynth: () => null }).isMuted()).toBe(false);
  });

  it('plays nothing while muted and resumes when unmuted', () => {
    const recorder = recordingSynth();
    const engine = createSoundEngine({ storage: memoryStorage({ blackout_muted: '1' }), createSynth: () => recorder.synth });
    engine.playSolved();
    engine.playStep(5);
    expect(recorder.batches).toHaveLength(0);
    engine.setMuted(false);
    engine.playClick();
    expect(recorder.batches).toHaveLength(1);
  });

  it('creates the audio context lazily, once, and never while muted', () => {
    const created = { count: 0 };
    const recorder = recordingSynth();
    const engine = createSoundEngine({
      storage: memoryStorage(),
      createSynth: () => {
        created.count++;
        return recorder.synth;
      },
    });
    expect(created.count).toBe(0);
    engine.unlock();
    engine.unlock();
    engine.playClick();
    expect(created.count).toBe(1);
    expect(recorder.state.resumes).toBeGreaterThanOrEqual(1);

    const mutedCreated = { count: 0 };
    const muted = createSoundEngine({
      storage: memoryStorage({ blackout_muted: '1' }),
      createSynth: () => {
        mutedCreated.count++;
        return recorder.synth;
      },
    });
    muted.unlock();
    muted.playClick();
    expect(mutedCreated.count).toBe(0);
  });
});

describe('soundEngine: never throws in sandboxed or headless environments', () => {
  function playEverything(engine: ReturnType<typeof createSoundEngine>): void {
    engine.unlock();
    engine.playStep(3);
    engine.playUndo();
    engine.playBreakerHit();
    engine.playCircuitConnected();
    engine.playSolved();
    engine.playFault();
    engine.playClick();
    engine.setMuted(true);
    engine.setMuted(false);
  }

  it('is a silent no-op without an AudioContext or localStorage', () => {
    const engine = createSoundEngine({ storage: null, createSynth: () => null });
    expect(() => playEverything(engine)).not.toThrow();
    // Mute still works in memory when nothing can be saved.
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
  });

  it('works in Node with no Web Audio at all', () => {
    expect(createWebAudioSynth()).toBeNull();
    expect(() => playEverything(createSoundEngine())).not.toThrow();
  });

  it('survives storage that throws on read and write', () => {
    const hostile: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readStorageFlag('x', hostile)).toBe(false);
    expect(writeStorageFlag('x', true, hostile)).toBe(false);
    const engine = createSoundEngine({ storage: hostile, createSynth: () => null });
    expect(engine.isMuted()).toBe(false);
    expect(() => engine.setMuted(true)).not.toThrow();
    expect(engine.isMuted()).toBe(true);
  });

  it('survives a localStorage getter that throws (sandboxed iframe)', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError: access denied');
      },
    });
    try {
      expect(safeLocalStorage()).toBeNull();
      expect(readStorageFlag('blackout_quickkey_dismissed')).toBe(false);
      expect(writeStorageFlag('blackout_quickkey_dismissed', true)).toBe(false);
      expect(() => createSoundEngine()).not.toThrow();
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  it('survives a synth that throws on creation or on play', () => {
    const creating = createSoundEngine({
      storage: memoryStorage(),
      createSynth: () => {
        throw new Error('NotSupportedError');
      },
    });
    expect(() => playEverything(creating)).not.toThrow();

    const playing = createSoundEngine({
      storage: memoryStorage(),
      createSynth: () => ({
        play: () => {
          throw new Error('InvalidStateError');
        },
        resume: () => {
          throw new Error('InvalidStateError');
        },
      }),
    });
    expect(() => playEverything(playing)).not.toThrow();
  });

  it('reads and writes flags with a normal storage', () => {
    const storage = memoryStorage();
    expect(readStorageFlag('flag', storage)).toBe(false);
    expect(writeStorageFlag('flag', true, storage)).toBe(true);
    expect(readStorageFlag('flag', storage)).toBe(true);
    expect(writeStorageFlag('flag', false, storage)).toBe(true);
    expect(readStorageFlag('flag', storage)).toBe(false);
  });
});

describe('soundEngine: Web Audio adapter', () => {
  type Call = string;
  class FakeParam {
    value = 0;
    readonly calls: Call[] = [];
    setValueAtTime(value: number, time: number): void {
      this.calls.push(`set:${value}@${time}`);
    }
    exponentialRampToValueAtTime(value: number, time: number): void {
      this.calls.push(`ramp:${value}@${time}`);
    }
  }
  class FakeNode {
    type = 'sine';
    readonly gain = new FakeParam();
    readonly frequency = new FakeParam();
    readonly started: number[] = [];
    readonly stopped: number[] = [];
    connections = 0;
    connect(): void {
      this.connections++;
    }
    start(time: number): void {
      this.started.push(time);
    }
    stop(time: number): void {
      this.stopped.push(time);
    }
  }
  class FakeContext {
    static last: FakeContext | null = null;
    currentTime = 10;
    state = 'suspended';
    readonly destination = {};
    readonly nodes: FakeNode[] = [];
    resumed = 0;
    constructor() {
      FakeContext.last = this;
    }
    createGain(): FakeNode {
      const node = new FakeNode();
      this.nodes.push(node);
      return node;
    }
    createOscillator(): FakeNode {
      const node = new FakeNode();
      this.nodes.push(node);
      return node;
    }
    resume(): Promise<void> {
      this.resumed++;
      return Promise.resolve();
    }
  }

  it('schedules oscillators with smooth exponential attack and release and the quiet master gain', () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const synth = createWebAudioSynth();
    expect(synth).not.toBeNull();
    const context = FakeContext.last;
    expect(context).not.toBeNull();
    if (synth === null || context === null) return;

    const master = context.nodes[0];
    expect(master?.gain.value).toBe(MASTER_GAIN);

    synth.play([{ from: 440, to: 880, start: 0.1, duration: 0.2, peak: 0.5, wave: 'triangle' }]);
    const oscillator = context.nodes.find((node) => node.started.length > 0);
    expect(oscillator?.type).toBe('triangle');
    expect(oscillator?.started).toEqual([10.1]);
    const stopAt = oscillator?.stopped[0] ?? 0;
    expect(stopAt).toBeGreaterThan(10.3);
    // 10.1 + 0.2 is 10.299999999999999 in floating point, hence the tolerance.
    expect(oscillator?.frequency.calls).toEqual(['set:440@10.1', expect.stringMatching(/^ramp:880@10\.(3|2999)/)]);

    const envelope = context.nodes.find((node) => node.gain.calls.length > 0 && node !== master);
    expect(envelope?.gain.calls[0]).toBe('set:0.0001@10.1');
    expect(envelope?.gain.calls[1]).toMatch(/^ramp:0\.5@/);
    expect(envelope?.gain.calls[2]).toMatch(/^ramp:0\.0001@10\.(3|2999)/);
  });

  it('resumes a suspended context and not a running one', () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const synth = createWebAudioSynth();
    const context = FakeContext.last;
    if (synth === null || context === null) throw new Error('fake context expected');
    synth.resume();
    expect(context.resumed).toBe(1);
    context.state = 'running';
    synth.resume();
    expect(context.resumed).toBe(1);
  });

  it('returns null when the constructor throws', () => {
    class Broken {
      constructor() {
        throw new Error('NotAllowedError');
      }
    }
    vi.stubGlobal('AudioContext', Broken);
    expect(createWebAudioSynth()).toBeNull();
  });

  it('plays through the real adapter via the engine without errors', () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const engine = createSoundEngine({ storage: memoryStorage() });
    engine.unlock();
    engine.playSolved();
    const oscillators = FakeContext.last?.nodes.filter((node) => node.started.length > 0) ?? [];
    expect(oscillators).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// client.ts: abort, timeout, malformed responses
// ---------------------------------------------------------------------------

const samplePuzzle: PublicPuzzle = {
  puzzleId: 'GRID-99',
  utcDate: '2026-12-06',
  gridSize: 6,
  start: 27,
  end: 24,
  blockedEdges: [
    [11, 17],
    [13, 14],
    [24, 25],
  ],
  checkpoints: [
    { number: 1, cell: 0 },
    { number: 1, cell: 17 },
    { number: 2, cell: 9 },
    { number: 3, cell: 8 },
    { number: 4, cell: 18 },
  ],
};

const noSaboteur: SaboteurState = {
  previousUtcDate: '2026-12-05',
  targetUtcDate: '2026-12-07',
  championUsername: null,
  isCurrentUserChampion: false,
  status: 'NO_CHAMPION',
  cutoffAtMs: Date.UTC(2026, 11, 6, 23, 55),
  canSelect: false,
  selectedCandidateId: null,
  options: [],
};

const sampleState: StateResponse = {
  utcDate: '2026-12-06',
  serverNowMs: Date.UTC(2026, 11, 6, 12),
  authenticated: true,
  username: 'alice',
  puzzle: samplePuzzle,
  player: { startedAtMs: null, completed: false, elapsedMs: null, completedAtMs: null, rank: null },
  leaderboard: [],
  totalSolvers: 0,
  averageElapsedMs: null,
  city: computeCityRestoration(0),
  solveCallout: null,
  intercom: 'This is fine.',
  yesterdayReport: {
    hasData: false,
    utcDate: '2026-12-05',
    emptyLabel: 'NO INCIDENT DATA',
    totalSolvers: 0,
    averageElapsedMs: null,
    finalCityStage: null,
    champion: null,
    decoyReveal: null,
    intercom: null,
  },
  saboteur: noSaboteur,
  sabotageAttribution: { mode: 'FALLBACK', saboteurUsername: null },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** A fetch that never answers on its own but rejects when its signal aborts, like the real one. */
function hangingFetch(): FetchFn {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = (): void => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (signal === undefined || signal === null) return;
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
}

describe('client.ts: success and failure mapping', () => {
  it('returns the state on a valid 200', async () => {
    vi.stubGlobal('fetch', async () => json(sampleState));
    const result = await fetchState();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.utcDate).toBe('2026-12-06');
  });

  it('turns a malformed JSON body on 200 into an api_error, not an exception', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>not json</html>', { status: 200 }));
    const result = await fetchState();
    expect(result).toEqual({
      ok: false,
      error: { kind: 'api_error', status: 200, code: 'UNKNOWN', message: 'Unexpected server response.' },
    });
  });

  it('rejects well-formed JSON of the wrong shape', async () => {
    for (const body of [{}, [], null, 'text', 42, { utcDate: '2026-12-06' }, { ...sampleState, puzzle: null }, { ...sampleState, city: 7 }]) {
      vi.stubGlobal('fetch', async () => json(body));
      const result = await fetchState();
      expect(result.ok, JSON.stringify(body)).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe('api_error');
    }
  });

  it('handles an HTML 500 or empty body without throwing', async () => {
    vi.stubGlobal('fetch', async () => new Response('Internal Server Error', { status: 500 }));
    expect(await fetchState()).toEqual({
      ok: false,
      error: { kind: 'api_error', status: 500, code: 'UNKNOWN', message: 'Request failed.' },
    });
    vi.stubGlobal('fetch', async () => new Response(null, { status: 502 }));
    const result = await fetchState();
    expect(result.ok).toBe(false);
  });

  it('maps 401, 409, and 400 INVALID_ROUTE to their own kinds', async () => {
    vi.stubGlobal('fetch', async () => json({ status: 'error', code: 'AUTH_REQUIRED', message: 'Sign in.' }, 401));
    expect(await startRun()).toEqual({ ok: false, error: { kind: 'auth_required', message: 'Sign in.' } });

    vi.stubGlobal('fetch', async () =>
      json({ status: 'error', code: 'DAY_ROLLOVER', currentUtcDate: '2026-12-07', message: 'Reload.' }, 409)
    );
    expect(await submitRoute([0], '2026-12-06')).toEqual({
      ok: false,
      error: { kind: 'day_rollover', currentUtcDate: '2026-12-07', message: 'Reload.' },
    });

    vi.stubGlobal('fetch', async () =>
      json({ status: 'error', code: 'INVALID_ROUTE', reason: 'CHECKPOINT_ORDER', message: 'Out of order.' }, 400)
    );
    expect(await submitRoute([0], '2026-12-06')).toEqual({
      ok: false,
      error: { kind: 'invalid_route', reason: 'CHECKPOINT_ORDER', message: 'Out of order.' },
    });
  });

  it('does not trust an unknown route-fault reason', async () => {
    vi.stubGlobal('fetch', async () => json({ status: 'error', code: 'INVALID_ROUTE', reason: 'MADE_UP', message: 'x' }, 400));
    const result = await submitRoute([0], '2026-12-06');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe('api_error');
  });

  it('keeps 403 NOT_CHAMPION and 500 codes as api_error with the right code', async () => {
    vi.stubGlobal('fetch', async () => json({ status: 'error', code: 'NOT_CHAMPION', message: 'Not you.' }, 403));
    expect(await selectSaboteurCandidate('GRID-01-N1-C2', '2026-12-06')).toEqual({
      ok: false,
      error: { kind: 'api_error', status: 403, code: 'NOT_CHAMPION', message: 'Not you.' },
    });
    vi.stubGlobal('fetch', async () => json({ status: 'error', code: 'INTERNAL_ERROR', message: 'Oops.' }, 500));
    const result = await selectSaboteurCandidate('GRID-01-N1-C2', '2026-12-06');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'api_error', status: 500, code: 'INTERNAL_ERROR' });
  });

  it('exposes no vote client call and rejects states or submits missing the new fields', async () => {
    const mod: Record<string, unknown> = await import('../api/client');
    expect(Object.keys(mod).some((key) => /vote/i.test(key))).toBe(false);
    const { averageElapsedMs: _drop, ...withoutAverage } = sampleState;
    vi.stubGlobal('fetch', async () => json(withoutAverage));
    expect((await fetchState()).ok).toBe(false);
  });

  it('sends POST bodies as JSON and ignores nothing the server needs', async () => {
    const calls: { input: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      calls.push({ input, init });
      return json({ status: 'error', code: 'NOT_STARTED', message: 'no' }, 400);
    });
    await submitRoute([1, 2, 3], '2026-12-06');
    expect(calls[0]?.input).toBe('/api/submit');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ path: [1, 2, 3], utcDate: '2026-12-06' }));
  });
});

describe('client.ts: network failure, abort, and timeout', () => {
  it('turns a dropped connection into a network failure value', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await fetchState();
    expect(result).toEqual({ ok: false, error: { kind: 'network', message: 'Could not reach the grid. Check your connection.' } });
  });

  it('does not even call fetch when the signal is already aborted', async () => {
    const fetchSpy = vi.fn(async () => json(sampleState));
    vi.stubGlobal('fetch', fetchSpy);
    const controller = new AbortController();
    controller.abort();
    const result = await fetchState(controller.signal);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, error: { kind: 'network', message: 'Request cancelled.' } });
  });

  it('cancels an in-flight request cleanly and resolves instead of rejecting', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const pending = fetchState(controller.signal);
    controller.abort();
    const result = await pending;
    expect(result).toEqual({ ok: false, error: { kind: 'network', message: 'Request cancelled.' } });
    expect(controller.signal.aborted).toBe(true);
  });

  it('lets a caller drop a stale reply: the aborted request is flagged and cannot win', async () => {
    const replies: Promise<Response>[] = [];
    vi.stubGlobal('fetch', (_input: string, init?: RequestInit) => {
      const reply = new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        // Slow reply for the first call, instant for the second.
        if (replies.length === 0) setTimeout(() => resolve(json({ ...sampleState, totalSolvers: 1 })), 50);
        else resolve(json({ ...sampleState, totalSolvers: 2 }));
      });
      replies.push(reply);
      return reply;
    });

    const first = new AbortController();
    const second = new AbortController();
    const firstResult = fetchState(first.signal);
    first.abort(); // the player switched tabs: this request is now stale
    const secondResult = await fetchState(second.signal);
    const stale = await firstResult;

    expect(first.signal.aborted).toBe(true);
    expect(stale.ok).toBe(false);
    expect(secondResult.ok && secondResult.data.totalSolvers).toBe(2);
  });

  it('times out a request that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const pending = fetchState();
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 5);
    const result = await pending;
    expect(result).toEqual({ ok: false, error: { kind: 'network', message: 'The grid took too long to answer. Try again.' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears its timeout after a normal reply', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => json(sampleState));
    const result = await fetchState();
    expect(result.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles an abort that lands while the body is still being read', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', async () => {
      const response = new Response('{"partial":', { status: 200 });
      controller.abort();
      return response;
    });
    const result = await fetchState(controller.signal);
    expect(result.ok).toBe(false);
  });

  it('removes its listener from a long-lived signal', async () => {
    vi.stubGlobal('fetch', async () => json(sampleState));
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    await fetchState(controller.signal);
    expect(add).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

// ---------------------------------------------------------------------------
// Render smoke: every major component renders without throwing
// ---------------------------------------------------------------------------

function board(path: number[], phase: 'routing' | 'connected' | 'verified' | 'fault', locked = false): string {
  return renderToStaticMarkup(
    createElement(GridBoard, {
      puzzle: samplePuzzle,
      path,
      phase,
      locked,
      flash: null,
      onStepToCell: noop,
      onRewindToCell: noop,
      onDirection: noop,
      onUndo: noop,
      onClear: noop,
      onSubmit: noop,
    })
  );
}

describe('render smoke: GridBoard', () => {
  const html = board([27, 28], 'routing');

  it('draws the base grid, labels, terminals and touch-action only on the svg', () => {
    expect((html.match(/rx="5" fill="#221D42"/g) ?? []).length).toBe(36);
    expect((html.match(/rx="5" fill="#27306E"/g) ?? []).length).toBe(2);
    for (const n of ['1', '2', '3', '4', '5', '6']) expect(html).toContain(`>${n}</text>`);
    expect(html).toContain('>IN</text>');
    expect(html).toContain('>OUT</text>');
    expect((html.match(/touch-action:none/g) ?? []).length).toBe(1);
    expect(html).toMatch(/<svg[^>]*touch-action:none/);
  });

  it('draws 57 bright borders and exactly 3 dull blocked seams with a x each', () => {
    expect((html.match(/stroke="#B9E4FF"/g) ?? []).length).toBe(57);
    expect((html.match(/class="seam-x"/g) ?? []).length).toBe(3);
    expect((html.match(/fill="#262438"/g) ?? []).length).toBe(3);
  });

  it('renders duplicate checkpoints byte-identically apart from position', () => {
    const badge = (cell: number): string => {
      const cx = 34 + (cell % 6) * 54 + 27;
      const cy = 34 + Math.floor(cell / 6) * 54 + 27;
      const pattern = new RegExp(
        `<g pointer-events="none"><circle class="cp-ring[^"]*" cx="${cx}" cy="${cy}" r="20"></circle><circle class="cp-badge" cx="${cx}" cy="${cy}" r="15"></circle><text class="cp-digit" x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central">1</text></g>`
      );
      const match = pattern.exec(html);
      if (match === null) throw new Error(`badge for cell ${cell} not found`);
      return match[0].replace(new RegExp(`${cx}|${cy}`, 'g'), '#');
    };
    expect(badge(0)).toBe(badge(17));
    expect((html.match(/class="cp-badge"/g) ?? []).length).toBe(5);
  });

  it('uses no SVG filters on the board', () => {
    for (const markup of [html, board([27, 28, 29], 'verified', true)]) {
      expect(markup).not.toContain('<filter');
      expect(markup).not.toContain('feGaussianBlur');
    }
  });

  it('shows the current surge only after a verified solve with a real wire', () => {
    expect(board([27, 28, 29], 'verified', true)).toContain('class="surge"');
    expect(board([27, 28, 29], 'verified', true)).toContain('pathLength="100"');
    expect(board([27], 'verified', true)).not.toContain('class="surge"');
    const idlePhases: ('routing' | 'connected' | 'fault')[] = ['routing', 'connected', 'fault'];
    for (const phase of idlePhases) {
      expect(board([27, 28, 29], phase)).not.toContain('class="surge"');
    }
  });

  it('reflects each phase on the wrapper', () => {
    expect(html).toContain('board board--routing');
    expect(board([27], 'connected')).toContain('board--connected');
    expect(board([27], 'verified', true)).toContain('board--verified');
    expect(board([27], 'fault')).toContain('board--fault');
    expect(html).not.toContain('terminal--reached');
    expect(board([27, 26, 25, 24], 'routing')).toContain('terminal--reached');
  });
});

describe('render smoke: other components', () => {
  it('renders CitySkyline for stages 1 to 4', () => {
    const expectations: [number, string, string][] = [
      [0, 'CITY OFFLINE', 'stage-pill--crimson'],
      [1, 'EMERGENCY POWER', 'stage-pill--amber'],
      [5, 'MAIN GRID', 'stage-pill--cyan'],
      [15, 'CITY ILLUMINATED', 'stage-pill--emerald'],
    ];
    expectations.forEach(([solvers, label, pill], index) => {
      const city = computeCityRestoration(solvers);
      const full = renderToStaticMarkup(createElement(CitySkyline, { city, utcDate: '2026-12-07' }));
      expect(full).toContain(label);
      expect(full).toContain(`sky--s${index + 1}`);
      expect(full).toContain('class="progress-fill"');
      expect(full).toContain('12-07 UTC · ');
      // At most one lightweight glow filter, and nothing external.
      expect((full.match(/<filter/g) ?? []).length).toBeLessThanOrEqual(1);
      expect(full).toContain('stdDeviation="2"');
      expect(full).not.toMatch(/https?:|<image|xlink:href/i);
      // Every layer is present in every stage; CSS fades them by stage.
      for (const layer of ['sky-mist', 'sky-far', 'sky-beacons', 'sky-mid', 'win win--amber', 'win win--cyan', 'win win--magenta', 'win win--gold', 'sky-pylons', 'cable cable--upper', 'cable cable--lower', 'sky-beams']) {
        expect(full).toContain(`class="${layer}`);
      }
      expect(full).toContain('viewBox="0 0 800 180"');
      expect(full).toContain('preserveAspectRatio="xMidYMax slice"');

      const pillHtml = renderToStaticMarkup(createElement(StagePill, { city }));
      expect(pillHtml).toContain(pill);
      expect(pillHtml).toContain(label);

      const splash = renderToStaticMarkup(createElement(CitySkyline, { city, variant: 'splash' }));
      expect(splash).toContain('skyline--splash');
      expect(splash).not.toContain('progress-fill');
      expect(splash).not.toContain('skyline-date');
    });
    // Four lattice pylons, each with two insulator crossarms.
    const stageOne = renderToStaticMarkup(createElement(CitySkyline, { city: computeCityRestoration(0) }));
    expect((stageOne.match(/class="beacon"/g) ?? []).length).toBeGreaterThanOrEqual(4);
    const day1 = renderToStaticMarkup(createElement(CitySkyline, { city: computeCityRestoration(2) }));
    expect(day1).toContain('width:40%');
    expect(day1).toContain('2/5 TO NEXT STAGE · FULL POWER: 10 (DAY 1 BASELINE)');
    expect(renderToStaticMarkup(createElement(CitySkyline, { city: computeCityRestoration(10, 50) }))).toContain(
      '10/18 TO NEXT STAGE · FULL POWER: 40 (80% OF YESTERDAY)'
    );
    expect(renderToStaticMarkup(createElement(CitySkyline, { city: computeCityRestoration(15) }))).toContain('FULL POWER RESTORED');
  });

  it('renders every IntercomBar stamp as a passive status strip', () => {
    const kinds: IntercomStamp[] = ['CITY_OFFLINE', 'EMERGENCY_POWER', 'MAIN_GRID', 'CITY_ILLUMINATED', 'RANK_1'];
    for (const stamp of kinds) {
      const html = renderToStaticMarkup(createElement(IntercomBar, { message: 'This is fine.', stamp }));
      expect(html).toContain('This is fine.');
      expect(html).toContain('INTERCOM //');
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).not.toMatch(/role="(dialog|alertdialog|alert)"|aria-modal/);
    }
  });

  it('renders IncidentMemo with the callout, average, and copy button, and no voting', () => {
    const callout: SolveCallout = selectSolveCallout({
      utcDate: '2026-12-06',
      elapsedMs: 42_500,
      rank: 1,
      totalSolvers: 3,
      averageElapsedMs: 60_000,
    });
    const html = renderToStaticMarkup(
      createElement(IncidentMemo, {
        memo: { elapsedMs: 42_500, rank: 1, totalSolvers: 3, averageElapsedMs: 60_000, city: computeCityRestoration(3), callout },
        report: 'BLACKOUT report',
        onUiSound: noop,
      })
    );
    expect(html).toContain('OFFICIAL INCIDENT MEMO');
    expect(html).toContain('00:42.5');
    expect(html).toContain('01:00.0');
    expect(html).toContain('MISSION PASSED · RESPECT +999');
    expect(html.replace(/&#x27;/g, "'")).toContain(callout.line.replace(/&/g, '&amp;'));
    expect(html).toContain('[ COPY SHIFT REPORT ]');
    expect(html).not.toContain('<textarea');
    // No duplicate intercom strip inside the memo: the top IntercomBar is the only one.
    expect(html).not.toMatch(/verdict|vote|SYSTEM INTERCOM|INTERCOM \/\/|class="intercom/i);
    expect((html.match(/class="memo-stat"/g) ?? []).length).toBe(3);
    expect(html).toContain('OFFICIAL TIME');
    expect(html).toContain('#1 <span class="memo-dim">OF 3</span>');
    expect(html).toContain('TODAY&#x27;S AVG TIME');
    expect(html).toContain('⚡ 17.5S FASTER THAN AVG');

    const opening = renderToStaticMarkup(
      createElement(IncidentMemo, {
        memo: { elapsedMs: 42_500, rank: 1, totalSolvers: 1, averageElapsedMs: 42_500, city: computeCityRestoration(1), callout },
        report: 'r',
        onUiSound: noop,
      })
    );
    expect(opening).toContain('⚡ OPENING BENCHMARK SET');
    expect(html).not.toMatch(/role="(dialog|alertdialog|alert)"|aria-modal/);

    const unknownAverage = renderToStaticMarkup(
      createElement(IncidentMemo, {
        memo: { elapsedMs: 420_000, rank: 2, totalSolvers: 2, averageElapsedMs: null, city: computeCityRestoration(2), callout: selectSolveCallout({ utcDate: '2026-12-06', elapsedMs: 420_000, rank: 2, totalSolvers: 2, averageElapsedMs: null }) },
        report: 'r',
        onUiSound: noop,
      })
    );
    expect(unknownAverage).toContain('--:--.-');
    expect(unknownAverage).toContain('84 YEARS LATER · STILL COUNTS');
  });

  it('renders LeaderboardPanel, including the empty state and an off-list player', () => {
    const filled = renderToStaticMarkup(
      createElement(LeaderboardPanel, {
        leaderboard: [{ rank: 1, username: 'ay', elapsedMs: 61_234, isCurrentUser: false }],
        totalSolvers: 30,
        player: { startedAtMs: 1, completed: true, elapsedMs: 300_000, completedAtMs: 2, rank: 30 },
      })
    );
    expect(filled).toContain('01:01.2');
    expect(filled).toContain('ranks-row--own');
    expect(filled).toContain('30 VERIFIED SOLVERS TODAY');
    expect(renderToStaticMarkup(createElement(LeaderboardPanel, { leaderboard: [], totalSolvers: 0, player: null }))).toContain(
      'NO VERIFIED SOLVERS YET'
    );
  });

  it('renders YesterdayReportPanel in both states', () => {
    const empty = renderToStaticMarkup(
      createElement(YesterdayReportPanel, { report: sampleState.yesterdayReport })
    );
    expect(empty).toContain('NO INCIDENT DATA');
    expect(empty).toContain('No prior shift yet — today’s stats unlock tomorrow at 00:00 UTC.');
    expect(empty).not.toContain('report-tile');
    const filled = renderToStaticMarkup(
      createElement(YesterdayReportPanel, {
        report: {
          hasData: true,
          utcDate: '2026-12-05',
          emptyLabel: null,
          totalSolvers: 6,
          averageElapsedMs: 61_250,
          finalCityStage: computeCityRestoration(6),
          champion: { username: 'night_shift_01', elapsedMs: 38_400 },
          decoyReveal: { decoyNumber: 2, label: 'Spoof checkpoint 2 at row 3, column 1', mode: 'CHAMPION', saboteurUsername: 'night_shift_01' },
          intercom: "F in the chat for everyone baited by yesterday's impostor node.",
        },
      })
    );
    expect(filled).toContain('MAIN GRID');
    expect(filled).toContain('01:01.2');
    expect(filled).toContain('night_shift_01 · 00:38.4');
    expect(filled).toContain('armed by night_shift_01');
    expect(filled).toContain('F in the chat');
    for (const tile of ['TOTAL SOLVERS', '#1 CHAMPION', 'AVERAGE SOLVE TIME', 'THE SABOTEUR&#x27;S FAKE NODE']) expect(filled).toContain(tile);
    expect(filled).toContain('report-tile--reveal');
    expect(filled).not.toContain('class="intercom');
    expect(filled).not.toMatch(/verdict|vote/i);
    const auto = renderToStaticMarkup(
      createElement(YesterdayReportPanel, {
        report: {
          hasData: true,
          utcDate: '2026-12-05',
          emptyLabel: null,
          totalSolvers: 1,
          averageElapsedMs: null,
          finalCityStage: computeCityRestoration(1),
          champion: null,
          decoyReveal: { decoyNumber: 1, label: 'Spoof checkpoint 1 at row 1, column 1', mode: 'FALLBACK', saboteurUsername: null },
          intercom: 'x',
        },
      })
    );
    expect(auto).toContain('AUTO-SABOTEUR');
    expect(auto).toContain('NONE');
  });

  it('renders SaboteurPanel for non-champions (no options) and champions (3 cards)', () => {
    const option = (n: number, cell: number): SaboteurOption => ({
      candidateId: `GRID-99-N${n}-C${cell}`,
      spoofedNumber: n,
      fakeCell: cell,
      label: `Spoof checkpoint ${n} at row 1, column ${cell + 1}`,
    });
    const render = (saboteur: SaboteurState): string =>
      renderToStaticMarkup(
        createElement(SaboteurPanel, { saboteur, nowMs: Date.UTC(2026, 11, 6, 22), busy: false, error: null, onSelect: noop })
      );
    const open: SaboteurState = { ...noSaboteur, championUsername: 'playerA', status: 'OPEN' };
    const viewer = render(open);
    expect(viewer).toContain('SELECTION OPEN');
    expect(viewer).toContain('01:55:00');
    expect(viewer).not.toContain('class="option');
    expect(viewer).not.toContain('GRID-99');
    // The three-step midnight handoff is visible to everyone.
    expect((viewer.match(/<li class="handoff-step"/g) ?? []).length).toBe(3);
    for (const text of ['>01<', '>02<', '>03<', 'WIN #1 BY 00:00 UTC', 'PICK BEFORE 23:55 UTC NEXT DAY', 'AUTO-FALLBACK GUARANTEE', 'AUTO-SABOTEUR arms the grid']) {
      expect(viewer).toContain(text);
    }
    const champion = render({
      ...open,
      isCurrentUserChampion: true,
      canSelect: true,
      options: [option(1, 2), option(2, 3), option(3, 4)],
    });
    expect((champion.match(/<li class="option/g) ?? []).length).toBe(3);
    expect((champion.match(/>SELECT<\/button>/g) ?? []).length).toBe(3);
  });

  it('renders HowToPlayModal as an accessible dialog with three illustrated steps', () => {
    const html = renderToStaticMarkup(createElement(HowToPlayModal, { open: true, onClose: noop }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="howto-title"');
    expect((html.match(/<li class="howto-step"/g) ?? []).length).toBe(3);
    expect((html.match(/<svg[^>]*class="howto-art"/g) ?? []).length).toBe(3);
    expect(html).toContain('GOT IT');
    expect(html).toContain('1 → 2 → 3 → 4');
    expect(html).toContain('Still wire through the fake tile — just ignore its number.');
    expect(html).toContain(DECOY_RULE);
    expect(html).toContain('aria-label="Close how to play"');
    expect(renderToStaticMarkup(createElement(HowToPlayModal, { open: false, onClose: noop }))).toBe('');
  });

  it('renders ErrorBoundary children normally and the recovery screen when failed', () => {
    const ok = renderToStaticMarkup(createElement(ErrorBoundary, null, createElement('p', null, 'all good')));
    expect(ok).toContain('all good');
    expect(ok).not.toContain('SUBSTATION FAULT INTERCEPTED');

    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });

    const boundary = new ErrorBoundary({ children: createElement('p', null, 'never shown') });
    boundary.state = { failed: true, attempt: 0 };
    const failed = renderToStaticMarkup(boundary.render());
    expect(failed).toContain('SUBSTATION FAULT INTERCEPTED');
    expect(failed).toContain('[ RELOAD CONSOLE ]');
    expect(failed).not.toContain('never shown');

    const fallback = renderToStaticMarkup(createElement(ErrorFallback, { onReload: noop }));
    expect(fallback).toContain('role="alert"');
    expect(fallback).toContain('[ RELOAD CONSOLE ]');
  });
});
