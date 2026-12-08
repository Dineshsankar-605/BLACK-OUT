/**
 * Reactive Intercom: the message bank plus a small engine that turns gameplay
 * events into lines. Pure TypeScript (no React, no DOM) with an injectable
 * clock and RNG, so every trigger can be driven and asserted in tests.
 *
 * Triggers and priority:
 * - BOOT            shown the moment a board loads, so the Intercom is never blank
 * - FIRST_MOVE      the wire grows from the IN cell to its second cell
 * - IDLE_STUCK      IDLE_MS without a path change
 * - DEEPLY_STUCK    DEEP_STUCK_MS without a path change
 * - BACKTRACK       a clear, a rewind of 3+ cells at once, or 4 undo steps in a row
 * - PROGRESS        the wire reaches half the board, or touches 3 numbered nodes
 * - INVALID_ROUTE   the server rejects a submit (400 INVALID_ROUTE). Immediate.
 * - SOLVED          a verified solve, or a board that loads already solved. Immediate.
 *
 * IDLE_STUCK, DEEPLY_STUCK, INVALID_ROUTE and BACKTRACK also have a pool of
 * general gameplay hints; repeated trouble on the same board shifts them from
 * jokes to hints (see `usesHint`).
 *
 * Low-priority lines (everything except INVALID_ROUTE and SOLVED) respect a
 * short cooldown so fast drawing cannot spam the banner; a line that arrives
 * during the cooldown waits and shows once it ends. INVALID_ROUTE and SOLVED
 * always replace the current line at once.
 */

export type IntercomTrigger =
  | 'BOOT'
  | 'FIRST_MOVE'
  | 'IDLE_STUCK'
  | 'DEEPLY_STUCK'
  | 'BACKTRACK'
  | 'INVALID_ROUTE'
  | 'PROGRESS'
  | 'SOLVED';

/** Which victory pool a solve draws from. */
export type SolveVariant = 'FAST' | 'STANDARD' | 'SLOW' | 'RELOAD';

type LiveTrigger = Exclude<IntercomTrigger, 'SOLVED'>;

export const INTERCOM_TRIGGERS: readonly IntercomTrigger[] = [
  'BOOT',
  'FIRST_MOVE',
  'IDLE_STUCK',
  'DEEPLY_STUCK',
  'BACKTRACK',
  'INVALID_ROUTE',
  'PROGRESS',
  'SOLVED',
];

