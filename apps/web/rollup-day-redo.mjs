// CVL-1028 (and CVL-1027): re-derive given visit days of one site in the hourly visit rollups, as the writer does for a
// day a late event touched, for a caller that changed visits in place (likely_bot cleared or set, or any other field the
// session grains read). The writer never sees an in-place UPDATE, and a whole-site rebuild for a few visits costs a big
// site minutes of work and gigabytes of WAL; this redoes only the named days.
//
// redoVisitDays(driver, workspaceId, days, opts?) -> { redone, open, refused, dayMs, lockMs }
//   driver       a PgDriver (packages/db/src/driver): it runs one transaction per try, itself; do not call it inside one.
//   workspaceId  the site's id.
// [removed when published: a note that named a real site or a private business detail]
//   opts         { tries = 3, waitMs = 30_000, wait } — tries of the writer's site lock, waitMs apart.
//   redone       the days re-derived, sorted.
//   open         the days after the site's sessions_through: not closed yet, left to the writer, which derives them from
//                the rows as they are when it closes them.
//   refused      null, or why NOTHING was redone for the site: 'no rollups' | 'zone' | 'status <s>' | 'held' |
//                'rebuild pending' (sessions_v -1 or -2: a rebuild already asked for derives every day anyway) |
//                'rule differs' (its stored sessions_v is not this code's ROLLUP_SESSIONS_V, a hash of the session SQL,
//                so a redo here would mix two rules). Its days wait for that site's next rebuild; none is asked for.
//   dayMs        { day: ms } for each day redone; lockMs: the time the writer's site lock was held for it.
//   days = []    a dry call through the lock: the guard runs, nothing is redone; refused (or null: accepted). redoGuard
//                is the same answer without the lock.
// It throws 'busy: <id>' when the writer's site lock stayed busy for every try, and 'gone: <id>' for a deleted site.
// A caller that CHANGES visits uses writeAndRedo (below): guard, its write and the redo in ONE transaction under the
// writer's lock, so the site's state cannot move between them (buyer-unflag.mjs correctSite; CVL-1027's catch-up marks).
// Under the writer's own lock (one transaction): it and the writer never derive the same site at once. Statement cap:
// the writer's rebuild cap (REBUILD_STATEMENT_TIMEOUT_MS), as for its own day re-derives (CVL-1058).
import { ROLLUP_TZ } from './rollup-core-sql.mjs';
import { ROLLUP_SESSIONS_V, STATE_SQL } from './rollup-write-sql.mjs';
import { deriveDays, locked, rebuildTimeout } from './rollup-writer.mjs';

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Why this site's days cannot be redone now (null: they can), from its rollup_state row as STATE_SQL reads it. A zone
 *  other than ROLLUP_TZ is a state the writer rebuilds on its next run (rollup-writer.mjs: sessionsStale), as are -1/-2. */
export function redoRefusal(s) {
  return !s?.has_state ? 'no rollups' : s.tz !== ROLLUP_TZ ? 'zone' : s.status !== 'ready' ? `status ${s.status}`
    : s.held_since != null ? 'held' : s.sessions_v < 0 ? 'rebuild pending'
    : s.sessions_v !== ROLLUP_SESSIONS_V ? 'rule differs' : null;
}

/** Read only, no lock: would this site's days be redone now? { refused } as redoVisitDays would answer. A dry answer for
 *  a report; a caller that then writes re-checks under the lock (underWriterLock + redoRefusal), as correctSite does. */
export async function redoGuard(driver, workspaceId) {
  const [s] = await driver.query(STATE_SQL, [workspaceId]);
  return { refused: redoRefusal(s) };
}

/** Inside the writer's lock (tx, s from underWriterLock): re-derive the closed days; the rest are open. */
export async function redoInTx(tx, workspaceId, s, days) {
  if (!days.every((d) => ISO_DAY.test(d))) throw new Error('redoVisitDays: days are YYYY-MM-DD');
  const want = [...new Set(days)].sort();
  // CVL-1028 (4 Dec): whole visit days, under the writer's own cap for them (CVL-1058), not 60 s: one day's statement
  // [removed when published: a note that named a real site or a private business detail]
  await rebuildTimeout(tx);
  const redone = want.filter((d) => s.sessions_through && d <= s.sessions_through);
  const dayMs = {};
  for (const d of redone) {
    const t = Date.now();
    await deriveDays(tx, workspaceId, addDays(d, -1), d);
    dayMs[d] = Date.now() - t;
  }
  return { redone, open: want.filter((d) => !redone.includes(d)), dayMs };
}

