#!/usr/bin/env node
/**
 * THE ROLLUP PARITY GATE (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md §4). Read-only.
 *
 *   node scripts/rollup-parity.mjs                    # every site with a rollup_state row
 *   node scripts/rollup-parity.mjs --ws=<uuid>        # one site
 *   node scripts/rollup-parity.mjs --only=today,last-7
 *   node scripts/rollup-parity.mjs --ws=<uuid> --endpoints=errors,errors-rows   # CVL-486 AC5: the Errors room and its pages only
 *
 * For each site, endpoint (/summary, /analytics, /paths, /heatmap-pages, /live's count) and
 * window (the 14 latest single days, today, yesterday, last 7/14/30/60, Since, two custom ranges,
 * the period before each, and the dateless picker), it sends ONE statement holding the raw read
 * and its rollup twin — `select (raw) raw, (rollup) roll` — so both read one snapshot, the rollup
 * taking its watermarks from rollup_state inside that statement. It prints every field path
 * where the two differ, `at` excepted.
 *
 * EXIT: 0 no difference · 1 a difference (or a site on rule versions this code does not write) ·
 * 2 it could not run (no token, no tables yet, a transport error). The gate before PR 2: zero
 * [removed when published: a note that named a real site or a private business detail]
 * one with a non-empty tail.
 *
 * TRANSPORT: the Supabase Management API query endpoint, as scripts/app-audit/q.mjs and
 * scripts/ci/parity-execute.mjs use it. Every statement is a SELECT this file builds; anything
 * else is refused before it is sent. The token is SUPABASE_ACCESS_TOKEN, or the same name in
 * ~/.ai_credentials.env. It is never printed: errors print their message and the API path only.
 */
import { argv, env } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  PARITY_ENDPOINTS, ROLLUP_EVENTS_V, ROLLUP_EVENTS_V_389, ROLLUP_SESSIONS_V, ROLLUP_SESSIONS_V_389, ROLLUP_SESSIONS_V_COUNTRY, ROLLUP_TZ, errorsParity,
  errorsRowsPages, pageDetailPath, eventsVersionOk, sessionsVersionOk, inlineParams, jsonDiff, parityCases, paritySql, parityWindows, stripVolatile,
} from '../apps/web/rollup-sql.mjs';
import { zoned } from '../apps/web/report-tz-sql.mjs';
import { credFileText } from '../apps/web/cred-file.mjs';

const REF = env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const PATH = `/v1/projects/${REF}/database/query`;
const arg = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const onlyWs = arg('ws');
const onlyWindows = arg('only')?.split(',');
// [removed when published: a note that named a real site or a private business detail]
const onlyEndpoints = arg('endpoints')?.split(',');

