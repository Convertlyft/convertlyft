import type { PgDriver } from './driver';
import { applyTemplateMappings } from './mappings';
import { TEMPLATE_MAPPINGS, type FunnelTemplate } from './stage-rules';

/**
 * CVL-66 / S2 — the onboarding wizard's data layer: seed a funnel template
 * onto a workspace, and read back everything the live check needs. The
 * live-check STATE itself is derived server-side in the web app from the two
 * facts read here (workspace age + event count) so every state is
 * route-testable (PRD panel v2 H9).
 */

export interface OnboardingSnapshot {
  workspace_id: string;
  name: string;
  site_url: string | null;
  public_key: string;
  created_at: string;
  funnel_id: string | null;
  funnel_template: FunnelTemplate | null;
  /** All-time event count — never windowed, so a confirmed workspace can
   *  never fall back to "listening" on a later visit. CVL-863 C1: counted up to EVENT_COUNT_CAP and no further. */
  event_count: number;
  /** True when the count stopped at the cap: the site has at least event_count events, not exactly that many. */
  event_count_capped: boolean;
  /** The workspace's OWN first event (PRD A6), or null when none arrived. CVL-863 C1: the first RETAINED event to
   *  ARRIVE (received_at, then occurred_at), so after old months are dropped it is the oldest one still stored. */
  first_event: { event_key: string; path: string | null; country: string | null; occurred_at: string } | null;
  /**
   * CVL-280 — which funnel stages nothing in THIS workspace can ever stamp.
   *
   * Read from the workspace's own `event_mappings`, not from the template
   * constant: a workspace can be edited after a template is applied, and the
   * question an owner needs answered is about their rows, not about ours.
   *
   * It exists because a stage nobody has reached and a stage nothing can reach
   * render identically — six stages, four empty, and empty reads as "no
   * [removed when published: a note that named a real site or a private business detail]
   * because no template was ever applied, and on a lead-gen site that leaves
   * 110 `contact_click` events with `stage_id IS NULL`.
   */
  funnel_wiring: {
    /** Null means no template was ever applied — the workspace is on `DEFAULT_MAPPINGS`. */
    template: FunnelTemplate | null;
    /** Stage keys with no `event_mappings` row at all, in funnel order. */
    unreachable_stages: string[];
    /**
     * CVL-310 — the third state: MAPPED, and not once stamped in the
     * workspace's whole history.
     *
     * `unreachable_stages` cannot see it, because it reads mappings and this
     * [removed when published: a note that named a real site or a private business detail]
     * `payment_info` and has never fired `purchase`, so Conversion reads
     * 0.00% and nothing says whether that means nobody bought or the purchase
     * signal was never instrumented. Those are different sentences and only
     * one of them is ours to write.
     *
     * ALL-TIME on purpose. A window is exactly what makes "never" and "not
     * this week" look alike.
     */
    never_stamped_stages: string[];
    /**
     * Stage keys stamped at least once, ever, in funnel order — the reason
     * the state above can be said out loud. A funnel that fires three steps
     * deep and stops is a different statement from one that has never fired,
     * and a reader cannot tell them apart from the never-stamped list alone.
     */
    stamped_stages: string[];
  };
}

/**
 * Just the picked template — the one field CVL-78 / T3 needs to choose between
 * the ecommerce and lead-gen wording of a fix instruction.
 *
 * A separate query rather than `onboardingSnapshot`, which counts every event
 * the workspace has ever stored and reads its first one: a report route asking
 * "which wording?" must not pay for that on every render.
 */
