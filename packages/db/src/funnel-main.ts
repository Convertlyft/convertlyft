/**
 * CVL-388 S16 — THE MAIN FUNNEL, NEEDS FIXING, AND THE ONE STEP MAP.
 *
 * Every site opens Funnels on a main funnel set up for its site type (owner grill 2026-10-17;
 * research/funnels.md "Default funnel per business type"), a saved funnel that names an event the
 * site has never sent says "Needs fixing" instead of counting zero, and every measurer reads a saved
 * step through `compilerSteps`. The saves themselves stay in funnels.ts.
 */
import {
  insertSteps,
  funnelOf,
  listFunnels,
  neverSent,
  sentEventKeys,
  VISIT_STEP,
  sentForSteps,
  stepList,
  type FunnelDriver,
  type FunnelStep,
  type NormalisedStep,
  type WorkspaceFunnel,
} from './funnels';
import type { SiteType } from './page-types/site-type';
import { FUNNEL_WORDS } from './owner-words';

/** What the main funnel is called. One per site; the glossary says "Main funnel". */
export const MAIN_FUNNEL_NAME = FUNNEL_WORDS.mainFunnel;

export interface MainFunnelStep {
  eventKey: string;
  pageType?: string;
  orEventKeys?: string[];
}

/** The events that are a result, by site type, in the order a step names them. A shop's result
 *  steps are its own ladder (cart → checkout → payment → bought), each its own step. */
const RESULT_KEYS: Readonly<Record<Exclude<SiteType, 'shop'>, readonly string[]>> = {
  service: ['contact_click', 'form_submit'],
  lead_gen: ['contact_click', 'form_submit'],
  saas: ['form_submit', 'purchase'],
  content: ['signup_joined', 'form_submit'],
};
const SHOP_LADDER = ['add_to_cart', 'checkout_start', 'payment_info', 'purchase'] as const;
/** The page group a site type's middle step is, when the site has pages sorted as it. */
const MIDDLE_PAGE: Readonly<Record<SiteType, string | null>> = {
  shop: 'product',
  service: 'service',
  lead_gen: 'service',
  saas: 'pricing',
  content: null,
};

/**
 * THE MAIN FUNNEL A SITE OF THIS TYPE GETS (research/funnels.md, "Default funnel per business type"):
 *
 *   service, lead-gen  Visited → Saw a service page → Got in touch (a contact tap or a form sent)
 *   shop               Visited → Viewed a product → Added to cart → Started checkout
 *                      → Entered payment details → Bought
 *   saas               Visited → Saw pricing → Sent a form or bought
 *   content            Visited → Joined your email list or sent a form
 *
 * Built ONLY from events the site has sent (`sent`) and page groups it has pages sorted as
 * (`typedPages`): a step that can never count is left out, never stood in for. No result the site
 * sends = no main funnel (null), because a funnel that ends nowhere answers nothing.
 */
export function mainFunnelPlan(
  type: SiteType | null,
  sent: ReadonlySet<string>,
  typedPages: ReadonlySet<string>,
): { name: string; steps: MainFunnelStep[] } | null {
  if (type === null || !sent.has('pageview')) return null;
  const results: MainFunnelStep[] = [];
  if (type === 'shop') {
    for (const key of SHOP_LADDER) if (sent.has(key)) results.push({ eventKey: key });
  } else {
    const keys = RESULT_KEYS[type].filter((k) => sent.has(k));
    if (keys.length > 0) results.push(keys.length === 1 ? { eventKey: keys[0]! } : { eventKey: keys[0]!, orEventKeys: keys.slice(1) });
  }
  if (results.length === 0) return null;
  const middle = MIDDLE_PAGE[type];
  const page: MainFunnelStep[] = middle !== null && typedPages.has(middle) ? [{ eventKey: 'pageview', pageType: middle }] : [];
  // Step 1 is every visit Home counts ("Visited"), so the main funnel starts from the same number as Home.
  return { name: MAIN_FUNNEL_NAME, steps: [{ eventKey: VISIT_STEP }, ...page, ...results] };
}

