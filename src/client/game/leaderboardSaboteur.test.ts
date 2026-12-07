import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LeaderboardEntry, SaboteurState } from '../../shared/gameApi';
import type { SaboteurOption } from '../../shared/puzzle';
import { selectSaboteurCandidate } from '../api/client';
import { LeaderboardPanel } from '../components/LeaderboardPanel';
import { SaboteurPanel } from '../components/SaboteurPanel';

const noop = (): void => undefined;

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

const entry = (rank: number, username: string, elapsedMs: number, isCurrentUser = false): LeaderboardEntry => ({
  rank,
  username,
  elapsedMs,
  isCurrentUser,
});

function rows(html: string): string[][] {
  const body = html.split('<tbody>')[1] ?? '';
  return [...body.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) =>
    [...(m[1] ?? '').matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => (c[1] ?? '').replace(/<[^>]+>/g, '').replace(/<!-- -->/g, ''))
  );
}

describe('LeaderboardPanel states', () => {
  it('empty: invites the first solver, no table', () => {
    const html = renderToStaticMarkup(createElement(LeaderboardPanel, { leaderboard: [], totalSolvers: 0, player: null }));
    expect(html).toContain('NO VERIFIED SOLVERS YET. THE BOARD IS YOURS.');
    expect(html).not.toContain('<table');
    expect(html).toContain('0 VERIFIED SOLVERS TODAY');
  });

  it('single player: one highlighted row with the (YOU) tag and mm:ss.t time', () => {
    const html = renderToStaticMarkup(
      createElement(LeaderboardPanel, {
        leaderboard: [entry(1, 'local_operator', 35_000, true)],
        totalSolvers: 1,
        player: { startedAtMs: 1, completed: true, elapsedMs: 35_000, completedAtMs: 2, rank: 1 },
      })
    );
    expect(rows(html)).toEqual([['1', 'u/local_operator (YOU)', '00:35.0']]);
    expect((html.match(/ranks-row--me/g) ?? []).length).toBe(1);
    expect(html).not.toContain('ranks-row--own');
  });

  it('multi player: keeps server rank order, highlights only the viewer, formats long times', () => {
    const board = [entry(1, 'a', 38_400), entry(2, 'local_operator', 61_234, true), entry(3, 'c', 3_725_400)];
    const html = renderToStaticMarkup(
      createElement(LeaderboardPanel, {
        leaderboard: board,
        totalSolvers: 3,
        player: { startedAtMs: 1, completed: true, elapsedMs: 61_234, completedAtMs: 2, rank: 2 },
      })
    );
    expect(rows(html)).toEqual([
      ['1', 'u/a', '00:38.4'],
      ['2', 'u/local_operator (YOU)', '01:01.2'],
      ['3', 'u/c', '62:05.4'],
    ]);
    expect((html.match(/ranks-row--me/g) ?? []).length).toBe(1);
  });

  it('viewer outside the top 25: a separate YOU row after the list', () => {
    const top = Array.from({ length: 25 }, (_, i) => entry(i + 1, `seed_operator_${i + 1}`, 40_000 + i * 1_000));
    const html = renderToStaticMarkup(
      createElement(LeaderboardPanel, {
        leaderboard: top,
        totalSolvers: 31,
        player: { startedAtMs: 1, completed: true, elapsedMs: 600_000, completedAtMs: 2, rank: 31 },
      })
    );
    const table = rows(html);
    expect(table).toHaveLength(26);
    expect(table.slice(0, 25).map((r) => r[0])).toEqual(Array.from({ length: 25 }, (_, i) => String(i + 1)));
    expect(table[25]).toEqual(['31', 'YOU', '10:00.0']);
    expect(html).toContain('ranks-row--own');
    expect(html).toContain('31 VERIFIED SOLVERS TODAY');
  });

  it('an unsolved viewer outside the list gets no extra row', () => {
    const html = renderToStaticMarkup(
      createElement(LeaderboardPanel, {
        leaderboard: [entry(1, 'a', 38_400)],
        totalSolvers: 1,
        player: { startedAtMs: 1, completed: false, elapsedMs: null, completedAtMs: null, rank: null },
      })
    );
    expect(rows(html)).toHaveLength(1);
    expect(html).not.toContain('ranks-row--me');
  });
});

// ---------------------------------------------------------------------------
// Saboteur
// ---------------------------------------------------------------------------

const option = (n: number, cell: number): SaboteurOption => ({
  candidateId: `GRID-7-N${n}-C${cell}`,
  spoofedNumber: n,
  fakeCell: cell,
  label: `Spoof checkpoint ${n} at row 1, column ${cell + 1}`,
});
const OPTIONS = [option(1, 2), option(2, 3), option(3, 4)];

const base: SaboteurState = {
  previousUtcDate: '2026-12-06',
  targetUtcDate: '2026-12-08',
  championUsername: 'local_operator',
  isCurrentUserChampion: true,
  status: 'OPEN',
  cutoffAtMs: Date.UTC(2026, 11, 7, 23, 55),
  canSelect: true,
  selectedCandidateId: null,
  options: OPTIONS,
};

