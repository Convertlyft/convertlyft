/**
 * The `swaps` table (migration 0140), and the one thing that makes it real:
 * COMPILING it into the tag.
 *
 * ---------------------------------------------------------------------------
 * THE COMPILE IS THE FEATURE, NOT A CACHE
 * ---------------------------------------------------------------------------
 * `docs/DESIGN.md` §10c.3.1 forbids a network round-trip before a swap decides,
 * because that round-trip is what makes every personalisation vendor flicker.
 * So nothing reads this table at request time. Instead every write recompiles
 * the workspace's plan into `workspaces.tracker_config -> 'swaps'`, and the
 * tracker serve route (CVL-357) templates that column into
 * `/tracker.js?k=<public_key>`. By the time a visitor's browser has the tag, it
 * already has the plan.
 *
 * That is why `saveSwap`, `setSwapEnabled`, `deleteSwap` and `setSwapsPaused`
 * all end in the same call. A row that is not compiled is a row that does
 * nothing, silently — the exact failure `site-config.ts` documents at length
 * (two switches that never met), and the reason it is one function that no
 * write path can skip.
 *
 * ---------------------------------------------------------------------------
 * THE PLAN IS SERVED ON EVERY PAGE OF THE SITE, SO IT IS KEPT SMALL
 * ---------------------------------------------------------------------------
 * The compiled plan is bytes on the critical path of every request to the
 * customer's site. `MAX_LIVE_SWAPS` caps how many are baked; the row stays,
 * the room says which ones did not make it and why. A silent truncation would
 * be a swap the owner can see in the list and cannot see on their site.
 *
 * ---------------------------------------------------------------------------
 * REFUSALS RUN HERE, NOT ONLY IN THE ROOM
 * ---------------------------------------------------------------------------
 * §10c.8: "never swap anything that changes price, stock, legal text, or a
 * claim about the business." `refuseSwap` is called by `saveSwap` before any
 * row is written, so the rule holds for every caller — the room, the API, and
 * whatever asks next.
 *
 * AND IT RUNS AGAIN AT COMPILE TIME, WHICH IS NOT BELT AND BRACES.
 * A write-time check protects the writers that call it. It protects nothing
 * against a migration, a backfill, a fixture, a direct SQL edit, or an admin
 * tool somebody writes next year — every one of those puts a row in this table
 * without passing `saveSwap`, and until 2026-08-28 such a row compiled straight
 * into `/tracker.js` and ran in the browsers of that site's visitors. So
 * `compilePlan` re-validates every row it is about to bake.
 *
 * A ROW THAT FAILS DOES NOT SILENTLY VANISH. It is left out of `items` AND
 * named in `refused`, with the owner's own sentence, so the room can say which
 * rule broke and why. A swap that disappears with no reason is the failure this
 * product argues against everywhere else.
 */
import { purgeTrackerCache } from './cdn-purge';
import { refuseSwap, type Refusal } from './swap-refusals';

/** The narrow driver this file needs, same shape the other stores take. */
export interface SwapStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export type SwapPageKind = 'any' | 'exact' | 'prefix';
export type SwapChangeKind = 'text' | 'html' | 'href' | 'image' | 'class';
export type SwapTermOp = 'is' | 'is_not' | 'contains' | 'starts_with';

/** Every term a rule may read — the same list the tag evaluates, and the room
 *  renders. One definition, so a builder cannot offer what the tag ignores. */
export const SWAP_TERMS = {
  channel: {
    label: 'Where they came from',
    help: 'Direct, a search engine, an ad, social, email, or another site.',
    options: ['direct', 'organic_search', 'paid', 'social', 'email', 'referral', 'campaign', 'llm_referral'],
  },
  referrer_domain: { label: 'The site that sent them', help: 'For example instagram.com.', options: null },
  utm_source: { label: 'utm_source on the link', help: 'The campaign tag on the link they clicked.', options: null },
  utm_medium: { label: 'utm_medium on the link', help: 'The campaign tag on the link they clicked.', options: null },
  utm_campaign: { label: 'utm_campaign on the link', help: 'The campaign tag on the link they clicked.', options: null },
  ad_click: {
    label: 'Arrived from an ad click',
    help: 'A Google, Meta, TikTok, LinkedIn or Microsoft click identifier on the address.',
    options: ['yes', 'no'],
  },
  seen_before: {
    label: 'Has been here before',
    help: 'This browser has loaded a page of your site with the tag on it at least once before.',
    options: ['yes', 'no'],
  },
  did_event: {
    label: 'Has already done something',
    help: 'One of the things your site already reports — a signup, a purchase. Counted from the visit it happened on.',
    options: null,
  },
  device: {
    label: 'The size of their window',
    help: 'Under 640px wide is a phone, under 1024px a tablet, wider a desktop. It is the window, not the device.',
    options: ['mobile', 'tablet', 'desktop'],
  },
  landing_path: { label: 'The page they are on', help: 'The path, for example /pricing.', options: null },
} as const;