export async function funnelTemplateOf(
  db: PgDriver,
  workspaceId: string,
): Promise<FunnelTemplate | null> {
  const rows = await db.query<{ funnel_template: FunnelTemplate | null }>(
    'SELECT funnel_template FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  return rows[0]?.funnel_template ?? null;
}

/**
 * Seed a template's default mappings and record the choice on the workspace.
 * Returns false when the workspace has no funnel to seed onto.
 *
 * Re-picking REPLACES. applyTemplateMappings only clears the event keys the
 * INCOMING template names, so the outgoing template's exclusive keys would
 * survive and keep stamping stages on a funnel that no longer means them — a
 * footer "Call us" click counting as Intent on an ecommerce funnel, an
 * add_to_cart counting on a lead-gen one. Those keys are dropped first.
 */
export async function applyFunnelTemplate(
  db: PgDriver,
  workspaceId: string,
  template: FunnelTemplate,
): Promise<boolean> {
  const funnels = await db.query<{ id: string }>(
    // `kind = 'stage_model'` is load-bearing, not decorative: a step funnel
    // (0115) is a saved VIEW, and ordering by age alone would hand this
    // workspace's attribution to one the moment a backdated row sorted first.
    `SELECT id FROM funnels WHERE workspace_id = $1 AND kind = 'stage_model'
     ORDER BY created_at ASC, ctid ASC LIMIT 1`,
    [workspaceId],
  );
  const funnelId = funnels[0]?.id;
  if (!funnelId) return false;

  const stored = await db.query<{ funnel_template: FunnelTemplate | null }>(
    'SELECT funnel_template FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  const previous = stored[0]?.funnel_template ?? null;
  if (previous !== null && previous !== template) {
    const incoming = new Set(TEMPLATE_MAPPINGS[template].map((m) => m.event_key));
    const stale = [...new Set(TEMPLATE_MAPPINGS[previous].map((m) => m.event_key))].filter(
      (key) => !incoming.has(key),
    );
    for (const eventKey of stale) {
      await db.exec('DELETE FROM event_mappings WHERE workspace_id = $1 AND event_key = $2', [
        workspaceId,
        eventKey,
      ]);
    }
  }

  await applyTemplateMappings(db, workspaceId, funnelId, template, await knownSitePaths(db, workspaceId));
  await db.exec('UPDATE workspaces SET funnel_template = $1 WHERE id = $2', [template, workspaceId]);
  return true;
}

/** How far back a visited page still counts as one the site has. */
export const KNOWN_PAGES_WINDOW_DAYS = 90;

/**
 * The site's known pages: every distinct pageview path recorded in the last
 * 90 days, own visits included (a page the owner opened exists), and (PT17,
 * research W9) every page the crawl typed, so a new site's template is fitted
 * to its real pages before anyone visits. A crawled page that could not be
 * read (no_content / not_reachable) and an app route (a key with '#') are left
 * out. Empty when neither has anything, which leaves a template's guesses in place.
 */
export async function knownSitePaths(db: PgDriver, workspaceId: string): Promise<string[]> {
  const rows = await db.query<{ path: string }>(
    `SELECT path FROM (
       SELECT DISTINCT regexp_replace(split_part(split_part(lower(e.path), '?', 1), '#', 1), '/+$', '') AS path
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'pageview' AND e.path IS NOT NULL
          AND e.received_at >= now() - ($2 || ' days')::interval
        LIMIT 5000
     ) visited
     UNION
     SELECT path FROM (
       SELECT p.path_key AS path
         FROM page_types p
        WHERE p.workspace_id = $1 AND strpos(p.path_key, '#') = 0
          AND p.not_sorted_reason IS DISTINCT FROM 'no_content'
          AND p.not_sorted_reason IS DISTINCT FROM 'not_reachable'
        LIMIT 5000
     ) crawled`,
    [workspaceId, String(KNOWN_PAGES_WINDOW_DAYS)],
  );
  return [...new Set(rows.map((r) => (r.path === '' ? '/' : r.path)))];
}

/** Everything the wizard renders, in one read. Null when unknown workspace. */
/** One row per stage of this workspace's funnel, in funnel order. */
export interface StageWiringRow {
  key: string;
  /** Something maps to it, so traffic CAN land there. */
  mapped: boolean;
  /** Something has landed there, at least once, ever. */
  stamped: boolean;
}

/**
 * Every stage of this workspace's funnel, with the two facts the three states
 * are derived from: does anything MAP to it, and has anything ever STAMPED it.
 * One pass rather than two queries and a subtraction in TypeScript — the
 * absence is the answer and the database is where both sets already live.
 *
 * `stages` is per-workspace (its funnel's), so this asks "which of YOUR stages
 * can nothing stamp" — not "which of the template's".
 *
 * CVL-318 lifted this out of `onboardingSnapshot` rather than writing a second
 * query beside it. The funnel report needs the same answer on every render and
 * must not pay for the snapshot to get it — `funnelTemplateOf` above is the
 * precedent and says why: the snapshot counts every event the workspace has
 * ever stored and reads its first one. Two derivations of "can this stage be
 * stamped" would also be two places for them to disagree, and the whole point
 * of the field is that the owner's screen and the agent's payload agree.
 */
export async function funnelWiringOf(
  db: PgDriver,
  workspaceId: string,
): Promise<StageWiringRow[]> {
  return db.query<StageWiringRow>(
    `SELECT s.key,
            EXISTS (SELECT 1 FROM event_mappings m
                    WHERE m.workspace_id = $1 AND m.stage_id = s.id) AS mapped,
            EXISTS (SELECT 1 FROM events_v2 e
                    WHERE e.workspace_id = $1 AND e.stage_id = s.id) AS stamped
     FROM stages s
     WHERE s.funnel_id IN (SELECT f.id FROM funnels f WHERE f.workspace_id = $1)
     ORDER BY s.position ASC`,
    [workspaceId],
  );
}

/**
 * The three states, derived in ONE place.
 *
 * CVL-326: `unreachable` and `never_stamped` are now read by two surfaces —
 * `cvl_workspaces_list` (the agent door) and the funnel report (the owner's
 * screen). Two copies of `wiring.filter((r) => r.mapped && !r.stamped)` would
 * be two places for those surfaces to drift, and the whole value of the field
 * is that they agree. CVL-318 lifted the query for the same reason; this lifts
 * the derivation.
 *
 * `unreachable` WINS over `stamped` for a stage whose mapping was removed
 * after it collected events: nothing can stamp it going forward, which is what
 * the list is for. It stays in `stamped` too, because it did fire — the two
 * answer different questions.
 */
export function stageWiringSets(wiring: StageWiringRow[]): {
  unreachable: string[];
  neverStamped: string[];
  stamped: string[];
} {
  return {
    unreachable: wiring.filter((r) => !r.mapped).map((r) => r.key),
    neverStamped: wiring.filter((r) => r.mapped && !r.stamped).map((r) => r.key),
    stamped: wiring.filter((r) => r.stamped).map((r) => r.key),
  };
}

/**
 * The state a stage is REPORTED in (owner decision 2026-10-11). A stage with
 * nothing mapped to it, or mapped and never once stamped, is `not_set_up`:
 * every report shows it with a null count and this reason, never "0 people".
 * Derived from the same wiring rows as `stageWiringSets`, so the owner's
 * screen and the agent's payload agree.
 */
export type StageReportState = 'ok' | 'not_set_up';

export const NOT_SET_UP_UNMAPPED_REASON =
  'Not set up: nothing is mapped to this step yet, so it cannot count anyone. Map an event or a page to it to start counting.';
export const NOT_SET_UP_NEVER_STAMPED_REASON =
  'Not set up: this step is mapped, but we have never once recorded the event or page it waits for, so it cannot count anyone yet. This is not a count of zero people.';

export function stageReportState(row: Pick<StageWiringRow, 'mapped' | 'stamped'>): {
  state: StageReportState;
  reason: string | null;
} {
  if (!row.mapped) return { state: 'not_set_up', reason: NOT_SET_UP_UNMAPPED_REASON };
  if (!row.stamped) return { state: 'not_set_up', reason: NOT_SET_UP_NEVER_STAMPED_REASON };
  return { state: 'ok', reason: null };
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * entries (cvl_workspaces_list max 55.7 s); every consumer only asks whether it is above 0. ponytail: a stored total
 * (a migration) if an exact big number is ever needed.
 */
export const EVENT_COUNT_CAP = 100_000;

/**
 * CVL-863 C3: every event a site sent that was not the owner's own visit, all time (cvl_live_feed total_events, the
 * catalogue cvl_install_verify events_all_time). The visitor events are counted up to `cap` and no further, an
 * index-only walk of idx_events_v2_live_recent (its predicate exactly) that stops there; the bot reports exactly, an
 * [removed when published: a note that named a real site or a private business detail]
 * figure is a floor. Callers pass EVENT_COUNT_CAP.
 */
export async function siteEventsAllTime(db: PgDriver, workspaceId: string, cap: number): Promise<{ n: number; capped: boolean }> {
  const [r] = await db.query<{ visitor: number; bots: number }>(
    `SELECT (SELECT count(*) FROM (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND NOT is_internal AND event_key <> 'bot_filtered'
               LIMIT $2) v)::int AS visitor,
            (SELECT count(*) FROM events_v2 WHERE workspace_id = $1 AND NOT is_internal AND event_key = 'bot_filtered')::int AS bots`,
    [workspaceId, cap + 1],
  );
  const visitor = r?.visitor ?? 0;
  return { n: Math.min(visitor, cap) + (r?.bots ?? 0), capped: visitor > cap };
}

export async function onboardingSnapshot(
  db: PgDriver,
  workspaceId: string,
  opts: { countCap?: number } = {},
): Promise<OnboardingSnapshot | null> {
  const rows = await db.query<{
    workspace_id: string;
    name: string;
    site_url: string | null;
    public_key: string;
    created_at: string;
    funnel_template: FunnelTemplate | null;
    funnel_id: string | null;
  }>(
    `SELECT w.id AS workspace_id, w.name, w.site_url, w.public_key,
            to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            w.funnel_template,
            (SELECT f.id FROM funnels f WHERE f.workspace_id = w.id
               -- the workspace's stage model, never a saved step funnel (0115)
               AND f.kind = 'stage_model'
             ORDER BY f.created_at ASC, f.ctid ASC LIMIT 1) AS funnel_id
     FROM workspaces w WHERE w.id = $1`,
    [workspaceId],
  );
  const row = rows[0];
  if (!row) return null;

  const sets = stageWiringSets(await funnelWiringOf(db, workspaceId));

  const cap = opts.countCap ?? EVENT_COUNT_CAP;
  const counted = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM (SELECT 1 FROM events_v2 WHERE workspace_id = $1 LIMIT $2) e',
    [workspaceId, cap + 1],
  );
  const seen = counted[0]?.n ?? 0;
  const eventCount = Math.min(seen, cap);

  let firstEvent: OnboardingSnapshot['first_event'] = null;
  if (eventCount > 0) {
    const first = await db.query<{
      event_key: string;
      path: string | null;
      country: string | null;
      occurred_at: string;
    }>(
      `SELECT event_key, path, country,
              to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at
       FROM events_v2 WHERE workspace_id = $1
       -- CVL-863 C1: the first to ARRIVE, on the (workspace_id, received_at) indexes (one probe per month). By
       -- [removed when published: a note that named a real site or a private business detail]
       ORDER BY received_at ASC, occurred_at ASC LIMIT 1`,
      [workspaceId],
    );
    firstEvent = first[0] ?? null;
  }

  return {
    ...row,
    event_count: eventCount,
    event_count_capped: seen > cap,
    first_event: firstEvent,
    funnel_wiring: {
      template: row.funnel_template,
      unreachable_stages: sets.unreachable,
      never_stamped_stages: sets.neverStamped,
      stamped_stages: sets.stamped,
    },
  };
}