export const INTERCOM_LINES: Record<LiveTrigger, readonly string[]> = {
  BOOT: [
    'POWER GRID IS OFFLINE. NO PRESSURE, JUST 4 MILLION PEOPLE IN THE DARK.',
    "WELCOME OPERATOR. ONE WIRE. ZERO MERCY. DON'T TOUCH THE DECOY.",
    'GRID STATUS: COOKED. ROUTE IN TO OUT BEFORE THE COFFEE MACHINE DIES.',
    'HELLO THERE. THE CITY IS WAITING AND THE BACKUP GENERATOR IS WHEEZING.',
    'TUTORIAL SKIPPED. PROCEEDING ON PURE INSTINCT AND CAFFEINE.',
    'SHIFT STARTED. THE MAYOR SAYS HI. THE MAYOR IS ALSO IN THE DARK.',
    'INSERT COIN TO CONTINUE. JUST KIDDING. INSERT ONE (1) WIRE.',
    "SYSTEMS NOMINAL. CITY ABNORMAL. LET'S FIX THAT.",
  ],
  FIRST_MOVE: [
    'ALRIGHT, WE HAVE MOVEMENT. TRY NOT TO FRY SECTOR 4.',
    "LOCKED IN. SHOW THIS GRID WHO'S BOSS.",
    'WIRE LIVE. REMEMBER: ONE OF THOSE NUMBERS IS LYING TO YOU.',
    'AH SHIT, HERE WE GO AGAIN.',
    'CURRENT FLOWING. DO NOT PANIC. (OKAY, PANIC A LITTLE.)',
    'PLAYER ONE HAS ENTERED THE SUBSTATION.',
    'FIRST CELL POWERED. ONLY 35 MORE TO GO, NO BIG DEAL.',
    'AND SO IT BEGINS. THE GRID FEARS YOU. PROBABLY.',
  ],
  IDLE_STUCK: [
    'STILL THINKING? THE ENTIRE SECTOR IS RUNNING ON VIBES AND AA BATTERIES.',
    'LOADING BRAIN.EXE... PLEASE DO NOT TURN OFF YOUR OPERATOR.',
    'ARE YOU AFK OR PLAYING 4D CHESS IN YOUR HEAD?',
    'HOLD ON, LET HIM COOK... ACTUALLY, THE CITY IS FREEZING, HURRY UP.',
    'ELEVATOR MUSIC INTENSIFIES. THE BREAKER IS STILL WAITING.',
    'CONTROL ROOM TO OPERATOR... YOU STILL WITH US?',
    'THE CURSOR IS LONELY. GIVE IT SOMETHING TO DO.',
    'BUFFERING... 99%... 99%... 99%...',
  ],
  DEEPLY_STUCK: [
    "IT'S BEEN 84 YEARS... SECTOR 7 STARTED BURNING FURNITURE FOR LIGHT.",
    'PRO TIP: IF TWO NODES HAVE THE SAME NUMBER, ONE OF THEM IS AN IMPOSTOR.',
    'BLINK TWICE IF THE GRID IS HOLDING YOU HOSTAGE.',
    'EVEN INTERNET EXPLORER WOULD HAVE FOUND OUT BY NOW.',
    'HAVE YOU TRIED TURNING THE CIRCUIT OFF AND ON AGAIN?',
    'THE BACKUP GENERATOR JUST FILED FOR RETIREMENT.',
    'HINT: GO 1 → 2 → 3 → 4. THE FAKE NUMBER BREAKS THAT ORDER.',
    'SOMEWHERE A FREEZER IS DEFROSTING. NO PRESSURE.',
  ],
  BACKTRACK: [
    'CTRL+Z IN REAL LIFE. RESPECTABLE.',
    'TACTICAL RETREAT DETECTED. WE NEVER SPEAK OF THAT WIRE.',
    'TASK FAILED SUCCESSFULLY. RUNNING IT BACK.',
    'SCRAPPING THAT ROUTE. PRETEND NOBODY SAW THAT.',
    'CLEAN SLATE. NEW PLAN. SAME CHAOS.',
    'RESPAWNING AT LAST CHECKPOINT...',
    "WE'LL CALL THAT ONE A PRACTICE LAP.",
    'UNDO BUTTON WORKING AS INTENDED. UNLIKE THAT ROUTE.',
  ],
  INVALID_ROUTE: [
    "IT'S A TRAP! YOU DEFINITELY TOUCHED A DECOY OR MISSED A CELL.",
    'WASTED. CIRCUIT REJECTED — CHECK THE DUPLICATE NODE.',
    'ACCESS DENIED. THE GRID IS LITERALLY LYING TO YOU.',
    'YOU SHALL NOT PASS! ROUTE FAILED VALIDATION.',
    'SUS ROUTE DETECTED. ONE OF THOSE NODES WAS THE IMPOSTOR.',
    'ERROR 400: SKILL ISSUE DETECTED IN SECTOR 3. TRY AGAIN.',
    'SPARKS EVERYWHERE. THAT WAS NOT THE WAY.',
    'CIRCUIT BREAKER SAYS NO. RECHECK THE NUMBER ORDER.',
  ],
  PROGRESS: [
    'WAIT A SECOND... YOU MIGHT ACTUALLY PULL THIS OFF.',
    "HALFWAY THERE. DON'T CHOKE AT THE FINISH LINE.",
    "NOW WE'RE COOKING WITH HIGH VOLTAGE.",
    'NEURON ACTIVATION DETECTED. KEEP THAT CIRCUIT ALIVE.',
    'POWER SURGE RISING — LAND IT ON OUT TO SEAL THE DEAL.',
    'COMBO BUILDING. DO NOT DROP IT NOW.',
    'SECTORS COMING ONLINE ONE BY ONE. KEEP GOING.',
    'HALF THE GRID IS LIT. THE CITY CAN SEE ITS OWN HANDS AGAIN.',
  ],
};

