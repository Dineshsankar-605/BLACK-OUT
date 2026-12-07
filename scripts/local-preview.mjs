#!/usr/bin/env node
/**
 * BLACKOUT local preview (DEV ONLY, never shipped to Reddit).
 *
 * Serves the built client (dist/client) and the REAL /api routes
 * (src/server/routes/api.ts, loaded through Vite SSR) backed by an
 * in-memory Redis and a fake logged-in user, so the game can be played in a
 * desktop or phone browser without Reddit.
 *
 *   npm run preview:local                 (builds, then serves on http://localhost:3000)
 *   npm run preview:local -- --seed-city  (any option below can follow the --)
 *   node scripts/local-preview.mjs [--seed-city[=N]] [--anon] [--port=N] [--help]
 *
 * Every /api/* request the client makes (state, start, submit, saboteur) goes
 * through the same Hono router Reddit runs, so leaderboard, yesterday's report,
 * city stages and the saboteur flow behave exactly as in production.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { Hono } from 'hono';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist', 'client');
const HOST = '0.0.0.0';

const LOCAL_USER = { userId: 't2_local_dev', username: 'local_operator' };

// ---------------------------------------------------------------- CLI

const args = process.argv.slice(2);

function flagValue(name) {
  for (const a of args) {
    if (a === `--${name}`) return '';
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return undefined;
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`BLACKOUT local preview

Usage: node scripts/local-preview.mjs [options]

  --seed-city[=N]  Seed N solvers today (default 5), yesterday's report, and
                   make local_operator yesterday's #1 champion.
  --anon           Start logged out (see the unauthenticated view).
  --port=N         Port to listen on (default 3000).

Pages:
  /  and  /game                 control room (game.html)
  /splash                       feed card (splash.html)
  --help           Show this help.

Dev endpoints (open in the browser, add &go=game or &go=splash to jump back):
  /dev                          menu
  /dev/status                   current dev state + live /api/state summary
  /dev/seed?solvers=N&yesterday=0|1&champion=0|1&yesterdaySolvers=M
  /dev/reset                    empty city (CITY OFFLINE)
  /dev/login?as=user|anon
  /dev/time?plusMinutes=N | plusHours=N | set=ISO | reset=1
  /dev/autosolve?seconds=N      solve today's puzzle as the local user
`);
  process.exit(0);
}

const portArg = flagValue('port');
const PORT = portArg === undefined || portArg === '' ? 3000 : Number.parseInt(portArg, 10);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Invalid --port value: ${portArg}`);
  process.exit(1);
}

const seedArg = flagValue('seed-city');
const SEED_CITY_ON_START = seedArg !== undefined;
const SEED_CITY_COUNT = seedArg === undefined || seedArg === '' ? 5 : Number.parseInt(seedArg, 10);
if (!Number.isInteger(SEED_CITY_COUNT) || SEED_CITY_COUNT < 0 || SEED_CITY_COUNT > 500) {
  console.error(`Invalid --seed-city value: ${seedArg} (use 0..500)`);
  process.exit(1);
}

if (!fs.existsSync(path.join(DIST, 'game.html'))) {
  console.error('dist/client/game.html not found. Run `npm run build` first.');
  process.exit(1);
}

// ---------------------------------------------------------------- in-memory Redis

function createMemoryRedis() {
  const strings = new Map();
  const hashes = new Map();
  const zsets = new Map();

  const hashOf = (key) => {
    let h = hashes.get(key);
    if (h === undefined) {
      h = new Map();
      hashes.set(key, h);
    }
    return h;
  };

  const sortedMembers = (key) => {
    const z = zsets.get(key);
    if (z === undefined) return [];
    return [...z.entries()]
      .map(([member, score]) => ({ member, score }))
      .sort((a, b) => a.score - b.score || (a.member < b.member ? -1 : a.member > b.member ? 1 : 0));
  };

  return {
    async get(key) {
      return strings.get(key);
    },
    async hGet(key, field) {
      return hashes.get(key)?.get(field);
    },
    async hSetNX(key, field, value) {
      const h = hashOf(key);
      if (h.has(field)) return 0;
      h.set(field, value);
      return 1;
    },
    async hMGet(key, fields) {
      const h = hashes.get(key);
      return fields.map((f) => h?.get(f) ?? null);
    },
    async zAdd(key, ...members) {
      let z = zsets.get(key);
      if (z === undefined) {
        z = new Map();
        zsets.set(key, z);
      }
      let added = 0;
      for (const { member, score } of members) {
        if (!z.has(member)) added += 1;
        z.set(member, score);
      }
      return added;
    },
    async zRange(key, start, stop, options) {
      const all = sortedMembers(key);
      if (options?.reverse) all.reverse();
      const n = all.length;
      let s = Number(start);
      let e = Number(stop);
      if (s < 0) s = Math.max(n + s, 0);
      if (e < 0) e = n + e;
      if (n === 0 || s > e || s >= n) return [];
      return all.slice(s, Math.min(e, n - 1) + 1);
    },
    async zRank(key, member) {
      const idx = sortedMembers(key).findIndex((m) => m.member === member);
      return idx === -1 ? undefined : idx;
    },
    async zScore(key, member) {
      return zsets.get(key)?.get(member);
    },
    async zCard(key) {
      return zsets.get(key)?.size ?? 0;
    },
    async incrBy(key, value) {
      const next = (Number.parseInt(strings.get(key) ?? '0', 10) || 0) + value;
      strings.set(key, String(next));
      return next;
    },
    async expire() {
      // Retention is irrelevant for a throw-away dev store.
    },
    clear() {
      strings.clear();
      hashes.clear();
      zsets.clear();
    },
    size() {
      return { strings: strings.size, hashes: hashes.size, zsets: zsets.size };
    },
  };
}

// ---------------------------------------------------------------- dev state

const dev = {
  authenticated: !args.includes('--anon'),
  offsetMs: 0,
};

const redis = createMemoryRedis();
const now = () => Date.now() + dev.offsetMs;

// ---------------------------------------------------------------- load the real API via Vite

const vite = await createViteServer({
  root: ROOT,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  cacheDir: path.join(os.tmpdir(), 'blackout-local-preview-vite'),
  server: { middlewareMode: true, hmr: false, watch: null },
});

async function loadModule(id) {
  if (typeof vite.ssrLoadModule === 'function') return vite.ssrLoadModule(id);
  throw new Error('This Vite version has no ssrLoadModule.');
}

let createApi;
let keys;
let time;
let puzzleLib;
try {
  ({ createApi } = await loadModule('/src/server/routes/api.ts'));
  keys = await loadModule('/src/server/core/keys.ts');
  time = await loadModule('/src/server/core/time.ts');
  puzzleLib = await loadModule('/src/shared/puzzle/index.ts');
} catch (error) {
  console.error('Failed to load the server code through Vite:');
  console.error(error);
  await vite.close();
  process.exit(1);
}

const api = createApi({
  redis,
  now,
  getUserId: () => (dev.authenticated ? LOCAL_USER.userId : undefined),
  getUsername: async () => (dev.authenticated ? LOCAL_USER.username : undefined),
});
const app = new Hono().route('/api', api);

// ---------------------------------------------------------------- seeding

const pad2 = (n) => String(n).padStart(2, '0');

async function writeCompletion(utcDate, userId, username, elapsedMs) {
  const completedAtMs = time.startOfUtcDayMs(utcDate) + 12 * 3_600_000 + elapsedMs;
  const startedAtMs = completedAtMs - elapsedMs;
  await redis.hSetNX(keys.startsKey(utcDate), userId, String(startedAtMs));
  await redis.hSetNX(
    keys.completionsKey(utcDate),
    userId,
    JSON.stringify({ startedAtMs, completedAtMs, elapsedMs, username })
  );
  await redis.zAdd(keys.leaderboardKey(utcDate), { member: userId, score: elapsedMs });
}

async function seed({ solvers, yesterday, champion, yesterdaySolvers }) {
  redis.clear();
  const today = time.toUtcDateString(now());
  const prev = time.getPreviousUtcDate(today);

  // Today: realistic spread from about 0:47 to several minutes, with a few slow solves.
  for (let i = 1; i <= solvers; i += 1) {
    const elapsedMs = Math.round(41_000 + i * 6_500 + (i % 3) * 700 + (i % 7 === 0 ? 150_000 : 0));
    await writeCompletion(today, `t2_seed_${pad2(i)}`, `seed_operator_${pad2(i)}`, elapsedMs);
  }

  if (yesterday) {
    // Yesterday: #1 at 38.4s, everyone else slower. Count drives today's city goals.
    const others = Math.max(0, yesterdaySolvers - 1);
    if (champion) {
      await writeCompletion(prev, LOCAL_USER.userId, LOCAL_USER.username, 38_400);
    } else {
      await writeCompletion(prev, 't2_night_shift', 'night_shift_01', 38_400);
    }
    for (let i = 1; i <= others; i += 1) {
      await writeCompletion(
        prev,
        `t2_prev_${pad2(i)}`,
        `prev_operator_${pad2(i)}`,
        Math.round(52_000 + i * 4_900 + (i % 5 === 0 ? 90_000 : 0))
      );
    }
  }
}

// ---------------------------------------------------------------- HTTP helpers

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendText(res, status, text) {
  send(res, status, text, { 'Content-Type': 'text/plain; charset=utf-8' });
}

function sendHtml(res, status, html) {
  send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8' });
}

function redirect(res, location) {
  send(res, 302, '', { Location: location });
}

/** Clean page URLs. The .html files stay reachable directly too. */
const PAGE_ROUTES = {
  '/': '/game.html',
  '/game': '/game.html',
  '/splash': '/splash.html',
};

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad request');
    return;
  }
  if (decoded.includes('\0')) {
    sendText(res, 400, 'Bad request');
    return;
  }
  const target = path.resolve(DIST, '.' + path.sep + decoded.replace(/^[/\\]+/, ''));
  const rel = path.relative(DIST, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }
  if (!stat.isFile()) {
    sendText(res, 404, 'Not found');
    return;
  }
  const type = MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(target).pipe(res);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1_000_000) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleApi(req, res, url) {
  const started = Date.now();
  const init = { method: req.method, headers: {} };
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') init.headers[k] = v;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = await readBody(req);
  }
  const response = await app.fetch(new Request(url, init));
  const body = Buffer.from(await response.arrayBuffer());
  const headers = { 'Cache-Control': 'no-store' };
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  delete headers['content-length'];
  res.writeHead(response.status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  console.log(`  ${req.method} ${url.pathname} -> ${response.status} (${Date.now() - started}ms)`);
}

