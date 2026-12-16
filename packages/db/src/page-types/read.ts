import type { PgDriver } from '../driver';
import { addressType } from './address-type';
import type { NotSortedReason, PageType, PageTypeStatus, SetByKind } from './types';

/**
 * THE PAGE TYPE STORE, READ WITH ITS VISITS (PT18; cvl-pt-work ARCHITECTURE H0 `readPageTypes`).
 *
 * One row per path key: the store's row joined to the page views of that key over a fixed window,
 * plus every viewed key the store has no row for (not sorted, `seen_in_visits_only`), so the
 * views of every row add up to every page view in the window.
 *
 * ONLY THE PUBLIC COLUMNS ARE SELECTED. platform_certain, basis, rules_type, asked_type,
 * fingerprint and the set_by ids stay in the database: a reader that never fetches them cannot
 * hand them out.
 *
 * VIEWS ARE PAGE VIEWS (not sessions), measured: the daily rollup's `path` grain where the site's
 * rollups are ready — in this zone and at the writer's rule versions, as apps/web/rollup-read.mjs
 * requires — plus the events received after its watermark (the shape rollup-paths-sql.mjs reads);
 * the raw events when they are not. The owner's own views (is_internal) are not counted. Each
 * path is keyed with cvl_page_path_key, so /Products/Ring/ and /products/ring?x=1 are one page.
 *
 * CVL-388 R-S5-09, THE ADDRESS FALLBACK: a page that is Not sorted yet (no store row, or a not_sorted one)
 * whose address alone says its type (address-type.ts: /products/…, /cart, /search …) reads as Estimated,
 * set by the system, with `from_address: true`. Applied here after the query, never written to the store;
 * the site is on Shopify when any stored page was typed by Shopify's own conventions (platform_certain, as
 * site-type.ts reads it). The Page types report says the same through cvl_page_type_by_url (0421).
 */

export const VISIT_DAYS = 30;

export interface VisitWindow {
  from: string;
  to: string;
}