/** Triggers that mix real guidance in with the jokes. */
export type HintTrigger = 'IDLE_STUCK' | 'DEEPLY_STUCK' | 'INVALID_ROUTE' | 'BACKTRACK';
export const HINT_TRIGGERS: readonly HintTrigger[] = ['IDLE_STUCK', 'DEEPLY_STUCK', 'INVALID_ROUTE', 'BACKTRACK'];

/**
 * General rules and solving technique only. Nothing here depends on, or
 * reveals anything about, a particular day's board.
 */
export const INTERCOM_HINTS: Record<HintTrigger, readonly string[]> = {
  IDLE_STUCK: [
    'HINT: NUMBERS GO IN ORDER. IN → 1 → 2 → 3 → 4 → OUT, NO SKIPPING.',
    'HINT: A CORNER TILE HAS TWO EXITS. YOUR WIRE MUST USE BOTH OF THEM.',
    'HINT: A TILE WITH ONLY TWO OPEN SIDES FORCES THE WIRE THROUGH BOTH.',
    'HINT: OUT IS THE FINISH LINE. ONLY STEP ON IT AS YOUR 36TH CELL.',
    'HINT: DULL × SEAMS ARE WALLS. PLAN AROUND THEM BEFORE YOU COMMIT.',
  ],
  DEEPLY_STUCK: [
    'HINT: TWO MATCHING NUMBERS? ONLY ONE FITS THE 1 → 2 → 3 → 4 ORDER.',
    'HINT: CHECK THE BREAKERS AROUND EACH TWIN. ONE CANNOT FIT THE ORDER.',
    'HINT: STILL WIRE THROUGH THE FAKE NODE. JUST IGNORE ITS NUMBER.',
    'HINT: PLAN BACKWARD FROM OUT. WHICH TILE HAS TO BE CELL 35?',
    "HINT: DON'T LEAVE A CORNER BEHIND. COME BACK LATER AND IT'S CUT OFF.",
  ],
  INVALID_ROUTE: [
    'REJECTED: THE REAL NODES WERE NOT HIT 1 → 2 → 3 → 4. A TWIN FOOLED YOU.',
    'ORDER CHECK FAILED. A REAL NUMBER CAME TOO EARLY OR TOO LATE.',
    'NICE COVERAGE, WRONG ORDER. TRY TREATING THE OTHER TWIN AS THE REAL ONE.',
    'CHECKLIST: 36 CELLS, NUMBERS IN ORDER, LAST STEP ON OUT. ONE BROKE.',
  ],
  BACKTRACK: [
    'FRESH START. TRY WORKING BACKWARD FROM OUT THIS TIME.',
    'RESET TIP: CLAIM CORNERS AND EDGES EARLY. THE MIDDLE FILLS IN LATER.',
    'GOOD CALL. A SEALED-OFF POCKET CAN NEVER BE REACHED AGAIN.',
    'RETRY TIP: HEAD FOR THE NEXT NUMBER, BUT LEAVE A WAY BACK TO THE REST.',
  ],
};

/**
 * Whether the n-th (1-based) occurrence of a trigger on this board uses a hint.
 * The first idle, rejection or backtrack gets a joke; from then on two of
 * every three lines are hints, so repeated trouble gets real help instead of
 * more teasing. DEEPLY_STUCK leads with a hint, since that player needs one.
 */
export function usesHint(trigger: HintTrigger, occurrence: number): boolean {
  if (trigger === 'DEEPLY_STUCK') return occurrence % 3 !== 0;
  return occurrence > 1 && occurrence % 3 !== 1;
}