const panel = (saboteur: SaboteurState, extra: { busy?: boolean; error?: string | null } = {}): string =>
  renderToStaticMarkup(
    createElement(SaboteurPanel, {
      saboteur,
      nowMs: Date.UTC(2026, 11, 7, 22),
      busy: extra.busy ?? false,
      error: extra.error ?? null,
      onSelect: noop,
    })
  );

describe('SaboteurPanel states', () => {
  it('champion, window open: 3 enabled SELECT buttons and a live countdown', () => {
    const html = panel(base);
    expect((html.match(/<li class="option"/g) ?? []).length).toBe(3);
    expect((html.match(/<button type="button" class="btn btn--ghost">SELECT<\/button>/g) ?? []).length).toBe(3);
    expect(html).toContain('SELECTION OPEN');
    expect(html).toContain('01:55:00');
    expect(html).toContain('YOU ARE THE CHAMPION');
  });

  it('champion while a pick is in flight: every SELECT is disabled', () => {
    const html = panel(base, { busy: true });
    expect((html.match(/disabled="">SELECT<\/button>/g) ?? []).length).toBe(3);
  });

  it('champion after locking: the chosen card says LOCKED and nothing is selectable', () => {
    const html = panel({ ...base, status: 'LOCKED', canSelect: false, selectedCandidateId: OPTIONS[1]?.candidateId ?? null });
    expect(html).toContain('FAULT LOCKED');
    expect(html).toContain('YOUR CHOICE FOR TOMORROW:');
    expect((html.match(/option--selected/g) ?? []).length).toBe(1);
    expect(html).toContain('>LOCKED</span>');
    expect(html).not.toContain('>SELECT</button>');
    expect(html).not.toContain('CONFIRM LOCK');
    expect(html).not.toContain('01:55:00');
  });

  it('non-champion: sees who is choosing, never the options', () => {
    const html = panel({ ...base, championUsername: 'night_shift_01', isCurrentUserChampion: false, canSelect: false, options: [] });
    expect(html).toContain("YESTERDAY&#x27;S CHAMPION: u/night_shift_01");
    expect(html).toContain('ONLY THEY CAN SEE THE OPTIONS');
    expect(html).not.toContain('class="option');
    expect(html).not.toContain('GRID-7');
  });

  it('a rejected pick (e.g. 403 NOT_CHAMPION) shows an inline alert without breaking the panel', () => {
    const html = panel(base, { error: "Only yesterday's champion can sabotage tomorrow's grid." });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Only yesterday&#x27;s champion');
    expect((html.match(/<li class="option"/g) ?? []).length).toBe(3);
  });

  it('expired and no-champion days explain the AUTO-SABOTEUR fallback', () => {
    const expired = panel({ ...base, status: 'EXPIRED', canSelect: false });
    expect(expired).toContain('SELECTION CLOSED');
    expect(expired).toContain('AUTO-SABOTEUR TAKES OVER TOMORROW');
    expect(expired).not.toContain('>SELECT</button>');
    const none = panel({ ...base, championUsername: null, isCurrentUserChampion: false, status: 'NO_CHAMPION', canSelect: false, options: [] });
    expect(none).toContain('NO CHAMPION YESTERDAY');
    expect(none).toContain('AUTO-SABOTEUR ARMS TOMORROW');
  });
});

describe('client.ts: saboteur replies', () => {
  const reply = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('accepts a full selection reply, including already_selected', async () => {
    for (const status of ['selected', 'already_selected']) {
      vi.stubGlobal('fetch', async () =>
        reply({ status, targetUtcDate: '2026-12-08', selectedCandidateId: 'GRID-7-N1-C2', saboteur: { ...base, status: 'LOCKED', canSelect: false } })
      );
      const result = await selectSaboteurCandidate('GRID-7-N1-C2', '2026-12-07');
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.saboteur.status).toBe('LOCKED');
    }
  });

  it('rejects a reply whose saboteur state is malformed instead of rendering it', async () => {
    for (const saboteur of [{}, { ...base, status: 'WEIRD' }, { ...base, options: null }, { ...base, canSelect: 'yes' }]) {
      vi.stubGlobal('fetch', async () => reply({ status: 'selected', targetUtcDate: 'x', selectedCandidateId: 'y', saboteur }));
      const result = await selectSaboteurCandidate('y', '2026-12-07');
      expect(result.ok, JSON.stringify(saboteur)).toBe(false);
    }
  });

  it('maps 403 NOT_CHAMPION to an api_error the panel can show', async () => {
    vi.stubGlobal('fetch', async () =>
      reply({ status: 'error', code: 'NOT_CHAMPION', message: "Only yesterday's champion can sabotage tomorrow's grid." }, 403)
    );
    const result = await selectSaboteurCandidate('x', '2026-12-07');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'api_error', status: 403, code: 'NOT_CHAMPION' });
  });
});
