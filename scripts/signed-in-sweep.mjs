// CVL-480 item 2 (owner grill Q9): a SIGNED-IN read of every stats route and every SEO room read on a deploy, before
// production. The 2026-10-17 /seo/* outage (a module missing from the hand-kept staging list) answered 500 only to a
// signed-in caller: an anonymous probe saw the 401 it always sees. The list of paths is the code's own, never typed:
// the stats door's ROUTES table, and every read the SEO room asks for by name (useRoomRead('<name>')).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Not reads: the room's one write (a POST) and the crawl's live stream (it never ends). Everything else is a GET. */
const NOT_READS = new Set(['action', 'crawl/stream']);

/**
 * Every SEO read the dashboard makes when its screens open: the room's reads by name (useRoomRead('<name>'),
 * useSeoJson('<section>')) and the
 * screens' own literal fetch('/seo/<path>') — a path can have two parts (audit/rows). The SEO server's own GET table is
 * NOT the source: some of its GETs poll a vendor or run a paid check on the owner's press, which a sweep must not do.
 */
export function seoReads(seoDir) {
  const names = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.jsx?$/.test(name)) {
        const src = readFileSync(full, 'utf8');
        for (const m of src.matchAll(/useRoomRead\(\s*'([a-z0-9-]+)'/g)) names.add(m[1]);
        for (const m of src.matchAll(/useSeoJson\(\s*'([a-z0-9-]+(?:\/[a-z0-9-]+)*)'/g)) names.add(m[1]);
        for (const m of src.matchAll(/fetch\(\s*['`]\/seo\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/g)) names.add(m[1]);
      }
    }
  };
  walk(seoDir);
  return [...names].filter((n) => !NOT_READS.has(n)).sort();
}

/**
 * The deploy's own auth project signs the QA account in (password grant): staging runs its OWN Supabase project, so a
 * production sign-in is refused there by design (its JWKS does not hold the production key).
 */
export async function signIn({ supabaseUrl, anonKey, email, password, fetch = globalThis.fetch }) {
  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.access_token) throw new Error(`sign-in failed: ${res.status}`);
  return body.access_token;
}

/**
 * GET each path as the signed-in account (its token as the account cookie, as the app's own sign-in sets it). A 5xx
 * (or no answer) is a failure; a 4xx is not: a read that needs a parameter it was not given says so with a 400, which
 * is the route working. `bypass` is the deploy's protection bypass, when it has one.
 */
export async function sweep({ host, token, bypass = null, stats, seo, fetch = globalThis.fetch }) {
  const headers = { cookie: `__Host-cvl_account=${token}`, origin: host, ...(bypass ? { 'x-vercel-protection-bypass': bypass } : {}) };
  const get = (p) => fetch(`${host}${p}`, { headers, redirect: 'manual' });
  const ws = await get('/api/stats/workspaces').then((r) => r.json()).then((b) => b?.workspaces?.[0]?.id ?? b?.[0]?.id ?? null).catch(() => null);
  if (!ws) throw new Error('signed in, but /api/stats/workspaces named no workspace');
  const paths = [...stats.map((p) => `/api/stats${p}`), ...seo.map((n) => `/api/seo/${n}`)];
  const failures = [];
  for (const p of paths) {
    const status = await get(`${p}?ws=${encodeURIComponent(ws)}`).then((r) => r.status).catch(() => 0);
    if (status === 0 || status >= 500) failures.push({ path: `${p}?ws=<ws>`, status });
  }
  return { checked: paths.length, failures };
}

/**
 * verify-deploy's `--signed-in` pass: the account from the environment (CVL_SWEEP_SUPABASE_URL, CVL_SWEEP_ANON_KEY,
 * CVL_SWEEP_EMAIL, CVL_SWEEP_PASSWORD; CVL_SWEEP_BYPASS behind Vercel protection), every stats and SEO read, one line
 * per failure. Answers how many required failures it found: a missing variable or a failed sign-in counts as one.
 */
export async function runSignedIn({ base, env, stats, seo, log = console.log, fetch = globalThis.fetch }) {
  const missing = ['CVL_SWEEP_SUPABASE_URL', 'CVL_SWEEP_ANON_KEY', 'CVL_SWEEP_EMAIL', 'CVL_SWEEP_PASSWORD'].filter((k) => !env[k]);
  if (missing.length) {
    log(`FAIL  signed-in sweep: ${missing.join(', ')} not set`);
    return 1;
  }
  try {
    const token = await signIn({ supabaseUrl: env.CVL_SWEEP_SUPABASE_URL, anonKey: env.CVL_SWEEP_ANON_KEY, email: env.CVL_SWEEP_EMAIL, password: env.CVL_SWEEP_PASSWORD, fetch });
    const out = await sweep({ host: base, token, bypass: env.CVL_SWEEP_BYPASS || null, stats, seo, fetch });
    for (const f of out.failures) log(`FAIL  signed-in ${f.path} -> ${f.status}`);
    log(`signed-in sweep — ${out.checked - out.failures.length}/${out.checked} reads answered without a server error`);
    return out.failures.length;
  } catch (error) {
    log(`FAIL  signed-in sweep: ${error?.message ?? error}`);
    return 1;
  }
}

/**
 * verify-deploy's `--signed-in` pass from this checkout: every stats read (the door's ROUTES + DIRECT_PATHS) and every
 * SEO screen read, signed in with the account in `env`. The stats module reads a DB password at import; nothing here
 * connects, so a stand-in is enough.
 */
export async function runFromRepo({ base, env = process.env, log, fetch }) {
  process.env.CONVERTLYFT_DB_PASSWORD ??= 'not-used';
  const { ROUTES, DIRECT_PATHS } = await import('../apps/web/server.mjs');
  const seo = seoReads(fileURLToPath(new URL('../apps/web/src/dashboard/seo', import.meta.url)));
  return runSignedIn({ base, env, stats: [...Object.keys(ROUTES), ...DIRECT_PATHS], seo, log, fetch });
}