export const SOLVED_LINES: Record<SolveVariant, readonly string[]> = {
  FAST: [
    'SPEEDRUN WORLD RECORD PACE. MISSION PASSED · RESPECT +999.',
    'BUILT DIFFERENT. CITY ONLINE BEFORE THE ALARM FINISHED RINGING.',
    'WAS THAT A TAS RUN? CITY ONLINE IN RECORD TIME.',
  ],
  STANDARD: [
    'MISSION PASSED · RESPECT +999 // ALL GRID SECTORS ONLINE!',
    'VICTORY ROYALE. THE SABOTEUR IS CRYING IN THE SERVER ROOM.',
    'GG EZ. LIGHTS ARE BACK ON AND THE OVERLORD IS SATISFIED.',
    'LIGHTS ON. FRIDGES HUMMING. YOU DID THAT.',
  ],
  SLOW: [
    'NEVER IN DOUBT. (DO NOT CHECK THE TIMER.) CITY RESTORED.',
    'TOOK THE SCENIC ROUTE, BUT THE CITY IS ONLINE. RESPECT.',
    'SLOW AND STEADY WIRES THE GRID. CITY RESTORED.',
  ],
  RELOAD: [
    'MISSION PASSED · RESPECT +999 // GRID STABILIZED. STAY ALERT, OPERATOR.',
    'SHIFT ALREADY CLEARED. THE GRID REMEMBERS YOUR WORK, OPERATOR.',
    'YOUR CIRCUIT IS STILL HOLDING. A NEW GRID DROPS AT 00:00 UTC.',
  ],
};

export const INTERCOM_TIMING = {
  /** No path change for this long shows an IDLE_STUCK line. */
  idleMs: 11_000,
  /** No path change for this long shows a DEEPLY_STUCK line. */
  deepStuckMs: 25_000,
  /** Minimum gap between two low-priority lines. */
  cooldownMs: 1_800,
  /** INVALID_ROUTE stays up at least this long before a low-priority line may replace it. */
  alertHoldMs: 4_000,
  /** A low-priority line still waiting after this long is dropped as stale. */
  pendingTtlMs: 6_000,
  /** Solves faster than this use the FAST pool. */
  fastSolveMs: 20_000,
  /** Solves slower than this use the SLOW pool. */
  slowSolveMs: 60_000,
} as const;

/** Path-length milestone for PROGRESS: half of the 36 cells. */
export const PROGRESS_HALF_CELLS = 18;
/** Distinct numbered-node cells on the wire that count as "multiple nodes". */
export const PROGRESS_NODE_HITS = 3;
/** One update that drops at least this many cells counts as a heavy backtrack. */
const BACKTRACK_DROP = 3;
/** This many single-cell undos in a row count as a heavy backtrack. */
const BACKTRACK_STREAK = 4;

export type IntercomMessage = {
  /** Increments on every new line, so the UI can re-key its fade. */
  id: number;
  trigger: IntercomTrigger;
  variant: SolveVariant | null;
  /** True when the line is a gameplay hint rather than a joke. */
  hint: boolean;
  text: string;
};

export function solveVariant(elapsedMs: number | null): SolveVariant {
  if (elapsedMs === null || !Number.isFinite(elapsedMs)) return 'RELOAD';
  if (elapsedMs < INTERCOM_TIMING.fastSolveMs) return 'FAST';
  if (elapsedMs > INTERCOM_TIMING.slowSolveMs) return 'SLOW';
  return 'STANDARD';
}

// ---------------------------------------------------------------------------
// Non-repeating picker
// ---------------------------------------------------------------------------

export type Random = () => number;

/**
 * Shuffle-bag rotation per pool: every line in a pool is used once before any
 * repeats, and a refill never starts with the line that was just shown.
 */