function token() {
  if (env.SUPABASE_ACCESS_TOKEN) return env.SUPABASE_ACCESS_TOKEN;
  // CVL-1037: through cred-file.mjs, so a test process or a child it starts never reads the file.
  const text = credFileText();
  if (text === null) return null;
  const line = text.split(/\r?\n/).find((l) => l.startsWith('SUPABASE_ACCESS_TOKEN='));
  return line ? line.slice('SUPABASE_ACCESS_TOKEN='.length).replace(/^["']|["']$/g, '') : null;
}

// CVL-1037: read in main(), never at import, so importing this file reads no credentials.
let TOKEN = null;

/** One read-only statement; its rows. */
async function query(sql) {
  if (!/^\s*(select|with)\b/i.test(sql)) throw new Error('rollup-parity: refusing a statement that is not a SELECT');
  let res;
  try {
    res = await fetch(`https://api.supabase.com${PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    });
  } catch (e) {
    throw new Error(`transport failed (${PATH}): ${e?.message ?? e}`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${PATH} answered ${res.status}: ${String(body?.message ?? '').slice(0, 300)}`);
  return body;
}

async function main() {
  TOKEN = token();
  if (!TOKEN) {
    console.error('rollup-parity: SUPABASE_ACCESS_TOKEN is not set — cannot read production.');
    return 2;
  }
  const [probe] = await query(`select to_regclass('public.rollup_state') is not null ok`);
  if (!probe?.ok) {
    console.error('rollup-parity: the rollup tables are not there yet (0212 not applied) — nothing to compare.');
    return 2;
  }
  const sites = await query(`select r.workspace_id::text ws, w.name, r.status, r.tz, r.events_v, r.sessions_v,
      to_char(r.events_wm at time zone 'Asia/Dubai', 'YYYY-MM-DD HH24:MI') wm, r.sessions_through::text sthru,
      w.report_timezone zone,
      ((w.created_at at time zone w.report_timezone)::date)::text first_day,
      ((now() at time zone w.report_timezone)::date)::text today
    from rollup_state r join workspaces w on w.id = r.workspace_id order by w.name`);
  const chosen = sites.filter((s) => !onlyWs || s.ws === onlyWs);
  if (chosen.length === 0) {
    console.error('rollup-parity: no site has a rollup_state row yet — has the writer run?');
    return 2;
  }
  let differences = 0;
  let checks = 0;
  for (const s of chosen) {
    const label = `${s.name} (${s.ws.slice(0, 8)}, ${s.status}, days in ${s.zone}, W ${s.wm ?? 'none'} Dubai, visits through ${s.sthru ?? 'none'})`;
    if (s.tz !== ROLLUP_TZ || !eventsVersionOk(s.events_v) || !sessionsVersionOk(s.sessions_v)) {
      console.log(`DIFFERS  ${label}: written by another rule version (tz ${s.tz}, events_v ${s.events_v}, sessions_v ${s.sessions_v};`
        + ` this code writes ${ROLLUP_TZ}, ${ROLLUP_EVENTS_V}, ${ROLLUP_SESSIONS_V}) — deploy this commit's writer first`);
      differences += 1;
      continue;
    }
    const windows = parityWindows({ today: s.today, firstDay: s.first_day, now: Date.now() }).filter((w) => !onlyWindows || onlyWindows.includes(w.label));
    let siteDiffs = 0;
    // CVL-388 S6: visits per country for every window, once the site's session rows carry the split.
    const cases = parityCases(windows);
    if (s.sessions_v === ROLLUP_SESSIONS_V_COUNTRY) for (const window of windows) cases.push({ endpoint: 'session-countries', window });
    // CVL-486 AC5: the Errors room for every window where the flip-2 grains were built; each room's groups then add their
    // first and last /errors-rows page (errorsRowsPages, from its raw counts) to this same list, so they run next.
    const v389 = s.events_v === ROLLUP_EVENTS_V_389 && s.sessions_v === ROLLUP_SESSIONS_V_389;
    if (v389) for (const window of windows) cases.push({ endpoint: 'errors', window });
    for (const c of cases) {
      if (onlyWindows && !onlyWindows.includes(c.window.label)) continue;
      if (onlyEndpoints && !onlyEndpoints.includes(c.endpoint)) continue;
      const params = PARITY_ENDPOINTS[c.endpoint].params(s.ws, c.window);
      // K4: the statements as the server runs them for this site, its report zone in place.
      const [row] = await query(inlineParams(zoned(paritySql(c.endpoint), s.zone), params));
      checks += 1;
      const errorsCase = c.endpoint === 'errors' || c.endpoint === 'errors-rows';
      if (c.endpoint === 'errors') for (const page of errorsRowsPages(row?.raw ?? null)) cases.push({ endpoint: 'errors-rows', window: { ...c.window, ...page } });
      // CVL-852: Traffic › Pages' page detail for the window's top page, compared next.
      if (c.endpoint === 'pages' && pageDetailPath(row?.raw ?? null)) cases.push({ endpoint: 'page-detail', window: { ...c.window, path: pageDetailPath(row.raw) } });
      const ep = errorsCase ? errorsParity(row?.raw ?? null, row?.roll ?? null) : null;
      const where = c.endpoint === 'errors-rows' ? ` ${c.window.lane} ${c.window.group} @${c.window.offset}` : '';
      if (ep?.estimated) console.log(`estimated ${label} · ${c.endpoint}${where} · ${c.window.label}: ${ep.estimated}${ep.skipped ? ' (the room reads raw here; not compared)' : ' (numbers under issues within the sketch error)'}`);
      const diff = ep ? ep.diff : jsonDiff(stripVolatile(row?.raw ?? null), stripVolatile(row?.roll ?? null));
      if (diff.length === 0) continue;
      siteDiffs += 1;
      console.log(`DIFFERS  ${label} · ${c.endpoint}${where} · ${c.window.label} (${c.window.from ?? '-'}..${c.window.to ?? '-'}): ${diff.length} field(s)`);
      for (const d of diff.slice(0, 12)) console.log(`         ${d.path}: raw ${JSON.stringify(d.raw)} · rollup ${JSON.stringify(d.roll)}`);
    }
    differences += siteDiffs;
    if (siteDiffs === 0) console.log(`same     ${label}`);
  }
  console.log(`rollup-parity: ${checks} comparisons, ${differences} with a difference.`);
  return differences > 0 ? 1 : 0;
}

// process.exitCode, not process.exit(): see scripts/ci/parity-execute.mjs on Windows teardown.
// CVL-1037: only when run as a script; an import runs nothing.
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  main().then((code) => {
    process.exitCode = code;
  }, (e) => {
    console.error(`rollup-parity: could not run: ${e?.message ?? e}`);
    process.exitCode = 2;
  });
}
