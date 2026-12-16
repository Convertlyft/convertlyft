/**
 * L2 (SPEED-SCALE-BUILD) — THE LOCAL THROWAWAY STACK the CI timing harness measures.
 *
 * Owner ruling (2026-10-15): the room-switch harness runs in CI against a local copy with synthetic data —
 * no stored login, no load on production. This starts, all on 127.0.0.1:
 *   - a real Postgres 17 in a temp dir, every migration applied (local-db.ts);
 *   - the dev seed's synthetic site (scripts/seed-dev-dashboard.ts, CVL_SEED_DATABASE_URL);
 *   - the stats server (apps/web/server.mjs) and the connect service on that database;
 *   - one origin that serves the built dashboard at /app and proxies exactly what the Vite dev server
 *     proxies (apps/web/vite.config.js server.proxy), so the dashboard sees what it sees in dev.
 * Every port is free-picked per run (two CI runners share one box), and the proxy table follows them.
 * Every child runs with `childEnv` and is refused unless `assertLocalOnly` passes (preflight.mjs); HOME
 * points at an empty directory, so no credentials file is read. Then it runs `--then <command>` with
 * CVL_PERF_BASE and CVL_PERF_WS set, stops everything, deletes the database and exits with that code.
 *
 *   npx vite-node scripts/perf/local-stack.ts -- --dist apps/web/dist \
 *     --then "node scripts/perf/room-switch.mjs --all --cold --runs 5 --out perf-result.json"
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
// @ts-expect-error — the Vite config is plain JS with no types; only its server.proxy table is read.
import viteConfig from '../../apps/web/vite.config.js';
// @ts-expect-error — plain ESM: the adapter prod's staging/api functions run every archived route through.
import { serveArchivedRoute } from '../../staging/api/_lib/archive-router.mjs';
// @ts-expect-error — plain ESM: the archived /api routes, globbed from .archive/web/app/api (build-staging's table).
import { archiveRoutes } from '../archive-routes.mjs';
// @ts-expect-error — plain ESM: the SEO service. Its own `main` connects to PRODUCTION, so it is never spawned;
// the factory is called here with a pool on this run's database.
import { createSeoServer } from '../../apps/web/seo-server.mjs';
import { stackPool, startLocalDb } from './local-db';
import { LOCAL_JWT_PREFIX, assertLocalOnly, childEnv, freePort, retarget } from './preflight.mjs';

const args = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const DIST = path.resolve(arg('dist') ?? 'apps/web/dist');
const THEN = arg('then');
const VITE_NODE = path.resolve('node_modules/vite-node/vite-node.mjs');
/**
 * The synthetic owner's `__Host-cvl_account` cookie: an HS256 token signed with this run's throwaway secret,
 * the shape connect-server/lib/account.ts verifies (aud authenticated, sub, email, exp; aal2 for owner-only
 * writes). Valid for two hours, against this run's database only.
 */
function ownerCookie(secret: string, userId: string, email: string): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ aud: 'authenticated', sub: userId, email, aal: 'aal2', exp: Math.floor(Date.now() / 1000) + 7200 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/**
 * Two reads prod answers from the archived app (staging/api), which the dev proxy has no target for either.
 * The synthetic owner's true answers, fixed: a plain account (no admin view, no pause) without a second
 * factor. Labelled stubs, so a room that needs more than this fails the stack check instead of guessing.
 */
const STUBS: Record<string, unknown> = {
  '/api/account-status': { view_as: null },
  '/api/auth/mfa': { enrolled: false, aal: 'aal1', recovery_codes_left: 0 },
  // CVL-796 S7: the '/seo/flow' stub is gone. The SEO service now runs in this stack (createSeoServer below),
  // so the menu's amber dot, /seo/reports and /seo/audit-line read it for real.
};

const CONTENT: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };

async function waitFor(url: string, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`perf stack: ${url} did not come up`);
}