export function createLinePicker(random: Random = Math.random) {
  const bags = new Map<string, string[]>();
  let lastText: string | null = null;

  const shuffled = (lines: readonly string[]): string[] => {
    const copy = [...lines];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const a = copy[i];
      const b = copy[j];
      if (a !== undefined && b !== undefined) {
        copy[i] = b;
        copy[j] = a;
      }
    }
    return copy;
  };

  return {
    pick(key: string, lines: readonly string[]): string {
      let bag = bags.get(key);
      if (bag === undefined || bag.length === 0) {
        bag = shuffled(lines);
        // The bag is consumed from the end; keep the last-shown line away from it.
        const tail = bag[bag.length - 1];
        if (bag.length > 1 && tail === lastText) {
          const head = bag[0];
          if (head !== undefined) {
            bag[0] = tail;
            bag[bag.length - 1] = head;
          }
        }
        bags.set(key, bag);
      }
      const text = bag.pop() ?? lines[0] ?? '';
      lastText = text;
      return text;
    },
  };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export type BoardInfo = {
  /** Cells that carry a numbered node (including the decoy). */
  checkpointCells: readonly number[];
  /** The wire as it starts: normally just the IN cell. */
  initialPath: readonly number[];
  /** True when the player already solved this board (reload after a solve). */
  completed: boolean;
};

export type IntercomEngineOptions = {
  now?: () => number;
  random?: Random;
};

type Pending = { trigger: LiveTrigger; at: number };

export type IntercomEngine = {
  /** Current line. The same object until the line changes (safe for useSyncExternalStore). */
  current: () => IntercomMessage;
  subscribe: (listener: () => void) => () => void;
  /** A new or reloaded board. Shows BOOT, or the RELOAD victory line if already solved. */
  newBoard: (board: BoardInfo) => void;
  /** Call after every wire change (step, drag, undo, rewind, clear). */
  observePath: (path: readonly number[]) => void;
  /** Any interaction without a wire change (e.g. bumping a breaker, returning to the tab). */
  activity: () => void;
  /** The server rejected the route. */
  invalidRoute: () => void;
  /** Verified solve. `elapsedMs` null (or source 'reload') uses the RELOAD pool. */
  solved: (elapsedMs: number | null, source: 'submit' | 'reload') => void;
  /** Advances timers: idle detection and deferred lines. Call about every 500 ms. */
  tick: () => void;
};