const asNormalised = (steps: MainFunnelStep[]): NormalisedStep[] =>
  steps.map((s) => ({
    id: null,
    eventKey: s.eventKey,
    pathContains: null,
    pathMatch: 'contains',
    method: null,
    pageType: s.pageType ?? null,
    orEventKeys: s.orEventKeys ?? null,
  }));

/**
 * The site's main funnel, set up (or brought in line with its site type) when needed, else as it is.
 *
 * Called only where the site type is written (page-types/site-type.ts: Settings, cvl_set_site_type, the
 * page-types job's passes), never by a read (S16-2: a read must not write). Cheap when nothing
 * changed: one site-type read and the list. The steps are read again only when the funnel is missing
 * or the site type moved.
 * ponytail: steps are not refreshed when a site starts sending a NEW result event (payment_info a
 * month later); a site-type change or a delete of the row rebuilds it. Add a refresh when that bites.
 * No transaction (the connect driver has none): the steps are written before the type, and a main
 * funnel with no steps is never "up to date", so a crash between writes is repaired by the next write.
 */
export async function ensureMainFunnel(db: FunnelDriver, workspaceId: string): Promise<WorkspaceFunnel | null> {
  const [typeRow] = await db.query<{ type: SiteType | null }>(
    `SELECT type FROM site_types WHERE workspace_id = $1 AND status IN ('confirmed', 'estimated')`,
    [workspaceId],
  );
  const type = typeRow?.type ?? null;
  const current = (await listFunnels(db, workspaceId)).find((f) => f.defaultFor !== null) ?? null;
  // Up to date only with its steps in: a main funnel left empty by a crash between writes is rebuilt.
  if (type === null || (current?.defaultFor === type && current.steps.length > 0)) return current;

  const [sent, typed] = await Promise.all([
    sentEventKeys(db, workspaceId),
    db.query<{ type: string }>(
      `SELECT DISTINCT type FROM page_types WHERE workspace_id = $1 AND status IN ('confirmed', 'estimated') AND type IS NOT NULL`,
      [workspaceId],
    ),
  ]);
  const plan = mainFunnelPlan(type, new Set(sent), new Set(typed.map((r) => r.type)));
  if (plan === null) return current;
  const steps = asNormalised(plan.steps);

  if (current !== null) {
    // The steps first and the type last: a crash in between leaves the old type, so the next read rebuilds.
    try {
      await db.exec('DELETE FROM funnel_steps WHERE funnel_id = $1', [current.id]);
      await insertSteps(db, current.id, steps, 0);
    } catch (error) {
      // Two reads rebuilding at once collide on (funnel_id, position); the other one's steps stand.
      const after = await funnelOf(db, workspaceId, current.id);
      if (after && after.steps.length > 0) return after;
      throw error;
    }
    await db.exec('UPDATE funnels SET default_for = $1 WHERE id = $2 AND workspace_id = $3', [type, current.id, workspaceId]);
    return funnelOf(db, workspaceId, current.id);
  }
  let funnelId: string;
  try {
    const created = await db.query<{ id: string }>(
      `INSERT INTO funnels (workspace_id, name, kind, source, default_for) VALUES ($1, $2, 'steps', 'seed', $3) RETURNING id`,
      [workspaceId, plan.name, type],
    );
    funnelId = created[0]!.id;
  } catch (error) {
    // Two first reads at once: funnels_one_default_per_workspace let one of them in.
    const winner = (await listFunnels(db, workspaceId)).find((f) => f.defaultFor !== null);
    if (winner) return winner;
    throw error;
  }
  await insertSteps(db, funnelId, steps, 0);
  return funnelOf(db, workspaceId, funnelId);
}

export interface FunnelHealth {
  /** The never-sent events, in step order. */
  keys: string[];
  /** One sentence the owner can act on. */
  reason: string;
}

/**
 * Every funnel, each with `needsFixing`: null when every step names an event the site has sent,
 * else the never-sent events and the reason in words. Such a funnel is shown under "Needs fixing",
 * never as a funnel that counts zero.
 */
