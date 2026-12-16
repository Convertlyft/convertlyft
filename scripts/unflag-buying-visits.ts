/**
 * CVL-1028 (CVL-1016 history correction; owner Q82 and Q83, 27 Nov 2026): clear likely_bot on stored visits that
 * bought (apps/web/buyer-unflag.mjs holds the rule; apps/web/tests/buyer-unflag-cvl1016.test.ts pins it).
 *
 *   npx vite-node scripts/unflag-buying-visits.ts                     count (default): per site and in total, the buying
 *                                                                     visits still flagged that STARTED before the boundary
 *                                                                     (to correct) and at or after it (part A's proof,
 *                                                                     expected 0), each site's verdict (will write / will
 *                                                                     skip: reason) and its find time; writes nothing
 *   ... --apply --target <ref> --max <n> --undo <file>                counts again; refuses, writing nothing, when any site
 *                                                                     has a visit after the boundary, the total is above
 *                                                                     <n>, or <file> exists; else per site and visit day,
 *                                                                     in ONE transaction under the rollup writer's site
 *                                                                     lock: clears that day's flags and redoes that day,
 *                                                                     or, when it cannot be redone now, writes nothing
 *                                                                     there (left for a later run, named). Each day's rows
 *                                                                     go to <file> (mode 600, with the day) before its
 *                                                                     write.
 *   ... --restore <file> --target <ref>                               the undo, the same way, per visit day: the flag back
 *                                                                     on exactly the rows written, the same days redone (an
 *                                                                     older file's rows, with no day: per site)
 *   ... --except <id>[,<id>]                                          leave these sites out
 *   ... --workspace <id>                                              one site only
 *
 * --apply and --restore write to production only 02:00–04:00 UTC (staging any time), checked before each day's write:
 * a run the window closes on stops before the next day and says what it wrote. Output: one line per site with any row
 * (8-character id; on a write, one per site and day), the total, and the boundary; never a full id or a domain. DATABASE_URL is required; --target must
 * name that database.
 */
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { openDriver } from '../packages/db/src/driver';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { BOUNDARY, CLICK_MAP_NOTE, buyerSites, correctByDay, flaggedBuyers, siteVerdict } from '../apps/web/buyer-unflag.mjs';

type Row = { session_id: string; visit_day: string };
type Undo = { ws: string; visit_day?: string | null; session_id?: string; skipped?: string };
type Day = { day: string | null; ids: string[]; refused: string | null; written: number; redone: string[]; open: string[]; dayMs: Record<string, number>; lockMs: number | null };
const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? (args[args.indexOf(k) + 1] ?? '') : null);
const apply = args.includes('--apply');
const restore = arg('--restore');
const undo = arg('--undo');
const max = arg('--max');
const target = arg('--target');
const except = (arg('--except') ?? '').split(',').filter(Boolean);
const only = arg('--workspace');
const PROD_REF = 'xxxxxxxxxxxxxxxxxxxx';
/** The night window binds on production; staging (any other project) proves the run in the day. */
const windowOpen = () => { const h = new Date().getUTCHours(); return target !== PROD_REF || (h >= 2 && h < 4); };
const fail = (why: string): never => { console.error(`unflag-buying-visits: ${why}`); process.exit(1); };
const GAP = 'Not found by design: a visit stored converted through an event key mapped to the purchase stage in the past but not now (finding it would need a scan of sessions).';

if (!process.env.DATABASE_URL) fail('DATABASE_URL is required; nothing run');
if (except.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) fail('--except takes workspace ids, comma-separated; nothing run');
if (only !== null && !/^[0-9a-f-]{36}$/i.test(only)) fail('--workspace takes a workspace id; nothing run');
if (apply && restore !== null) fail('--apply and --restore are two runs; nothing run');
if (apply || restore !== null) {
  let url: URL | null = null;
  try { url = new URL(process.env.DATABASE_URL!); } catch { url = null; }
  if (!target || !/^[a-z0-9]{10,40}$/.test(target) || !url || !(url.username.endsWith(`.${target}`) || url.hostname.split('.').includes(target))) {
    fail('a write needs --target <project ref>, and DATABASE_URL must be that database; nothing run');
  }
  if (!windowOpen()) fail('a write to production runs only 02:00–04:00 UTC; nothing run');
}
if (apply && !(max !== null && /^\d+$/.test(max))) fail('--apply needs --max <n>, the count this night; nothing run');
if (apply && (!undo || existsSync(undo))) fail('--apply needs --undo <file> that does not exist yet; nothing run');