/** fn(tx, state) in one transaction under the writer's site lock, retried while it is busy; then 'busy: <id>' is thrown.
 *  fn returns an object; lockMs is added: from the lock taken to the end of fn (the commit after it is not counted). */
export async function underWriterLock(driver, workspaceId, fn, { tries = 3, waitMs = 30_000, wait = sleep } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await locked(driver, workspaceId, async (tx, s) => {
        const t = Date.now();
        const r = await fn(tx, s);
        return { ...r, lockMs: Date.now() - t };
      });
    } catch (e) {
      if (!String(e?.message ?? '').startsWith('busy:') || i + 1 >= tries) throw e;
      await wait(waitMs);
    }
  }
}

/** CVA-281 (CVL-1028, 4 Dec): a flag change fires 0482's stats trigger, which took the site's one workspace_stats row
 *  at the UPDATE and held it through the whole redo: every visit ingest saved for the site waited on it (~160 s on the
 * [removed when published: a note that named a real site or a private business detail]
 *  the commit, still in this transaction. Missing or switched off, writeAndRedo writes nothing (never the old way). */
export const NO_DEFERRED_STATS = 'no deferred stats trigger (0622)';
const STATS_TRIGGER_SQL = `select exists (select 1 from pg_trigger where tgrelid = 'public.sessions'::regclass
   and tgname = 'sessions_count_bot_c' and tgenabled <> 'D' and tgdeferrable) ok`;
async function deferStats(tx) {
  const [t] = await tx.query(STATS_TRIGGER_SQL);
  if (!t?.ok) return false;
  await tx.exec('set constraints public.sessions_count_bot_c deferred');
  return true;
}

/**
 * writeAndRedo(driver, workspaceId, write, opts?) — ONE transaction under the writer's site lock (Orch ruling, 27 Nov):
 * guard → write(tx, state) → redo of exactly the visit days it returns → commit. Nothing changes between the three.
 *   write     async (tx, state) => days | { days, ...rest }: the caller's change, in tx; days are the visit days it
 *             touched ('YYYY-MM-DD', ROLLUP_TZ). rest comes back as `wrote`.
 *   refused   the guard said no, or 0622's deferrable stats trigger is missing or off (NO_DEFERRED_STATS): write is
 *             never called, nothing is written. A site with no stored rollups is not refused: write runs, and there is
 *             nothing to redo (its reads are live).
 *   stats     0622's trigger is deferred in this transaction: the site's workspace_stats row is written and held at
 *             the commit only, never through the redo (CVA-281).
 *   errors    write throwing, or a redo statement failing, rolls the whole transaction back, the caller's change too.
 * -> { refused, wrote, redone, open, dayMs, lockMs }. A write returning [] is the dry guard through the lock.
 * While it runs the writer finds the site busy, counts it (tally.busy) and does it on its next tick (every 5 minutes).
 */
export async function writeAndRedo(driver, workspaceId, write, opts = {}) {
  return underWriterLock(driver, workspaceId, async (tx, s) => {
    if (!(await deferStats(tx))) return { refused: NO_DEFERRED_STATS, wrote: null, redone: [], open: [], dayMs: {} };
    const refused = redoRefusal(s);
    if (refused && refused !== 'no rollups') return { refused, wrote: null, redone: [], open: [], dayMs: {} };
    const out = await write(tx, s);
    const { days, ...wrote } = Array.isArray(out) ? { days: out } : out;
    const r = refused ? { redone: [], open: [], dayMs: {} } : await redoInTx(tx, workspaceId, s, days);
    return { refused: null, wrote, ...r };
  }, opts);
}

/** Redo the given days with no change of the caller's ([] is the dry guard through the lock). As writeAndRedo, except
 *  that 'no rollups' comes back as refused (there is nothing to redo). */
export async function redoVisitDays(driver, workspaceId, days, opts = {}) {
  if (!days.every((d) => ISO_DAY.test(d))) throw new Error('redoVisitDays: days are YYYY-MM-DD');
  return underWriterLock(driver, workspaceId, async (tx, s) => {
    const refused = redoRefusal(s);
    if (refused) return { redone: [], open: [], dayMs: {}, refused };
    return { ...(await redoInTx(tx, workspaceId, s, days)), refused: null };
  }, opts);
}