export async function listFunnelsWithHealth(
  db: FunnelDriver,
  workspaceId: string,
): Promise<Array<WorkspaceFunnel & { needsFixing: FunnelHealth | null }>> {
  const [funnels, sentList] = await Promise.all([listFunnels(db, workspaceId), sentEventKeys(db, workspaceId)]);
  return funnels.map((f) => {
    if (f.kind !== 'steps') return { ...f, needsFixing: null };
    const { keys, at } = neverSent(f.steps, sentForSteps(f.steps, sentList, f.source));
    if (keys.length === 0) return { ...f, needsFixing: null };
    const one = at.length === 1;
    const reason = `Step${one ? '' : 's'} ${stepList(at)} use${one ? 's' : ''} ${keys.length === 1 ? 'an event' : 'events'} this site has never sent (${keys.join(', ')}), so this funnel can never count anyone.`;
    return { ...f, needsFixing: { keys, reason } };
  });
}

/** A saved step in the funnel compiler's shape (apps/web/explore-sql.mjs buildFunnelSql). Every
 *  measurer — the Funnels page, cvl_funnel_report, the insight job — goes through this one map, so a
 *  page-group or any-of step can never be counted as a plain one somewhere. */
export interface CompilerStep {
  event: string;
  path: string | null;
  method: string | null;
  page_type?: string;
  or?: string[];
  /** CVL-821: present only on a section step; a contains step compiles (and keys its stored days) as before. */
  match?: 'section';
}

export function compilerSteps(
  steps: ReadonlyArray<Pick<FunnelStep, 'eventKey' | 'pathContains' | 'method'> & Partial<Pick<FunnelStep, 'pageType' | 'orEventKeys' | 'pathMatch'>>>,
): CompilerStep[] {
  return steps.map((s) => ({
    event: s.eventKey,
    path: s.pathContains,
    method: s.method,
    ...(s.pathMatch === 'section' && s.pathContains ? { match: 'section' as const } : {}),
    ...(s.pageType ? { page_type: s.pageType } : {}),
    ...(s.orEventKeys && s.orEventKeys.length > 0 ? { or: [...s.orEventKeys] } : {}),
  }));
}

export interface FunnelVerdict {
  /** "1 of 3 visits (33%) reached the last step. Most lost between step 2 and step 3: 1 of 2 did not go on." */
  sentence: string;
  /** The move that lost the biggest SHARE of its people (ties: the one that lost more), 1-based. The
   *  Funnels page's own rule (apps/web/src/dashboard/internals/funnelInsights.js mostLost, held equal
   *  by packages/db/tests/funnel-verdict.test.ts). */
  mostLost: { from_position: number; to_position: number; of: number; lost: number } | null;
}

/** A move that started with fewer people than this is never "most lost" (the insight gate; the page's
 *  apps/web/src/dashboard/internals/funnelInsights.js MOST_LOST_MIN_PEOPLE, held equal by a test). */
export const MOST_LOST_MIN_PEOPLE = 30;

/** The answer line for a counted funnel, in people, from the counts alone. Null when nobody did
 *  step 1 or the funnel has one step: there is nothing to say a rate of. */
export function funnelVerdict(counts: readonly number[]): FunnelVerdict | null {
  const first = counts[0] ?? 0;
  if (counts.length < 2 || !(first > 0)) return null;
  const last = counts[counts.length - 1] ?? 0;
  let best: { i: number; lost: number; share: number } | null = null;
  for (let i = 0; i < counts.length - 1; i += 1) {
    const from = counts[i] ?? 0;
    const lost = Math.max(from - (counts[i + 1] ?? 0), 0);
    if (!(from >= MOST_LOST_MIN_PEOPLE) || lost <= 0) continue;
    const share = lost / from;
    if (!best || share > best.share || (share === best.share && lost > best.lost)) best = { i, lost, share };
  }
  const pct = Math.round((last / first) * 100);
  const reached = `${last} of ${first} ${first === 1 ? 'visit' : 'visits'} (${pct === 0 && last > 0 ? '<1' : pct}%) reached the last step.`;
  if (!best) return { sentence: reached, mostLost: null };
  const of = counts[best.i]!;
  return {
    sentence: `${reached} Most lost between step ${best.i + 1} and step ${best.i + 2}: ${best.lost} of ${of} did not go on.`,
    mostLost: { from_position: best.i + 1, to_position: best.i + 2, of, lost: best.lost },
  };
}