export function createIntercomEngine(options: IntercomEngineOptions = {}): IntercomEngine {
  const now = options.now ?? (() => Date.now());
  const picker = createLinePicker(options.random);
  const listeners = new Set<() => void>();

  let nextId = 1;
  let message: IntercomMessage = {
    id: nextId++,
    trigger: 'BOOT',
    variant: null,
    hint: false,
    text: picker.pick('BOOT', INTERCOM_LINES.BOOT),
  };
  let lastShownAt = now();
  let holdUntil = 0;
  let pending: Pending | null = null;

  let checkpointCells = new Set<number>();
  let prevLength = 1;
  let lastChangeAt = now();
  let idleLevel = 0;
  let undoStreak = 0;
  let firstMoveArmed = true;
  let halfArmed = true;
  let nodesArmed = true;
  let done = false;
  /** Per-board count of each hint-capable trigger, to decide joke vs hint. */
  const occurrences = new Map<HintTrigger, number>();

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  const show = (trigger: IntercomTrigger, variant: SolveVariant | null, text: string, hint = false): void => {
    message = { id: nextId++, trigger, variant, hint, text };
    lastShownAt = now();
    emit();
  };

  const isHintTrigger = (trigger: LiveTrigger): trigger is HintTrigger =>
    (HINT_TRIGGERS as readonly string[]).includes(trigger);

  const showLive = (trigger: LiveTrigger): void => {
    if (isHintTrigger(trigger)) {
      const occurrence = (occurrences.get(trigger) ?? 0) + 1;
      occurrences.set(trigger, occurrence);
      if (usesHint(trigger, occurrence)) {
        show(trigger, null, picker.pick(`${trigger}:HINT`, INTERCOM_HINTS[trigger]), true);
        return;
      }
    }
    show(trigger, null, picker.pick(trigger, INTERCOM_LINES[trigger]));
  };

  const canShowLowPriority = (t: number): boolean => t - lastShownAt >= INTERCOM_TIMING.cooldownMs && t >= holdUntil;

  /** Low-priority request: shows now, or waits out the cooldown. */
  const request = (trigger: LiveTrigger): void => {
    if (done) return;
    const t = now();
    if (canShowLowPriority(t)) {
      pending = null;
      showLive(trigger);
    } else {
      pending = { trigger, at: t };
    }
  };

  const resetIdle = (): void => {
    lastChangeAt = now();
    idleLevel = 0;
  };

  const nodeHits = (path: readonly number[]): number => {
    let hits = 0;
    for (const cell of new Set(path)) if (checkpointCells.has(cell)) hits += 1;
    return hits;
  };

  return {
    current: () => message,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    newBoard(board) {
      checkpointCells = new Set(board.checkpointCells);
      prevLength = Math.max(1, board.initialPath.length);
      firstMoveArmed = true;
      halfArmed = true;
      nodesArmed = true;
      undoStreak = 0;
      pending = null;
      holdUntil = 0;
      resetIdle();
      occurrences.clear();
      done = board.completed;
      if (board.completed) show('SOLVED', 'RELOAD', picker.pick('SOLVED:RELOAD', SOLVED_LINES.RELOAD));
      else showLive('BOOT');
    },

    observePath(path) {
      if (done) return;
      const length = path.length;
      const previous = prevLength;
      prevLength = length;
      if (length === previous) return;
      resetIdle();

      if (length < previous) {
        const dropped = previous - length;
        const cleared = length <= 1 && previous >= 3;
        undoStreak = dropped === 1 ? undoStreak + 1 : 0;
        if (length <= 1) firstMoveArmed = true;
        if (length < PROGRESS_HALF_CELLS - 6) halfArmed = true;
        if (nodeHits(path) < PROGRESS_NODE_HITS - 1) nodesArmed = true;
        if (cleared || dropped >= BACKTRACK_DROP || undoStreak >= BACKTRACK_STREAK) {
          undoStreak = 0;
          request('BACKTRACK');
        }
        return;
      }

      undoStreak = 0;
      if (firstMoveArmed && previous <= 1 && length >= 2) {
        firstMoveArmed = false;
        request('FIRST_MOVE');
        return;
      }
      if (halfArmed && length >= PROGRESS_HALF_CELLS) {
        halfArmed = false;
        nodesArmed = false;
        request('PROGRESS');
        return;
      }
      if (nodesArmed && nodeHits(path) >= PROGRESS_NODE_HITS) {
        nodesArmed = false;
        request('PROGRESS');
      }
    },

    activity() {
      if (!done) resetIdle();
    },

    invalidRoute() {
      if (done) return;
      pending = null;
      resetIdle();
      showLive('INVALID_ROUTE');
      holdUntil = now() + INTERCOM_TIMING.alertHoldMs;
    },

    solved(elapsedMs, source) {
      if (done) return;
      done = true;
      pending = null;
      const variant = source === 'reload' ? 'RELOAD' : solveVariant(elapsedMs);
      show('SOLVED', variant, picker.pick(`SOLVED:${variant}`, SOLVED_LINES[variant]));
    },

    tick() {
      if (done) return;
      const t = now();
      if (pending !== null) {
        if (t - pending.at > INTERCOM_TIMING.pendingTtlMs) pending = null;
        else if (canShowLowPriority(t)) {
          const { trigger } = pending;
          pending = null;
          showLive(trigger);
          return;
        }
      }
      const idleFor = t - lastChangeAt;
      if (idleLevel < 2 && idleFor >= INTERCOM_TIMING.deepStuckMs) {
        idleLevel = 2;
        request('DEEPLY_STUCK');
      } else if (idleLevel < 1 && idleFor >= INTERCOM_TIMING.idleMs) {
        idleLevel = 1;
        request('IDLE_STUCK');
      }
    },
  };
}