const driver = await openDriver();
const site8 = (id: string) => id.slice(0, 8);
const siteLine = (ws: string, r: Day, extra: Record<string, unknown>) => console.log(JSON.stringify({
  site: site8(ws), day: r.day, ...extra, refused: r.refused, redone: r.redone.length, open: r.open.length, lock_ms: r.lockMs,
  day_ms_max: Math.max(0, ...Object.values(r.dayMs)), day_ms: r.dayMs,
}));
try {
  if (restore !== null) {
    const rows = readFileSync(restore, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Undo);
    // A skip mark with no day (an older file) leaves its whole site alone; one with a day, that day.
    const skipped = new Set(rows.filter((r) => r.skipped).map((r) => `${r.ws} ${r.visit_day ?? '*'}`));
    const bySite = new Map<string, Array<{ session_id: string; visit_day: string | null }>>();
    for (const r of rows) {
      if (!r.session_id || skipped.has(`${r.ws} *`) || skipped.has(`${r.ws} ${r.visit_day ?? '*'}`)) continue;
      bySite.set(r.ws, [...(bySite.get(r.ws) ?? []), { session_id: r.session_id, visit_day: r.visit_day ?? null }]);
    }
    let total = 0;
    let saved = 0;
    const left: Array<{ site: string; day: string | null; rows: number; reason: string }> = [];
    for (const [ws, list] of bySite) {
      await correctByDay(driver, ws, list, {
        restore: true,
        before: async (day: string | null, ids: string[]) => {
          if (!windowOpen()) fail(`the window closed before site ${site8(ws)} day ${day}; re-flagged so far ${total}; run the same restore again next night`);
          saved += ids.length;
        },
        after: (r: Day) => {
          if (r.refused === 'locked') fail(`another run of the correction holds the lock (site ${site8(ws)}); re-flagged so far ${total}`);
          if (r.refused) left.push({ site: site8(ws), day: r.day, rows: r.ids.length, reason: r.refused });
          total += r.written;
          siteLine(ws, r, { saved: r.ids.length, reflagged: r.written });
        },
      });
    }
    console.log(JSON.stringify({ mode: 'restore', saved, reflagged: total, left: left.reduce((n, l) => n + l.rows, 0), left_sites: left }));
  } else {
    const t0 = Date.now();
    const found: Array<{ ws: string; before: Row[]; after: Row[]; visitDays: string[]; ms: number; verdict: string }> = [];
    const timed: Array<{ site: string; ms: number }> = [];
    const sites: string[] = await buyerSites(driver, { except });
    for (const ws of only === null ? sites : sites.filter((id) => id === only)) {
      const s0 = Date.now();
      const f = await flaggedBuyers(driver, ws, BOUNDARY);
      const ms = Date.now() - s0;
      timed.push({ site: site8(ws), ms });
      if (f.before.length || f.after.length) found.push({ ws, ...f, ms, verdict: f.before.length ? await siteVerdict(driver, ws) : 'nothing to write' });
    }
    const toCorrect = found.reduce((n, f) => n + f.before.length, 0);
    const proofAfter = found.reduce((n, f) => n + f.after.length, 0);
    const willSkip = found.filter((f) => f.verdict.startsWith('will skip')).reduce((n, f) => n + f.before.length, 0);
    for (const f of found) {
      console.log(JSON.stringify({ site: site8(f.ws), to_correct: f.before.length, proof_after: f.after.length, visit_days: f.visitDays.length, verdict: f.verdict, ms: f.ms }));
    }
    const wholeDays = Math.max(0, Math.floor((Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse(BOUNDARY)) / 86_400_000));
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'count', boundary: BOUNDARY, proof_whole_days: wholeDays, to_correct: toCorrect, proof_after: proofAfter,
      will_write: toCorrect - willSkip, will_skip: willSkip, sites: found.length, ms: Date.now() - t0, slowest: timed.sort((a, b) => b.ms - a.ms).slice(0, 3) }));
    console.log(GAP);
    console.log(CLICK_MAP_NOTE);
    if (apply) {
      if (proofAfter > 0) fail(`proof_after = ${proofAfter}: a visit after the boundary is still flagged; part A is in question; nothing run`);
      if (toCorrect > Number(max)) fail(`to_correct ${toCorrect} is above --max ${max}; nothing run`);
      writeFileSync(undo!, '', { mode: 0o600 });
      chmodSync(undo!, 0o600);
      let total = 0;
      const left: Array<{ site: string; day: string | null; rows: number; reason: string }> = [];
      for (const f of found.filter((x) => x.before.length)) {
        await correctByDay(driver, f.ws, f.before, {
          boundary: BOUNDARY,
          // Before each day's write. Every row written so far is in the undo file; the rest is unchanged.
          before: async (day: string, ids: string[]) => {
            if (!windowOpen()) fail(`the window closed before site ${site8(f.ws)} day ${day}; un-flagged so far ${total}, all in the undo file`);
            appendFileSync(undo!, ids.map((id) => JSON.stringify({ ws: f.ws, visit_day: day, session_id: id })).join('\n') + '\n');
          },
          after: (r: Day) => {
            if (r.refused === 'locked') fail(`another run of the correction holds the lock (site ${site8(f.ws)}); un-flagged so far ${total}`);
            if (r.refused) {
              appendFileSync(undo!, JSON.stringify({ ws: f.ws, visit_day: r.day, skipped: r.refused }) + '\n'); // the restore leaves this day alone
              left.push({ site: site8(f.ws), day: r.day, rows: r.ids.length, reason: r.refused });
            }
            total += r.written;
            siteLine(f.ws, r, { unflagged: r.written });
          },
        });
      }
      console.log(JSON.stringify({ mode: 'apply', unflagged: total, left: left.reduce((n, l) => n + l.rows, 0), left_sites: left }));
    }
  }
} finally {
  await driver.close();
}
