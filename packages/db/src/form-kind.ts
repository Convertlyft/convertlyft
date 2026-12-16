import type { PgDriver } from './driver';
import { rebuildSet } from './rollup-rebuild';

/**
 * FORMS THAT ARE NOT FORMS (2026-10-15, owner-approved).
 *
 * The tag sends form_start / form_submit / form_abandon for ANY <form>. On a shop, two of them are
 * not what an owner means by a form: the search box (most themes wrap it in a form) and the Add to
 * cart button (Shopify wraps it in a form posting to /cart/add). Both actions already have their own
 * events — site_search and add_to_cart — so as form events they were counted twice, labelled
 * "Sent a form", mapped to the intent stage, and fired the "form being abandoned" alert on the search
 * [removed when published: a note that named a real site or a private business detail]
 *
 * So ingest stores such an event under its own key — `search_box` or `cart_button` — keeping what the
 * tag sent in `properties.form_event`. Every reader then sees real forms only, with no rule of its own,
 * and scripts/backfill-form-kinds.mjs applies the SAME rule (FORM_KIND_SQL) to the rows stored before.
 *
 * Rules, from what the tag records (form_action, field_types — never a value):
 *   cart_button  the form posts to /cart/add (any locale prefix, with or without .js)
 *   search_box   the form posts to a /search page, or it has a search field and no email or phone field
 */

const FORM_KEYS: ReadonlySet<string> = new Set(['form_start', 'form_submit', 'form_abandon']);

export type FormKind = 'search_box' | 'cart_button';