async function apiFetch(method, pathname, body) {
  const init = { method, headers: { 'content-type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await app.fetch(new Request(`http://localhost${pathname}`, init));
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json };
}

// ---------------------------------------------------------------- dev endpoints

function intParam(params, name, fallback, min, max) {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function boolParam(params, name, fallback) {
  const raw = params.get(name);
  if (raw === null) return fallback;
  return raw === '1' || raw === 'true';
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function devMenuHtml(message) {
  const links = [
    ['/dev/seed?solvers=0&yesterday=0', 'Empty city: 0 solvers (CITY OFFLINE)'],
    ['/dev/seed?solvers=1&yesterday=0', 'City stage 1: 1 solver'],
    ['/dev/seed?solvers=5&yesterday=1&champion=1', 'City stage 2/3: 5 solvers + report + you are champion'],
    ['/dev/seed?solvers=15&yesterday=1&champion=1', 'City stage 4: 15 solvers + report + champion'],
    ['/dev/seed?solvers=5&yesterday=1&champion=0', '5 solvers + report, you are NOT champion'],
    ['/dev/reset', 'Reset everything (empty)'],
    ['/dev/login?as=user', 'Log in as local_operator'],
    ['/dev/login?as=anon', 'Log out (anonymous view)'],
    ['/dev/autosolve?seconds=35', 'Auto-solve in 35s (fast, rank 1 / sub-minute)'],
    ['/dev/autosolve?seconds=90', 'Auto-solve in 90s (near average)'],
    ['/dev/autosolve?seconds=420', 'Auto-solve in 420s (marathon roast)'],
    ['/dev/seed?solvers=20&yesterday=1&champion=1&yesterdaySolvers=50', 'City goals scaled from 50 solvers yesterday (4/18/40)'],
    ['/dev/time?plusMinutes=-10', 'Clock: 10 min back'],
    ['/dev/time?plusHours=23&plusMinutes=56', 'Clock: jump near midnight (Saboteur cutoff)'],
    ['/dev/time?reset=1', 'Clock: back to real time'],
    ['/dev/status', 'Status (JSON)'],
    ['/game', 'Open game (control room)'],
    ['/splash', 'Open splash'],
  ];
  const items = links.map(([href, label]) => `<li><a href="${esc(href)}">${esc(label)}</a></li>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BLACKOUT dev</title>
<style>body{font:16px system-ui;background:#0b0f14;color:#cfe;padding:16px;max-width:640px;margin:auto}
a{color:#7ef;display:block;padding:10px 0}li{list-style:none;border-bottom:1px solid #234}
.m{background:#123;padding:8px;border-radius:6px;margin-bottom:12px}</style></head>
<body><h1>BLACKOUT dev</h1>${message ? `<div class="m">${esc(message)}</div>` : ''}
<p>user: ${dev.authenticated ? LOCAL_USER.username : 'ANONYMOUS'} | clock offset: ${Math.round(dev.offsetMs / 60000)} min | now: ${esc(new Date(now()).toISOString())}</p>
<ul>${items}</ul></body></html>`;
}

async function statusSummary() {
  const r = await apiFetch('GET', '/api/state');
  const s = r.json;
  const summary = { dev: { ...dev, nowIso: new Date(now()).toISOString(), user: LOCAL_USER }, redis: redis.size(), apiStatus: r.status };
  if (r.status === 200 && s && typeof s === 'object') {
    summary.state = {
      utcDate: s.utcDate,
      authenticated: s.authenticated,
      username: s.username,
      player: s.player,
      city: s.city,
      averageElapsedMs: s.averageElapsedMs,
      solveCallout: s.solveCallout,
      yesterday: s.yesterdayReport?.hasData
        ? {
            totalSolvers: s.yesterdayReport.totalSolvers,
            averageElapsedMs: s.yesterdayReport.averageElapsedMs,
            champion: s.yesterdayReport.champion,
            decoyReveal: s.yesterdayReport.decoyReveal,
          }
        : null,
      yesterdayHasData: s.yesterdayReport?.hasData,
      saboteur: s.saboteur
        ? {
            status: s.saboteur.status,
            isCurrentUserChampion: s.saboteur.isCurrentUserChampion,
            championUsername: s.saboteur.championUsername,
            options: s.saboteur.options?.length,
            cutoffAt: new Date(s.saboteur.cutoffAtMs).toISOString(),
          }
        : undefined,
    };
  } else {
    summary.body = s;
  }
  return summary;
}

async function handleDev(req, res, url) {
  const p = url.searchParams;
  const sub = url.pathname.replace(/\/+$/, '');
  const go = p.get('go');
  const finish = (message) => {
    if (go === 'game') return redirect(res, '/game');
    if (go === 'splash') return redirect(res, '/splash');
    console.log(`  dev: ${message}`);
    return sendHtml(res, 200, devMenuHtml(message));
  };

  if (sub === '/dev') return sendHtml(res, 200, devMenuHtml());

  if (sub === '/dev/status') {
    return send(res, 200, JSON.stringify(await statusSummary(), null, 2), {
      'Content-Type': 'application/json; charset=utf-8',
    });
  }

  if (sub === '/dev/seed') {
    const solvers = intParam(p, 'solvers', 5, 0, 500);
    const yesterday = boolParam(p, 'yesterday', true);
    const champion = boolParam(p, 'champion', true);
    const yesterdaySolvers = intParam(p, 'yesterdaySolvers', 8, 1, 2000);
    await seed({ solvers, yesterday, champion, yesterdaySolvers });
    return finish(
      `Seeded: solvers=${solvers}, yesterday=${yesterday ? yesterdaySolvers : 0}, champion=${champion ? 1 : 0}`
    );
  }

  if (sub === '/dev/reset') {
    redis.clear();
    dev.offsetMs = 0;
    dev.authenticated = true;
    return finish('Reset: empty city, real clock, logged in.');
  }

  if (sub === '/dev/login') {
    dev.authenticated = p.get('as') !== 'anon';
    return finish(dev.authenticated ? 'Logged in as local_operator.' : 'Logged out (anonymous).');
  }

  if (sub === '/dev/time') {
    if (p.get('reset') === '1') {
      dev.offsetMs = 0;
    } else if (p.has('set')) {
      const target = Date.parse(p.get('set') ?? '');
      if (!Number.isFinite(target)) return sendText(res, 400, 'set must be an ISO date, e.g. 2026-12-06T23:56:00Z');
      dev.offsetMs = target - Date.now();
    } else {
      const minutes = intParam(p, 'plusMinutes', 0, -10_000_000, 10_000_000);
      const hours = intParam(p, 'plusHours', 0, -1_000_000, 1_000_000);
      dev.offsetMs += (minutes + hours * 60) * 60_000;
    }
    return finish(`Dev clock is now ${new Date(now()).toISOString()}`);
  }

  if (sub === '/dev/autosolve') {
    if (!dev.authenticated) return sendText(res, 400, 'Log in first: /dev/login?as=user');
    const seconds = intParam(p, 'seconds', 47, 1, 3600);
    const nowMs = now();
    const utcDate = time.toUtcDateString(nowMs);
    const banked = puzzleLib.getPuzzleForUtcDate(utcDate);
    const solved = puzzleLib.solvePuzzle(banked.basePuzzle);
    const route = solved.solutions[0];
    if (route === undefined) return sendText(res, 500, 'Solver found no route for today.');
    await redis.hSetNX(keys.startsKey(utcDate), LOCAL_USER.userId, String(nowMs - seconds * 1000));
    const r = await apiFetch('POST', '/api/submit', { path: route });
    if (r.status !== 200) {
      return send(res, r.status, JSON.stringify(r.json, null, 2), {
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    return finish(`Auto-solved today as local_operator: ${JSON.stringify(r.json.status)} in ${r.json.elapsedMs} ms. [${r.json.solveCallout.badge}] ${r.json.solveCallout.line}`);
  }

  return sendText(res, 404, 'Unknown dev endpoint. See /dev');
}

// ---------------------------------------------------------------- server

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const { pathname } = url;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (pathname === '/dev' || pathname.startsWith('/dev/')) {
      await handleDev(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'Method not allowed');
      return;
    }
    const page = PAGE_ROUTES[pathname];
    if (page !== undefined) {
      serveStatic(req, res, page);
      return;
    }
    // A trailing slash would break the pages' relative asset URLs.
    if (pathname === '/game/' || pathname === '/splash/') {
      redirect(res, pathname.slice(0, -1) + url.search);
      return;
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    console.error('Preview server error:', error);
    if (!res.headersSent) sendText(res, 500, 'Internal preview error');
    else res.end();
  }
});

function lanAddresses() {
  const found = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) found.push(a.address);
    }
  }
  const isPrivate = (ip) =>
    ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  return found.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nShutting down...');
  server.close();
  server.closeAllConnections?.();
  await vite.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.on('error', async (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other process or use --port=N.`);
  } else {
    console.error('Server error:', error);
  }
  await vite.close();
  process.exit(1);
});

if (SEED_CITY_ON_START) {
  await seed({ solvers: SEED_CITY_COUNT, yesterday: true, champion: true, yesterdaySolvers: 8 });
}

server.listen(PORT, HOST, () => {
  const lan = lanAddresses();
  console.log('');
  console.log('BLACKOUT local preview (dev only, in-memory data, fake login)');
  console.log('');
  console.log(`  Game:      http://localhost:${PORT}/game`);
  console.log(`  Splash:    http://localhost:${PORT}/splash`);
  console.log(`  Dev menu:  http://localhost:${PORT}/dev`);
  if (lan.length === 0) {
    console.log('  Phone:     no LAN IPv4 address found (are you on Wi-Fi?)');
  } else {
    for (const ip of lan) console.log(`  Phone:     http://${ip}:${PORT}`);
  }
  console.log('');
  console.log(`  User:      ${dev.authenticated ? `${LOCAL_USER.username} (${LOCAL_USER.userId})` : 'ANONYMOUS'}`);
  console.log(
    SEED_CITY_ON_START
      ? `  Data:      seeded city (${SEED_CITY_COUNT} solvers today, yesterday's report, you are champion)`
      : '  Data:      empty city (CITY OFFLINE). Use /dev or --seed-city'
  );
  console.log('');
  console.log('  API:       /api/state  /api/start  /api/submit  /api/saboteur (real server routes, in-memory Redis)');
  console.log('  Scenarios: /dev/seed?solvers=N  /dev/reset  /dev/login?as=anon  /dev/time?plusHours=N  /dev/autosolve');
  console.log('  Note:      the splash "expand" button only works inside Reddit; open /game directly.');
  console.log('  Phone not connecting? Allow Node.js through Windows Firewall (Private networks),');
  console.log('  and keep the phone on the same Wi-Fi. Press Ctrl+C to stop.');
  console.log('');
});