export type SwapTermId = keyof typeof SWAP_TERMS;

export const SWAP_TERM_IDS = Object.keys(SWAP_TERMS) as readonly SwapTermId[];

export function isSwapTermId(value: unknown): value is SwapTermId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SWAP_TERMS, value);
}

/**
 * WHAT WE CANNOT OFFER, AND WHY — printed in the room beside what we can.
 *
 * §10c.2's table lists country as "cached from the last visit; otherwise
 * unavailable pre-paint". NOTHING in this product caches a country on the
 * client: it is derived from the request at ingest and never written back. So
 * offering it would be offering a rule that quietly never matches, which is
 * worse than not offering it. Same for anything that needs a lookup.
 */
export const SWAP_TERMS_WE_CANNOT_OFFER: ReadonlyArray<{ what: string; because: string }> = [
  {
    what: 'Which country they are in',
    because:
      'We work that out from the request when the visit is recorded, and nothing sends it back to the browser. ' +
      'A rule the page cannot answer on its own would need a round trip, and a round trip is what makes a swap flicker.',
  },
  {
    what: 'Anything from your CRM, your ad accounts or your shop',
    because:
      'A swap decides before your page paints, with no request. Anything we would have to go and ask for cannot be ' +
      'part of that decision.',
  },
  {
    what: 'What this person did in an earlier visit, beyond the list above',
    because: 'The tag remembers only the things a rule of yours asks it to remember. Nothing else is kept in the browser.',
  },
];

export interface SwapTerm {
  readonly t: SwapTermId;
  readonly op: SwapTermOp;
  readonly v: string;
}