const CART_ACTION = /\/cart\/add(\.js)?\/?(\?|#|$)/i;
const SEARCH_ACTION = /\/search\/?(\?|#|$)/i;

const pathOf = (action: unknown): string => {
  if (typeof action !== 'string' || action === '') return '';
  try {
    return new URL(action, 'https://x.invalid').pathname;
  } catch {
    return '';
  }
};

/** The key a form event is stored under when it is not a real form, else null. */
export function formKind(eventKey: string, properties: Record<string, unknown> | null | undefined): FormKind | null {
  if (!FORM_KEYS.has(eventKey) || !properties) return null;
  const path = pathOf(properties.form_action);
  if (CART_ACTION.test(path)) return 'cart_button';
  const types = Array.isArray(properties.field_types) ? properties.field_types : [];
  if (SEARCH_ACTION.test(path)) return 'search_box';
  if (types.includes('search') && !types.includes('email') && !types.includes('tel')) return 'search_box';
  return null;
}

/** The same rule over an events_v2 row aliased `e`, for the backfill. Held equal to formKind by tests. */
export const FORM_KIND_SQL = `case
  when e.event_key not in ('form_start', 'form_submit', 'form_abandon') then null
  when coalesce(substring(e.properties->>'form_action' from '^(?:[a-z]+://[^/]+)?([^?#]*)'), '') ~* '/cart/add(\\.js)?/?$' then 'cart_button'
  when coalesce(substring(e.properties->>'form_action' from '^(?:[a-z]+://[^/]+)?([^?#]*)'), '') ~* '/search/?$' then 'search_box'
  when coalesce(e.properties->'field_types', '[]'::jsonb) ? 'search'
    and not coalesce(e.properties->'field_types', '[]'::jsonb) ? 'email'
    and not coalesce(e.properties->'field_types', '[]'::jsonb) ? 'tel' then 'search_box'
end`;

const STORED_AS_FORM = `e.event_key in ('form_start', 'form_submit', 'form_abandon') and (${FORM_KIND_SQL}) is not null`;

/**
 * The rows stored before ingest knew: relabel them by the same rule, keep what the tag sent in
 * form_event, clear the stage they were filed under (a search or Add to cart is not an intent step),
 * and mark each touched site's rollups stale so the writer rebuilds them from raw (reads fall back to
 * raw until it has; asked as requestRebuild asks, CVL-642: now inside 02:00–04:00 UTC, pending outside it), and the
 * days it touched dirty for the daily tables (CVL-442 S8). One statement,
 * so it lands whole or not at all. A re-run finds nothing left.
 * Dry run (apply = false) counts and writes nothing. Driven by scripts/form-kinds-backfill.ts.
 */
export async function backfillFormKinds(
  driver: Pick<PgDriver, 'query'>,
  apply: boolean,
  /** Test seam: the clock the rebuild request is read at. */
  opts: { now?: Date } = {},
): Promise<{ apply: boolean; rows: number; workspaces: string[] }> {
  const rows = apply
    ? await driver.query<{ workspace_id: string }>(
        `with u as (
           update events_v2 e set event_key = ${FORM_KIND_SQL}, stage_id = null,
             properties = coalesce(e.properties, '{}'::jsonb) || jsonb_build_object('form_event', e.event_key)
           where ${STORED_AS_FORM}
           returning e.workspace_id, e.received_at),
         s as (update rollup_state set ${rebuildSet('events_v', opts.now)} where workspace_id in (select workspace_id from u) returning 1),
         d as (insert into rollup_daily_dirty (workspace_id, day) select distinct workspace_id, (received_at at time zone 'UTC')::date from u
           on conflict (workspace_id, day) do update set marked_at = clock_timestamp() returning 1)
         select workspace_id from u`,
      )
    : await driver.query<{ workspace_id: string }>(`select e.workspace_id from events_v2 e where ${STORED_AS_FORM}`);
  return { apply, rows: rows.length, workspaces: [...new Set(rows.map((r) => r.workspace_id))].sort() };
}

/** A site's Klaviyo sign-up box as the old tag recorded it: no action, the email box plus two buttons (D22). */
const SIGNUP_BOX = `e.event_key in ('form_start', 'form_submit', 'form_abandon')
  and e.properties->>'form_action' is null and e.properties->>'field_count' = '3'
  and e.properties->'field_types' = '["email", "other", "other"]'::jsonb`;

/**
 * D22 (2026-10-16): the rows one site's sign-up box left before the tag knew it was not a form. The box
 * put the cursor in its email field by itself, so an old start means it was SHOWN; an old submit is a
 * join; an old "left unsent" cannot say whether Subscribe was tapped (it sends with JavaScript), so it
 * becomes signup_left, which no screen shows. Scoped to ONE site, checked by hand first — the
 * signature is that site's box, not a rule for every site. Same shape as backfillFormKinds.
 */
export async function backfillSignupBoxes(
  driver: Pick<PgDriver, 'query'>,
  workspaceId: string,
  apply: boolean,
  /** Test seam: the clock the rebuild request is read at. */
  opts: { now?: Date } = {},
): Promise<{ apply: boolean; rows: number }> {
  const where = `e.workspace_id = $1 and ${SIGNUP_BOX}`;
  const rows = apply
    ? await driver.query(
        `with u as (
           update events_v2 e set
             event_key = case e.event_key when 'form_start' then 'signup_seen' when 'form_submit' then 'signup_joined' else 'signup_left' end,
             stage_id = null,
             properties = coalesce(e.properties, '{}'::jsonb) || jsonb_build_object('form_event', e.event_key)
           where ${where}
           returning e.workspace_id, e.received_at),
         s as (update rollup_state set ${rebuildSet('events_v', opts.now)} where workspace_id in (select workspace_id from u) returning 1),
         d as (insert into rollup_daily_dirty (workspace_id, day) select distinct workspace_id, (received_at at time zone 'UTC')::date from u
           on conflict (workspace_id, day) do update set marked_at = clock_timestamp() returning 1)
         select workspace_id from u`,
        [workspaceId],
      )
    : await driver.query(`select 1 from events_v2 e where ${where}`, [workspaceId]);
  return { apply, rows: rows.length };
}
