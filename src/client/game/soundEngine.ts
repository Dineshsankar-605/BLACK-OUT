/**
 * Procedural Web Audio sound effects. No audio files are ever fetched.
 *
 * Design:
 * - `Synth` is a tiny adapter (a list of tone specs). The browser adapter wraps
 *   AudioContext; tests inject a recording fake. Everything else is pure logic.
 * - Every browser touchpoint is wrapped in try/catch, so sandboxed WebViews,
 *   blocked storage, or a missing AudioContext make sounds a silent no-op
 *   instead of throwing.
 * - The AudioContext is created lazily from a user gesture (`unlock`).
 *
 * This file also holds the tiny `localStorage` helpers the UI uses, because
 * mute persistence is their first user and they must never throw either.
 */

import { TOTAL_CELLS } from '../../shared/puzzle/types';

export const MUTE_STORAGE_KEY = 'blackout_muted';

/** Master output level. Quiet on purpose. */
export const MASTER_GAIN = 0.09;

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** `localStorage`, or null when it is missing or blocked (sandboxed iframes can throw on access). */
export function safeLocalStorage(): StorageLike | null {
  try {
    const storage = globalThis.localStorage;
    return storage === undefined ? null : storage;
  } catch {
    return null;
  }
}

/** Reads a '1' flag. Missing storage or a thrown read is treated as "not set". */
export function readStorageFlag(key: string, storage: StorageLike | null = safeLocalStorage()): boolean {
  if (storage === null) return false;
  try {
    return storage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** Writes a flag. Returns false (and does nothing else) when storage is unavailable. */
export function writeStorageFlag(
  key: string,
  value: boolean,
  storage: StorageLike | null = safeLocalStorage()
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(key, value ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

export type ToneSpec = {
  /** Start frequency in Hz. */
  from: number;
  /** End frequency in Hz (exponential glide). */
  to: number;
  /** Delay from "now" in seconds. */
  start: number;
  /** Length in seconds. */
  duration: number;
  /** Relative loudness, 0..1, scaled by the master gain. */
  peak: number;
  wave: OscillatorType;
};

export type Synth = {
  play(tones: readonly ToneSpec[]): void;
  /** Resumes a suspended context (autoplay policies). */
  resume(): void;
};

/** Smallest gain Web Audio's exponential ramps accept. */
const SILENCE = 0.0001;
const ATTACK_SECONDS = 0.012;

/**
 * Browser synth backed by `AudioContext`. Returns null when the API is missing
 * or construction throws.
 */
export function createWebAudioSynth(): Synth | null {
  try {
    const Ctor = globalThis.AudioContext;
    if (typeof Ctor !== 'function') return null;
    const context = new Ctor();
    const master = context.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(context.destination);

    return {
      resume: () => {
        if (context.state === 'suspended') {
          context.resume().catch(() => undefined);
        }
      },
      play: (tones) => {
        const now = context.currentTime;
        for (const tone of tones) {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          const begin = now + tone.start;
          const end = begin + tone.duration;
          oscillator.type = tone.wave;
          oscillator.frequency.setValueAtTime(tone.from, begin);
          oscillator.frequency.exponentialRampToValueAtTime(Math.max(tone.to, 1), end);
          // Smooth exponential attack and release: no clicks or pops.
          gain.gain.setValueAtTime(SILENCE, begin);
          gain.gain.exponentialRampToValueAtTime(Math.max(tone.peak, SILENCE), begin + ATTACK_SECONDS);
          gain.gain.exponentialRampToValueAtTime(SILENCE, end);
          oscillator.connect(gain);
          gain.connect(master);
          oscillator.start(begin);
          oscillator.stop(end + 0.02);
        }
      },
    };
  } catch {
    return null;
  }
}

export type SoundEngineDeps = {
  storage?: StorageLike | null;
  createSynth?: () => Synth | null;
};

export type SoundEngine = {
  /** Call from a pointer/key gesture. Creates and resumes the audio context. */
  unlock(): void;
  isMuted(): boolean;
  setMuted(muted: boolean): void;
  playStep(pathLength: number): void;
  playUndo(): void;
  playBreakerHit(): void;
  playCircuitConnected(): void;
  playSolved(): void;
  playFault(): void;
  playClick(): void;
};

const STEP_LOW_HZ = 260;
const STEP_HIGH_HZ = 620;

/** Pitch for the nth cell: 260 Hz at cell 1 rising to 620 Hz at cell 36. */
export function stepFrequency(pathLength: number): number {
  const progress = Math.min(1, Math.max(0, (pathLength - 1) / (TOTAL_CELLS - 1)));
  return STEP_LOW_HZ + (STEP_HIGH_HZ - STEP_LOW_HZ) * (Number.isFinite(progress) ? progress : 0);
}

export function createSoundEngine(deps: SoundEngineDeps = {}): SoundEngine {
  const storage = deps.storage === undefined ? safeLocalStorage() : deps.storage;
  const createSynth = deps.createSynth ?? createWebAudioSynth;
  let muted = readStorageFlag(MUTE_STORAGE_KEY, storage);
  let synth: Synth | null = null;
  let triedToCreate = false;

  const ensureSynth = (): Synth | null => {
    if (synth === null && !triedToCreate) {
      triedToCreate = true;
      try {
        synth = createSynth();
      } catch {
        synth = null;
      }
    }
    return synth;
  };

  const play = (tones: readonly ToneSpec[]): void => {
    if (muted) return;
    const active = ensureSynth();
    if (active === null) return;
    try {
      active.resume();
      active.play(tones);
    } catch {
      // Audio must never break the game.
    }
  };

  return {
    unlock: () => {
      if (muted) return;
      const active = ensureSynth();
      try {
        active?.resume();
      } catch {
        // ignore
      }
    },
    isMuted: () => muted,
    setMuted: (next) => {
      muted = next;
      writeStorageFlag(MUTE_STORAGE_KEY, next, storage);
    },
    playStep: (pathLength) => {
      const hz = stepFrequency(pathLength);
      play([{ from: hz, to: hz * 1.06, start: 0, duration: 0.05, peak: 0.55, wave: 'triangle' }]);
    },
    playUndo: () => {
      play([{ from: 420, to: 250, start: 0, duration: 0.06, peak: 0.45, wave: 'triangle' }]);
    },
    playBreakerHit: () => {
      play([{ from: 110, to: 72, start: 0, duration: 0.085, peak: 0.95, wave: 'sine' }]);
    },
    playCircuitConnected: () => {
      play([
        { from: 440, to: 440, start: 0, duration: 0.42, peak: 0.5, wave: 'sine' },
        { from: 660, to: 660, start: 0, duration: 0.42, peak: 0.4, wave: 'sine' },
      ]);
    },
    playSolved: () => {
      play([
        { from: 523.25, to: 523.25, start: 0, duration: 0.14, peak: 0.6, wave: 'triangle' },
        { from: 659.25, to: 659.25, start: 0.12, duration: 0.14, peak: 0.6, wave: 'triangle' },
        { from: 783.99, to: 783.99, start: 0.24, duration: 0.26, peak: 0.65, wave: 'triangle' },
      ]);
    },
    playFault: () => {
      play([
        { from: 150, to: 120, start: 0, duration: 0.09, peak: 0.7, wave: 'sawtooth' },
        { from: 150, to: 120, start: 0.13, duration: 0.09, peak: 0.7, wave: 'sawtooth' },
      ]);
    },
    playClick: () => {
      play([{ from: 760, to: 560, start: 0, duration: 0.035, peak: 0.4, wave: 'sine' }]);
    },
  };
}

/** The shared instance used by the app. Safe to import anywhere, including Node. */
export const soundEngine: SoundEngine = createSoundEngine();