export interface SwapRow {
  id: string;
  workspace_id: string;
  name: string;
  page_kind: SwapPageKind;
  page_value: string;
  element_selector: string;
  change_kind: SwapChangeKind;
  change_value: string;
  audience_kind: string;
  audience: SwapTerm[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
  /** Migration 0143. Null on a plain swap, which is the common case and the
   *  one this product has always served. */
  experiment_id?: string | null;
  arm?: string | null;
  is_control?: boolean | null;
  /** Carried alongside the row by the reader that joins the experiment; not a
   *  column on `swaps`. */
  arms_split?: number[] | null;
  /** G3: the joined experiment's status. An arm is baked only while `running`. */
  experiment_status?: 'draft' | 'running' | 'stopped' | null;
}

/**
 * How many swaps are baked into the tag at once.
 *
 * Not a licensing limit — a bytes-on-every-page limit. Ten rules of a few
 * hundred bytes each is well inside the noise beside the artifact itself; a
 * hundred would not be. The room says when a row is over the line.
 */
export const MAX_LIVE_SWAPS = 10;

// G3: the experiment an arm belongs to travels with the row. Before this the
// reader carried none of it, so `compilePlan` never baked an `exp` block and no
// arm of any test ever reached a visitor.
const COLUMNS = `
  s.id, s.workspace_id, s.name, s.page_kind, s.page_value, s.element_selector,
  s.change_kind, s.change_value, s.audience_kind, s.audience, s.enabled,
  s.experiment_id, s.arm, s.is_control, e.arms_split, e.status AS experiment_status,
  to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`;

// A test's arms are written in one statement and share created_at, so the tie is broken control
// first, then by arm: before, it fell to the random id, and the plan's order changed bake to bake.
export async function listSwaps(db: SwapStore, workspaceId: string): Promise<SwapRow[]> {
  return db.query<SwapRow>(
    `SELECT ${COLUMNS} FROM swaps s LEFT JOIN swap_experiments e ON e.id = s.experiment_id
      WHERE s.workspace_id = $1 ORDER BY s.created_at ASC, s.is_control DESC NULLS LAST, s.arm ASC NULLS LAST, s.id ASC`,
    [workspaceId],
  );
}

export async function swapsPausedAt(db: SwapStore, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ paused: string | null }>(
    `SELECT to_char(swaps_paused_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS paused
       FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return rows[0]?.paused ?? null;
}

// ---------------------------------------------------------------------------
// Compiling
// ---------------------------------------------------------------------------

/** Exactly the shape `packages/tracker/src/swap-plan.ts` reads. */
export interface CompiledPlan {
  v: 1;
  items: Array<{
    id: string;
    name: string;
    on: { kind: SwapPageKind; value?: string };
    el: string;
    do: { kind: SwapChangeKind; value: string };
    who: { kind: 'rule'; all: SwapTerm[] };
    /**
     * THE EXPERIMENT THIS ITEM IS AN ARM OF, absent on a plain swap — which is
     * a one-arm experiment at 100% with no control, and needs none of this
     * (D12). A plan with no `exp` anywhere is byte-identical in behaviour to
     * the plan this product has always served.
     *
     * `control: true` is the load-bearing one. The tag must evaluate the
     * audience AND the selector for a control visitor and then change NOTHING,
     * so both arms are counted by the same test (D6). Without it the control
     * has no denominator and the experiment measures page composition rather
     * than copy.
     */
    exp?: { id: string; arm: string; split: number[]; control: boolean };
  }>;
  watch: string[];
  /**
   * Rows that are STORED but must not be SERVED, and the owner's reason.
   *
   * Never sent to the tag — `readPlan` reads `v`, `items` and `watch` and
   * nothing else, and this is not baked into `tracker_config`. It exists so the
   * room can tell an owner that a rule of theirs is not on their site, and say
   * which one and why.
   */
  refused: Array<{ id: string; name: string; because: string; field: Refusal['field'] }>;
}

/**
 * The rows a tag would act on, and the plan they compile to.
 *
 * Pure, and separated from the write so a test can assert what a given set of
 * rows produces without a database, and so the room can show the owner the
 * same answer the tag will get.
 */
export function compilePlan(rows: readonly SwapRow[], paused: boolean): CompiledPlan {
  const refused: CompiledPlan['refused'] = [];
  const eligible: SwapRow[] = [];

  // EVERY ROW IS RE-READ HERE, whatever wrote it. A row that came in through
  // `saveSwap` has already passed this and pays a few microseconds; a row that
  // came in any other way is caught before it reaches a visitor's browser.
  for (const r of rows) {
    // Disabled is the owner's own choice, not a refusal — saying "we refused
    // this" about a switch they turned off themselves would be a lie.
    if (!r.enabled) continue;
    // G3: a test's arm is live only while its test runs — a draft is previewed
    // by its owner, a stopped test is over. Neither is a refusal.
    if (r.experiment_id && r.experiment_status !== 'running') continue;
    if (r.audience_kind !== 'rule') {
      refused.push({
        id: r.id,
        name: r.name,
        field: 'audience',
        because:
          'This swap is a split test, and split tests are not running yet, so it is not on your site. ' +
          'Nothing has been lost — it will start working when splits do.',
      });
      continue;
    }
    if (!Array.isArray(r.audience)) {
      refused.push({
        id: r.id,
        name: r.name,
        field: 'audience',
        because:
          'We could not read who this swap is for, so it is not on your site. Open it and choose who it is ' +
          'for again — we will not guess, because the wrong guess is showing it to everybody.',
      });
      continue;
    }
    const refusal = refuseSwap({
      name: r.name,
      elementSelector: r.element_selector,
      changeKind: r.change_kind,
      changeValue: r.change_value,
    });
    if (refusal) {
      refused.push({ id: r.id, name: r.name, field: refusal.field, because: refusal.because });
      continue;
    }
    eligible.push(r);
  }

  if (paused) return { v: 1, items: [], watch: [], refused };
  const live = eligible.slice(0, MAX_LIVE_SWAPS);
  const watch = new Set<string>();
  const items = live.map((r) => {
    const all = Array.isArray(r.audience) ? r.audience : [];
    for (const term of all) {
      if (term && term.t === 'did_event' && typeof term.v === 'string' && term.v !== '') watch.add(term.v);
    }
    return {
      id: r.id,
      name: r.name,
      on: r.page_kind === 'any' ? { kind: 'any' as const } : { kind: r.page_kind, value: r.page_value },
      el: r.element_selector,
      do: { kind: r.change_kind, value: r.change_value },
      who: { kind: 'rule' as const, all },
      // BAKED ONLY WHEN THE ROW IS AN ARM. A plain swap carries no `exp` key at
      // all rather than a null one: this object is bytes on every page of the
      // customer's site, and a key that means "not applicable" is paid for by
      // every visitor to every site that has no experiments.
      ...(r.experiment_id
        ? {
            exp: {
              id: r.experiment_id,
              arm: r.arm ?? 'v1',
              split: r.arms_split ?? [50, 50],
              control: r.is_control === true,
            },
          }
        : {}),
    };
  });
  return { v: 1, items, watch: [...watch], refused };
}

/**
 * Write the plan into the column the tag is served from — or remove the key
 * entirely when there is nothing to do.
 *
 * REMOVING rather than baking an empty plan matters: `tracker_config` is what
 * `/tracker.js?k=` templates into the artifact on EVERY request to the
 * customer's site, so an empty `{"swaps":{"v":1,"items":[],"watch":[]}}` would
 * be bytes on every page of a site that has no swaps.
 *
 * `||` merges rather than replaces, because this column also carries
 * `skip_paths`, `mask_paths` and the capture flags (CVL-357). A write that
 * replaced it would turn those off without anybody asking.
 */
export async function compileAndBake(db: SwapStore, workspaceId: string): Promise<CompiledPlan> {
  const [rows, paused] = await Promise.all([listSwaps(db, workspaceId), swapsPausedAt(db, workspaceId)]);
  const plan = compilePlan(rows, paused !== null);
  if (plan.items.length === 0) {
    await db.query(
      `UPDATE workspaces
          SET tracker_config = coalesce(tracker_config, '{}'::jsonb) - 'swaps'
        WHERE id = $1`,
      [workspaceId],
    );
    await purgeTrackerCache(workspaceId);
    return plan;
  }
  await db.query(
    `UPDATE workspaces
        SET tracker_config = coalesce(tracker_config, '{}'::jsonb) || jsonb_build_object('swaps', $2::jsonb)
      WHERE id = $1`,
    // `refused` is for the ROOM, not the tag: it carries owner-facing sentences
    // and would be bytes on every page of the site for a swap that is not on it.
    [workspaceId, JSON.stringify({ v: plan.v, items: plan.items, watch: plan.watch })],
  );
  // G2: the CDN copy of the tag goes now, so the next page view has this plan.
  await purgeTrackerCache(workspaceId);
  return plan;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface SaveSwapInput {
  readonly id?: string | null;
  readonly name: string;
  readonly pageKind: SwapPageKind;
  readonly pageValue: string;
  readonly elementSelector: string;
  readonly changeKind: SwapChangeKind;
  readonly changeValue: string;
  /**
   * WHO, and `null` MEANS "NOT STATED" — never "everybody".
   *
   * `0140_swaps.sql` names the distinction in the column comment: "An empty
   * array is everybody ... and is not the same thing as a missing rule." Until
   * 2026-08-28 this field was `readonly SwapTerm[]` and `saveSwap` wrote
   * `input.audience ?? []`, so an update that simply omitted the key replaced a
   * targeted rule with EVERYBODY, recompiled, and had it live in
   * `tracker_config` before the response returned — no refusal, no notice, and
   * the room's own description of that swap silently wrong.
   *
   * Note the asymmetry that made it an oversight rather than a decision: an
   * UNRECOGNISED term is refused (`swap-routes.ts`) precisely so a swap cannot
   * silently never fire. Silently firing for everyone is the worse direction of
   * the same mistake and was unguarded.
   *
   * So: `null` on an update leaves the stored rule exactly as it was, and `null`
   * on a create is refused. An owner who means everybody sends `[]` and has
   * therefore said so.
   */
  readonly audience: readonly SwapTerm[] | null;
  readonly createdBy?: string | null;
  /**
   * WHETHER A NEW SWAP IS LIVE THE MOMENT IT IS SAVED. Defaults to true, which
   * is what the column has always defaulted to and what the room relies on.
   *
   * ON CREATE ONLY, and deliberately ignored on update — for the reason
   * `audience` above documents at length: a field that silently flips a switch
   * on an update is how a targeted rule became "everybody" and was live in
   * `tracker_config` before the response returned. Enabling and disabling has
   * its own call (`setSwapEnabled`), which is the one place that decision is
   * made and audited.
   *
   * IT EXISTS FOR THE AGENT (2026-08-31). A swap Ask writes lands DISABLED —
   * design D4: a swap puts model-written words on a customer's live homepage,
   * and that is the one change a toggle cannot undo after visitors have read
   * it. Doing that as save-then-disable would bake the swap into the tag and
   * unbake it a moment later, which is a window where real people see copy
   * nobody approved. One insert, correct from the start.
   */
  readonly enabled?: boolean;
}

export type SaveSwapResult = { ok: true; id: string } | { ok: false; refusal: Refusal };

/**
 * Create or update one swap, then recompile.
 *
 * The refusal runs FIRST and returns the owner's own sentence. Nothing is
 * written when it fires, so a refused change cannot exist as a disabled row
 * somebody enables later.
 */
export async function saveSwap(
  db: SwapStore,
  workspaceId: string,
  input: SaveSwapInput,
): Promise<SaveSwapResult> {
  const refusal = refuseSwap({
    name: input.name,
    elementSelector: input.elementSelector,
    changeKind: input.changeKind,
    changeValue: input.changeValue,
  });
  if (refusal) return { ok: false, refusal };

  const stated = input.audience ?? null;
  if (stated === null && !input.id) {
    return {
      ok: false,
      refusal: {
        field: 'audience',
        because:
          'Say who this swap is for before we put it on your site. An empty list means everybody, and that ' +
          'is a thing to choose rather than a thing we assume.',
      },
    };
  }
  const audience = stated === null ? null : JSON.stringify(stated);
  const pageValue = input.pageKind === 'any' ? '' : input.pageValue;

  const rows = input.id
    ? audience === null
      ? // THE AUDIENCE COLUMN IS NOT IN THIS STATEMENT AT ALL. Not `audience =
        // coalesce($9, audience)` — a null bound parameter is exactly what the
        // widening bug looked like, and leaving the column out of the SQL is the
        // version that cannot be re-broken by a later edit to the parameter list.
        await db.query<{ id: string }>(
          `UPDATE swaps
              SET name = $3, page_kind = $4, page_value = $5, element_selector = $6,
                  change_kind = $7, change_value = $8, updated_at = now()
            WHERE id = $2 AND workspace_id = $1
            RETURNING id`,
          [
            workspaceId,
            input.id,
            input.name,
            input.pageKind,
            pageValue,
            input.elementSelector,
            input.changeKind,
            input.changeValue,
          ],
        )
      : await db.query<{ id: string }>(
          `UPDATE swaps
              SET name = $3, page_kind = $4, page_value = $5, element_selector = $6,
                  change_kind = $7, change_value = $8, audience = $9::jsonb, updated_at = now()
            WHERE id = $2 AND workspace_id = $1
            RETURNING id`,
          [
            workspaceId,
            input.id,
            input.name,
            input.pageKind,
            pageValue,
            input.elementSelector,
            input.changeKind,
            input.changeValue,
            audience,
          ],
        )
    : await db.query<{ id: string }>(
        `INSERT INTO swaps
           (workspace_id, name, page_kind, page_value, element_selector,
            change_kind, change_value, audience_kind, audience, created_by, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'rule', $8::jsonb, $9, $10)
         RETURNING id`,
        [
          workspaceId,
          input.name,
          input.pageKind,
          pageValue,
          input.elementSelector,
          input.changeKind,
          input.changeValue,
          audience,
          input.createdBy ?? null,
          input.enabled ?? true,
        ],
      );

  const id = rows[0]?.id;
  if (!id) {
    return {
      ok: false,
      refusal: { field: 'element', because: 'We could not find that swap on this site any more.' },
    };
  }
  await compileAndBake(db, workspaceId);
  return { ok: true, id };
}

export async function setSwapEnabled(
  db: SwapStore,
  workspaceId: string,
  swapId: string,
  enabled: boolean,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE swaps SET enabled = $3, updated_at = now()
      WHERE id = $2 AND workspace_id = $1 RETURNING id`,
    [workspaceId, swapId, enabled],
  );
  if (rows.length === 0) return false;
  await compileAndBake(db, workspaceId);
  return true;
}

export async function deleteSwap(db: SwapStore, workspaceId: string, swapId: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `DELETE FROM swaps WHERE id = $2 AND workspace_id = $1 RETURNING id`,
    [workspaceId, swapId],
  );
  if (rows.length === 0) return false;
  await compileAndBake(db, workspaceId);
  return true;
}

/**
 * THE OFF SWITCH. One press, everything, and reversible.
 *
 * Pausing compiles to no plan, so the key is removed from `tracker_config` and
 * the next tag served carries nothing at all — no swap, and no swap engine
 * decision either. Clearing it restores every row's own `enabled` untouched,
 * which is the whole reason this is a workspace timestamp rather than a bulk
 * update of the rows.
 */
export async function setSwapsPaused(
  db: SwapStore,
  workspaceId: string,
  paused: boolean,
): Promise<string | null> {
  await db.query(
    `UPDATE workspaces SET swaps_paused_at = ${paused ? 'now()' : 'NULL'} WHERE id = $1`,
    [workspaceId],
  );
  await compileAndBake(db, workspaceId);
  return swapsPausedAt(db, workspaceId);
}