/** The Vite dev proxy table, as [prefix, target] longest first, on this run's ports. */
function proxyTable(stats: number, connect: number, seo: number): Array<[string, string]> {
  const proxy = (viteConfig as { server?: { proxy?: Record<string, string> } }).server?.proxy ?? {};
  return retarget(Object.entries(proxy).sort((a, b) => b[0].length - a[0].length), { 8787: stats, 8788: connect, 8789: seo });
}

/** `cookie`: the synthetic owner's session, added to every proxied request (Chrome keeps no `__Host-` cookie on http). */
function front(cookie: string, port: number, stats: number, connect: number, seo: number, archived: Map<string, string>): http.Server {
  const table = proxyTable(stats, connect, seo);
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/app' || url.pathname.startsWith('/app/')) {
      let file = path.join(DIST, url.pathname.slice('/app'.length));
      if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
      res.writeHead(200, { 'content-type': CONTENT[path.extname(file)] ?? 'application/octet-stream' });
      res.end(readFileSync(file));
      return;
    }
    if (Object.hasOwn(STUBS, url.pathname) && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-perf-stub': '1' });
      res.end(JSON.stringify(STUBS[url.pathname]));
      return;
    }
    // CVL-796 S7: an archived /api read (the analytics room's attribution and conversion paths, 404 here until
    // 4 Nov) runs in this process through the adapter prod's functions use, on this run's database.
    // ponytail: exact paths only; a `[segment]` route still 404s here, so add a matcher when a room needs one.
    const route = archived.get(url.pathname);
    if (route) {
      req.headers.cookie = `__Host-cvl_account=${cookie}`;
      void serveArchivedRoute(req, res, url.pathname, () => import(route));
      return;
    }
    const hit = table.find(([prefix]) => url.pathname === prefix || url.pathname.startsWith(prefix));
    if (!hit) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not part of the local perf stack"}');
      return;
    }
    const target = new URL(hit[1]);
    const headers = { ...req.headers, cookie: `__Host-cvl_account=${cookie}` };
    const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  }).listen(port, '127.0.0.1');
}

const children: ChildProcess[] = [];
let stopDb: (() => Promise<void>) | null = null;
const home = mkdtempSync(path.join(tmpdir(), 'cvl-perf-home-'));
async function shutdown(code: number): Promise<never> {
  for (const c of children) c.kill();
  await stopDb?.();
  rmSync(home, { recursive: true, force: true });
  process.exit(code);
}
// A cancelled CI job signals the stack: stop the servers and the database, or the next run meets them.
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { void shutdown(130); });