/** The last 30 days in `zone` (the site's report zone, K2), today included. */
export function visitWindow(now: Date, zone: string): VisitWindow {
  const to = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (VISIT_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export interface PageTypeRow {
  path_key: string;
  url: string | null;
  status: PageTypeStatus;
  type: PageType | null;
  candidates: PageType[] | null;
  not_sorted_reason: NotSortedReason | null;
  set_by: SetByKind | null;
  set_by_label: string | null;
  views: number;
  /** PT24: the owner's own type of the page (live), and its name; null when none. */
  custom_type_id: string | null;
  custom_type_name: string | null;
  /** R-S5-09: the type was estimated from the page's address alone (no crawl has typed it); absent otherwise. */
  from_address?: true;
}

/** The rule versions a ready rollup_state row must carry (apps/web/rollup-versions.mjs). */
export interface RollupVersions {
  /** CVL-388 S5: every event version a ready site may carry (the plain one and the V388 rule). */
  events: readonly number[];
  /** CVL-388 S6: every session version a ready site may carry (the plain one and the country split). */
  sessions: readonly number[];
}

// CVL-521: pv also counts a lost-pageview visit's landing as one view of its entry page, as apps/web/lost-views-sql.mjs
// counts it for Pages, its type table and /paths (held equal by apps/web/tests/lost-views-agree.test.ts).
const READ_SQL = `
  with st as (
    select events_wm w from rollup_state
     where workspace_id = $1 and status = 'ready' and events_wm is not null
       -- CVL-485: a site held for a moved rule is read on its stored versions until its night rebuild.
       and ((events_v = any($5::int[]) and sessions_v = any($6::int[])) or held_since is not null)
       -- K4: the hourly rows, grouped into days in $4 (the site's report zone) — exact while its offset is whole hours.
       and extract(epoch from (now() at time zone $4) - (now() at time zone 'UTC'))::int % 3600 = 0),
  b as (select ($2::date)::timestamp at time zone $4 f_at, ($3::date + 1)::timestamp at time zone $4 end_at),
  pv as (
    select r.k1 path, r.m n from rollup_hour r
     where r.workspace_id = $1 and r.grain = 'path' and exists (select 1 from st)
       and r.hour >= (select f_at from b) at time zone 'UTC' and r.hour < (select end_at from b) at time zone 'UTC'
    union all
    select e.path, 1 from events_v2 e, b
     where e.workspace_id = $1 and not e.is_internal and e.event_key = 'pageview'
       and e.occurred_at >= b.f_at and e.occurred_at < b.end_at
       and e.received_at > coalesce((select w from st), '-infinity'::timestamptz)
    union all
    -- a lost-pageview visit's landing is one view of its entry page (see the note above READ_SQL)
    select s.entry_path, 1 from sessions s, b
     where s.workspace_id = $1 and s.is_visit and not s.had_pageview and not s.is_internal and not s.likely_bot
       and coalesce(s.entry_path, '') not like '/checkouts/%'
       and s.started_at >= b.f_at and s.started_at < b.end_at),
  v as (
    select public.cvl_page_path_key(path) path_key, sum(n)::bigint views
      from pv where path is not null and path <> '' group by 1),
  t as (
    -- PT19 (F-Q8): a page your rule holds, when a connected app made the rule, reads as set by that app
    -- (apps/web/page-types-sql.mjs SET_BY_COLUMNS says the same for the room and the SEO grid).
    select p.path_key, p.url, p.status, p.type, p.candidates, p.not_sorted_reason,
           case when p.set_by = 'your_rule' and r.created_kind = 'app' then 'app' else p.set_by end set_by,
           case when p.set_by = 'your_rule' and r.created_kind = 'app' then r.created_label else p.set_by_label end set_by_label,
           ct.id::text custom_type_id, ct.name custom_type_name
      from page_types p
      left join page_type_rules r on r.workspace_id = p.workspace_id and r.id = p.set_by_rule
      -- PT24: the owner's own type, live only (apps/web/page-types-sql.mjs CUSTOM_TYPE_JOIN says the same).
      left join page_type_custom ct on ct.workspace_id = p.workspace_id and ct.id = p.custom_type_id and ct.retired_at is null
     where p.workspace_id = $1)
  select coalesce(t.path_key, v.path_key) path_key, t.url,
         coalesce(t.status, 'not_sorted') status, t.type, t.candidates,
         case when t.path_key is null then 'seen_in_visits_only' else t.not_sorted_reason end not_sorted_reason,
         t.set_by, t.set_by_label, coalesce(v.views, 0)::int views, t.custom_type_id, t.custom_type_name
    from t full join v on v.path_key = t.path_key`;

/** Every page of a workspace with its type and its page views over `window`. Unordered. */
export async function readPageTypes(
  db: PgDriver,
  workspaceId: string,
  window: VisitWindow,
  versions: RollupVersions,
  zone: string,
): Promise<PageTypeRow[]> {
  // K4: the hourly rollups are grouped into $4's days; a half-hour zone reads the events instead.
  const rows = await db.query<PageTypeRow>(READ_SQL, [workspaceId, window.from, window.to, zone, versions.events, versions.sessions]);
  if (!rows.some((r) => r.status === 'not_sorted')) return rows;
  const [site] = await db.query<{ shopify: boolean }>(
    'select coalesce(bool_or(platform_certain), false) shopify from page_types where workspace_id = $1', [workspaceId]);
  const platform = site?.shopify ? 'shopify' : null;
  return rows.map((r) => {
    if (r.status !== 'not_sorted') return r;
    const at = addressType(r.path_key, platform);
    return at ? { ...r, status: 'estimated', type: at.type, not_sorted_reason: null, set_by: 'system', set_by_label: null, from_address: true } : r;
  });
}
