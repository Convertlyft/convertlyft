/**
 * CVL-388 S20-4 — an error that went quiet closes on evidence, not on time (errors-seer.md item 8).
 *
 * "Seven quiet days" on a page with 4 visits proves nothing, and a close on time alone is the auto-resolve then
 * regression churn the research warns about (and errors-sql.mjs's header forbids). So a quiet error closes only
 * when its pages had enough page loads since it was last seen that, at its own rate over the BASELINE_DAYS before,
 * we would have expected STAYED_FIXED_EXPECTED sightings — the fix verdict's math (error-verdict.ts), anchored at
 * last_seen instead of a fix marker. Too few: it stays open, and the room says "Quiet, but too few visits to tell".
 * If it happens again, ingest moves a resolved group to Came back (error-ingest.ts CAME_BACK).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * path as stored, m = page views) over whole UTC hours, plus the raw page views received after events_wm on the
 * same hours — the readers' rollup + tail split. A site whose rollups are not ready is skipped. Run once a night
 * (watch-sweep, 02:00–02:59 UTC), over quiet candidates only (≤ MAX_CANDIDATES per site, oldest quiet first).
 * Preview-host page loads are not separable in the grain; the hits side leaves them out (baselineHits).
 */
import type { PgDriver } from './driver';
import { BASELINE_DAYS, STAYED_FIXED_EXPECTED } from './error-verdict';
import { baselineHits } from './error-verdict-store';
import { SET_ASIDE_OWNERS } from './error-owner';

const QUIET_DAYS = 7;
const MAX_CANDIDATES = 200;
const DAY_MS = 86_400_000;

/** Page views of `pages` over the whole UTC hours in [from, to): rollup rows, plus the tail received after the mark. */
const LOADS_SQL = `with h as (select date_trunc('hour', $3::timestamptz at time zone 'UTC') + interval '1 hour' as lo,
    date_trunc('hour', $4::timestamptz at time zone 'UTC') as hi)
select (coalesce((select sum(r.m) from rollup_hour r, h where r.workspace_id = $1 and r.grain = 'path' and r.k1 = any($2::text[])
    and r.hour >= h.lo and r.hour < h.hi), 0)
  + (select count(*) from events_v2 e, h where e.workspace_id = $1 and e.event_key = 'pageview' and not e.is_internal
    and e.path = any($2::text[]) and e.received_at > $5::timestamptz
    and e.occurred_at >= h.lo at time zone 'UTC' and e.occurred_at < h.hi at time zone 'UTC'))::int as n`;

interface Candidate { fingerprint: string; status: string; last_seen: string }

export interface QuietCloseOutcome { closed: number; tooFew: number; skipped?: 'rollups_not_ready' }

export async function quietCloses(driver: PgDriver, workspaceId: string, now: Date): Promise<QuietCloseOutcome> {
  const [state] = await driver.query<{ status: string; events_wm: string | null }>(
    `select status, events_wm::text from rollup_state where workspace_id = $1`, [workspaceId]);
  if (!state || state.status !== 'ready' || state.events_wm === null) return { closed: 0, tooFew: 0, skipped: 'rollups_not_ready' };
  const nowIso = now.toISOString();
  const candidates = await driver.query<Candidate>(
    `select fingerprint, status, last_seen::text from issue_groups
      where workspace_id = $1 and status in ('new', 'ongoing') and merged_into is null and fix_marked_at is null
        and owner not in (${SET_ASIDE_OWNERS.map((o) => `'${o}'`).join(', ')})
        and last_seen < $2::timestamptz - make_interval(days => ${QUIET_DAYS})
      order by last_seen, fingerprint limit ${MAX_CANDIDATES}`,
    [workspaceId, nowIso],
  );
  let closed = 0;
  let tooFew = 0;
  for (const c of candidates) {
    const lastSeen = new Date(c.last_seen).toISOString();
    const { pages, events } = await baselineHits(driver, workspaceId, c.fingerprint, lastSeen);
    if (pages.length === 0 || events === 0) { tooFew++; continue; } // no rate to measure against
    const loads = async (from: string, to: string) =>
      (await driver.query<{ n: number }>(LOADS_SQL, [workspaceId, pages, from, to, state.events_wm]))[0]!.n;
    const before = await loads(new Date(Date.parse(lastSeen) - BASELINE_DAYS * DAY_MS).toISOString(), lastSeen);
    if (before === 0) { tooFew++; continue; }
    const since = await loads(lastSeen, nowIso);
    const expected = (events / before) * since;
    if (expected < STAYED_FIXED_EXPECTED) { tooFew++; continue; }
    await driver.transaction(async (tx) => {
      // Re-checked under the write: an event that landed since the read keeps it open.
      const moved = await tx.query(
        `update issue_groups set status = 'resolved', substatus = 'quiet', resolved_at = $3
          where workspace_id = $1 and fingerprint = $2 and status = $4 and last_seen = $5::timestamptz and fix_marked_at is null
          returning fingerprint`,
        [workspaceId, c.fingerprint, nowIso, c.status, c.last_seen],
      );
      if (moved.length !== 1) return;
      await tx.exec(
        `insert into issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
         values ($1, $2, $3, 'system', 'state', $4, 'resolved', $5)`,
        [workspaceId, c.fingerprint, nowIso, c.status, JSON.stringify({
          reason: 'quiet', substatus: 'quiet', expected: Math.round(expected * 10) / 10, page_loads_since: since, needed: STAYED_FIXED_EXPECTED,
        })],
      );
      closed++;
    });
  }
  return { closed, tooFew };
}