try {
  if (!existsSync(path.join(DIST, 'index.html'))) throw new Error(`perf stack: no build at ${DIST} (vite build --base=/app/ first)`);
  const [dbPort, statsPort, connectPort, seoPort, frontPort] = [await freePort(), await freePort(), await freePort(), await freePort(), await freePort()];
  const db = await startLocalDb(dbPort);
  stopDb = db.stop;
  const env = childEnv(process.env, {
    DASHBOARD_DATABASE_URL: db.url,
    CVL_SEED_DATABASE_URL: db.url,
    HOME: home,
    USERPROFILE: home,
    NODE_ENV: 'development',
    CVL_LOCAL_ROSTER_OWNER: '1',
    STATS_PORT: String(statsPort),
    CONNECT_PORT: String(connectPort),
    CONVERTLYFT_SESSION_SECRET: 'local-perf-synthetic-session-secret',
    SUPABASE_JWT_SECRET: `${LOCAL_JWT_PREFIX}${randomBytes(24).toString('hex')}`,
    // CVL-796 S7: as in production since the pricing v2 launch (17 Oct). Off, /connect/account answers 404
    // and the alerts room measured an error, not the account it shows.
    CVL_PRICING_V2: '1',
  });
  assertLocalOnly(env);

  const seeded = spawnSync(process.execPath, [VITE_NODE, 'scripts/seed-dev-dashboard.ts'], { env, stdio: 'inherit' });
  if (seeded.status !== 0) throw new Error('perf stack: the seed failed');
  const pool = new pg.Pool({ connectionString: db.url, max: 1 });
  const ws = (await pool.query<{ id: string }>(`select id::text from workspaces order by created_at limit 1`)).rows[0]?.id;
  const owner = (await pool.query<{ id: string; email: string }>(`select id::text, email from auth.users where email = 'owner@convertlyft.dev'`)).rows[0];
  if (!ws || !owner) throw new Error('perf stack: the seed made no workspace or owner');
  // CVL-796 S7: Site reviews went live by owner sign-off on 29 Oct (CVL-519). Off, /connect/reviews answers 404
  // and Home and Ask measured that instead of the menu they show. This run's database only.
  await pool.query(`insert into public.runtime_flags (name, enabled) values ('site_reviews', true) on conflict (name) do update set enabled = true`);
  // CVL-796 S7: a seeded workspace gets a fresh billing account with no owner (0245's trigger); sign-up then
  // attaches it to its owner, which the seed never does. Without it /connect/account answers 403
  // not_account_owner and the alerts room measured that. The owner's own account, as every signed-up one has.
  await pool.query(
    `update billing_accounts set owner_user_id = $2::uuid
      where id = (select billing_account_id from workspaces where id = $1::uuid)
        and owner_user_id is null and not exists (select 1 from billing_accounts where owner_user_id = $2::uuid)`,
    [ws, owner.id],
  );
  await pool.end();
  const cookie = ownerCookie(env.SUPABASE_JWT_SECRET!, owner.id, owner.email);

  children.push(spawn(process.execPath, ['apps/web/server.mjs'], { env, stdio: 'inherit' }));
  children.push(spawn(process.execPath, [VITE_NODE, 'apps/connect-server/server.ts'], { env, stdio: 'inherit' }));
  await waitFor(`http://127.0.0.1:${statsPort}/workspaces`);
  await waitFor(`http://127.0.0.1:${connectPort}/health`);
  // CVL-796 S7: the SEO service (8789 in dev) and the archived /api reads run in THIS process, so it gets only
  // this run's local values and is held to the same rule as every child: no production URL or secret.
  Object.assign(process.env, { DATABASE_URL: db.url, DASHBOARD_DATABASE_URL: db.url, SUPABASE_JWT_SECRET: env.SUPABASE_JWT_SECRET, CVL_PRICING_V2: '1' });
  assertLocalOnly(process.env);
  createSeoServer({ pool: stackPool(db.url, 2), env, defaultWorkspace: ws }).listen(seoPort, '127.0.0.1');
  await waitFor(`http://127.0.0.1:${seoPort}/seo/status`);
  const archived = new Map<string, string>(
    (archiveRoutes() as Array<{ pattern: string; file: string }>).filter((r) => !r.pattern.includes('[')).map((r) => [r.pattern, r.file]),
  );
  front(cookie, frontPort, statsPort, connectPort, seoPort, archived);
  const base = `http://127.0.0.1:${frontPort}`;
  console.log(`perf stack up: ${base}/app#/?ws=${ws}`);

  if (!THEN) {
    console.log('perf stack: no --then; running until stopped (Ctrl+C)');
    await new Promise(() => {});
  }
  // The measuring command is a browser pointed at the local base; it needs the job's own environment (where
  // Playwright's browsers are), and talks to nothing but 127.0.0.1.
  // Async: this process serves /app and the proxy while the command runs (a sync spawn would block it).
  const code = await new Promise<number>((resolve) => {
    spawn(THEN!, { shell: true, stdio: 'inherit', env: { ...process.env, CVL_PERF_BASE: base, CVL_PERF_WS: ws } }).on('exit', (c) => resolve(c ?? 1));
  });
  await shutdown(code);
} catch (error) {
  console.error((error as Error).message);
  await shutdown(2);
}
