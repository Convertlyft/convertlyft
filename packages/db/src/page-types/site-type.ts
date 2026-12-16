import type { PgDriver } from '../driver';
import type { VendorCall, VendorCallFacts } from '../vendor-calls';
import { ensureMainFunnel } from '../funnel-main';
import { fitStageStepsToSiteType } from '../stage-default';
import { captureAndSend } from '../server-errors';
import { PAGE_TYPES, PAGE_TYPE_LABELS, type PageType } from './types';

/**
 * YOUR SITE'S TYPE (Page types epic, slice PT27; 0325 site_types).
 *
 * What kind of site a workspace is — shop, service, lead_gen, saas or content — read FIRST, at no
 * cost, from the page types the store holds (its Confirmed and Estimated pages: the mix):
 *
 *   shop      a Shopify store (its platform conventions typed pages), or ≥ SHOP_PAGES product and
 *             category pages making ≥ 30% of the typed pages;
 *   saas      a pricing page and a sign-up page, on a site selling few products;
 *   content   at least half the pages are blog posts or blog lists, nothing sold, no service pages;
 *   service   service pages and a booking page;
 *   UNCLEAR   service pages and a big blog (service or content); service, contact or pricing pages
 *             without a booking page (service or lead-gen: the mix cannot tell a business that sells
 *             its services from one that wants an enquiry); any other two signals.
 *
 * A clear mix is Estimated, with a reason line of page-type counts ("Most pages are products on a
 * Shopify store: 167 of 180 are product or category pages."). An unclear one asks ONE site-level
 * question (the injected `ask`, the metered client's boundAskClosed in scripts/page-types-cron.ts):
 * the page-type counts and the platform, never an address, page text or a visitor fact. An answer
 * among the two candidates is Estimated; anything else — no answer, another type — is Needs you, the
 * two candidates in the fixed order, for the owner to answer in one click. Every call, a failed one
 * included, is one vendor_calls row under SITE_TYPE_FEATURE, billed to Convertlyft (0314), never to
 * the customer's credits.
 *
 * INCREMENTAL. The mix a type was read from is kept (site_types.mix): the same mix reads nothing
 * again. A material change (mixMoved) reads it again, free; the question is asked again only when
 * the new mix is still unclear AND it moved from the one last asked about (asked_mix) — so at most one
 * call per workspace per material change. Fewer than MIN_PAGES typed pages say nothing yet.
 *
 * The owner, a teammate (POST /connect/page-types/site-type) or a connected app (cvl_set_site_type)
 * confirms it, attributed; the job never overwrites a confirmed type.
 *
 * THE WORDS. The reason line says what the pages are, never how the type was reached.
 */

/** The five, in the fixed order (needs-you candidates are sorted by it). 0325's CHECK lists them. */
export const SITE_TYPES = ['shop', 'service', 'lead_gen', 'saas', 'content'] as const;
export type SiteType = (typeof SITE_TYPES)[number];

export const SITE_TYPE_STATUSES = ['confirmed', 'estimated', 'needs_you'] as const;
export type SiteTypeStatus = (typeof SITE_TYPE_STATUSES)[number];

/** The owner's names; the room's copy (apps/web/src/dashboard/internals/siteTypeCopy.js) is held equal. */
export const SITE_TYPE_LABELS: Readonly<Record<SiteType, string>> = Object.freeze({
  shop: 'Shop',
  service: 'Service business',
  lead_gen: 'Lead-gen site',
  saas: 'SaaS',
  content: 'Content site',
});

/** In a sentence: "Your site is a shop". */
export const SITE_TYPE_ONE: Readonly<Record<SiteType, string>> = Object.freeze({
  shop: 'a shop',
  service: 'a service business',
  lead_gen: 'a lead-gen site',
  saas: 'a SaaS product',
  content: 'a content site',
});

/** The vendor_calls feature of the one site-level question. */
export const SITE_TYPE_FEATURE = 'site-type';
/** Fewer typed pages than this say nothing about a site. */
export const MIN_PAGES = 3;
/** At least this many product and category pages make a shop (with SHOP_SHARE of the pages). */
export const SHOP_PAGES = 3;
const SHOP_SHARE = 0.3;
/** A type's share of the typed pages moving this much is a material change. */
export const MIX_SHARE_MOVE = 0.05;

/** The page types a site is made of: Confirmed and Estimated pages by type, and whether it is a Shopify store. */
export interface SiteMix {
  pages: number;
  shopify: boolean;
  types: Partial<Record<PageType, number>>;
}

export type Derived =
  | { clear: true; type: SiteType; reason: string }
  | { clear: false; candidates: [SiteType, SiteType]; reason: string };

const ORDER = new Map<string, number>(SITE_TYPES.map((t, i) => [t, i]));
const ordered = (a: SiteType, b: SiteType): [SiteType, SiteType] => (ORDER.get(a)! < ORDER.get(b)! ? [a, b] : [b, a]);
const nOf = (mix: SiteMix, ...types: PageType[]) => types.reduce((n, t) => n + (mix.types[t] ?? 0), 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The groups the reason line names, in the order a tie is told. */
const SENTENCE_GROUPS: ReadonlyArray<{ types: PageType[]; one: string; many: string }> = [
  { types: ['product', 'category_listing'], one: 'product or category page', many: 'product or category pages' },
  { types: ['service'], one: 'service page', many: 'service pages' },
  { types: ['booking'], one: 'booking page', many: 'booking pages' },
  { types: ['contact'], one: 'contact page', many: 'contact pages' },
  { types: ['pricing'], one: 'pricing page', many: 'pricing pages' },
  { types: ['signup'], one: 'sign-up page', many: 'sign-up pages' },
  { types: ['blog_post', 'blog_index'], one: 'blog page', many: 'blog pages' },
];

/** "It has 11 service pages, 3 blog pages, 1 contact page and 1 pricing page, of 19 pages with a type." — the largest four. */
export function mixSentence(mix: SiteMix): string {
  const parts = SENTENCE_GROUPS
    .map((g, i) => ({ g, i, n: nOf(mix, ...g.types) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, 4)
    .map((x) => plural(x.n, x.g.one, x.g.many));
  if (parts.length === 0) return `It has ${plural(mix.pages, 'page', 'pages')} with a type.`;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `It has ${list}, of ${plural(mix.pages, 'page', 'pages')} with a type.`;
}

/** The site's type from its mix, or null when it has too few typed pages to say. Pure. */
export function deriveSiteType(mix: SiteMix): Derived | null {
  const m = mix.pages;
  if (m < MIN_PAGES) return null;
  const shop = nOf(mix, 'product', 'category_listing');
  const blog = nOf(mix, 'blog_post', 'blog_index');
  const service = nOf(mix, 'service');
  const booking = nOf(mix, 'booking');
  const contact = nOf(mix, 'contact');
  const pricing = nOf(mix, 'pricing');
  const signup = nOf(mix, 'signup');

  if (mix.shopify && shop > 0) {
    return {
      clear: true, type: 'shop',
      reason: shop * 2 > m
        ? `Most pages are products on a Shopify store: ${shop} of ${m} are product or category pages.`
        : `It is a Shopify store: ${shop} of ${m} pages are product or category pages.`,
    };
  }
  if (shop >= SHOP_PAGES && shop >= SHOP_SHARE * m) {
    return { clear: true, type: 'shop', reason: `${shop} of ${m} pages are product or category pages.` };
  }
  if (pricing > 0 && signup > 0 && shop < 0.1 * m) {
    return { clear: true, type: 'saas', reason: 'It has a pricing page and a sign-up page.' };
  }
  if (blog * 2 >= m && service === 0 && booking === 0 && shop === 0) {
    return { clear: true, type: 'content', reason: `${blog} of ${m} pages are blog posts or blog lists.` };
  }
  if (service > 0 && booking > 0) {
    return { clear: true, type: 'service', reason: `It has ${plural(service, 'service page', 'service pages')} and a booking page.` };
  }
  const reason = mixSentence(mix);
  if (service > 0 && blog * 2 >= m) return { clear: false, candidates: ordered('service', 'content'), reason };
  if (service > 0 || contact > 0 || booking > 0) return { clear: false, candidates: ordered('service', 'lead_gen'), reason };

  // Anything else: the signals there are, strongest first; one alone is the type, none says nothing.
  const scores = ([
    ['shop', shop], ['saas', pricing + signup], ['content', blog],
  ] as Array<[SiteType, number]>).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || ORDER.get(a[0])! - ORDER.get(b[0])!);
  if (scores.length === 0) return null;
  if (scores.length === 1) return { clear: true, type: scores[0]![0], reason };
  return { clear: false, candidates: ordered(scores[0]![0], scores[1]![0]), reason };
}

/**
 * Whether the mix moved enough to read the type again: a new platform; a type appearing or gone that
 * has (or had) at least 2 pages or MIX_SHARE_MOVE of the pages — one stray page is no change; a share
 * moving MIX_SHARE_MOVE.
 */
export function mixMoved(was: SiteMix | null | undefined, now: SiteMix): boolean {
  if (!was || typeof was !== 'object' || typeof was.pages !== 'number') return true;
  if (Boolean(was.shopify) !== now.shopify) return true;
  for (const t of PAGE_TYPES) {
    const a = was.types?.[t] ?? 0;
    const b = now.types[t] ?? 0;
    const sa = was.pages > 0 ? a / was.pages : 0;
    const sb = now.pages > 0 ? b / now.pages : 0;
    if ((a > 0) !== (b > 0) && (Math.max(a, b) >= 2 || Math.max(sa, sb) >= MIX_SHARE_MOVE)) return true;
    if (Math.abs(sa - sb) >= MIX_SHARE_MOVE) return true;
  }
  return false;
}

const MIX_SQL = `select workspace_id::text as workspace_id, type, count(*)::int as n,
                        bool_or(platform_certain) as shopify
                   from page_types
                  where status in ('confirmed', 'estimated') and type is not null and ($1::uuid is null or workspace_id = $1::uuid)
                  group by 1, 2`;

/** Every site's mix (or one site's), from the store in one read. */
async function readMixes(db: PgDriver, ws: string | null): Promise<Map<string, SiteMix>> {
  const rows = await db.query<{ workspace_id: string; type: PageType; n: number; shopify: boolean }>(MIX_SQL, [ws]);
  const out = new Map<string, SiteMix>();
  for (const r of rows) {
    const mix = out.get(r.workspace_id) ?? { pages: 0, shopify: false, types: {} };
    mix.pages += r.n;
    // A platform-certain page is a Shopify convention (rules-v2.ts reads platform conventions on Shopify only).
    mix.shopify = mix.shopify || r.shopify === true;
    mix.types[r.type] = r.n;
    out.set(r.workspace_id, mix);
  }
  for (const mix of out.values()) {
    mix.types = Object.fromEntries(PAGE_TYPES.filter((t) => mix.types[t]).map((t) => [t, mix.types[t]]));
  }
  return out;
}

/** One site's mix: its Confirmed and Estimated pages by type. */
export async function readMix(db: PgDriver, ws: string): Promise<SiteMix> {
  return (await readMixes(db, ws)).get(ws) ?? { pages: 0, shopify: false, types: {} };
}

/** The question (vendor) call: a closed choice over the five. Null is every failure and every answer outside them. */
export type AskSiteType = (
  question: string,
  state: string,
  answers: readonly SiteType[],
  criteria: Readonly<Record<SiteType, string>>,
  onCall: (facts: VendorCallFacts) => void,
) => Promise<string | null>;

export const SITE_TYPE_QUESTION =
  'What kind of website is this? Pick the one that fits the site as a whole, judged by how many of its pages are of each type.';

export const SITE_TYPE_CRITERIA: Readonly<Record<SiteType, string>> = Object.freeze({
  shop: 'Sells products online: visitors pick products and buy them on the site.',
  service: 'A business describing the services it offers, which visitors book or buy.',
  lead_gen: 'A business site whose main aim is an enquiry: a call, a message or a form sent.',
  saas: 'Software or an online tool people sign up for, with plans and prices.',
  content: 'Publishes articles, news or guides for people to read.',
});

/** Site-level facts only: the page-type counts and the platform. Never an address or page text. */
export function siteTypeState(mix: SiteMix): string {
  const counts = PAGE_TYPES
    .map((t, i) => ({ t, i, n: mix.types[t] ?? 0 }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => `${PAGE_TYPE_LABELS[x.t]} ${x.n}`);
  return [`Pages by type: ${counts.join(', ')}`, `Pages with a type: ${mix.pages}`, `Shopify store: ${mix.shopify ? 'yes' : 'no'}`].join('\n');
}

export interface SiteTypeDeps {
  ask?: AskSiteType;
  /** Writes one vendor_calls row (apps/web/vendor-calls.mjs recordVendorCall). */
  recordCall?: (call: VendorCall) => unknown;
}

interface HeldRow {
  status: SiteTypeStatus;
  type: SiteType | null;
  mix: SiteMix | null;
  asked_mix: SiteMix | null;
  asked_type: string | null;
}

export interface RefreshResult {
  /** Calls made (0 or 1). */
  asked: number;
  /** The row was written. */
  written: boolean;
  status: SiteTypeStatus | null;
  type: SiteType | null;
  costUsd: number;
}

const isSiteType = (v: unknown): v is SiteType => typeof v === 'string' && (SITE_TYPES as readonly string[]).includes(v);

async function heldRows(db: PgDriver, ws: string | null): Promise<Map<string, HeldRow>> {
  const rows = await db.query<HeldRow & { workspace_id: string }>(
    `select workspace_id::text as workspace_id, status, type, mix, asked_mix, asked_type from site_types
      where ($1::uuid is null or workspace_id = $1::uuid)`, [ws]);
  return new Map(rows.map((r) => [r.workspace_id, r]));
}

async function refreshOne(db: PgDriver, ws: string, mix: SiteMix, held: HeldRow | undefined, deps: SiteTypeDeps): Promise<RefreshResult> {
  const result: RefreshResult = { asked: 0, written: false, status: held?.status ?? null, type: held?.type ?? null, costUsd: 0 };
  if (held?.status === 'confirmed') return result;
  if (held && !mixMoved(held.mix, mix)) return result;
  const d = deriveSiteType(mix);
  if (!d) return result;

  let status: SiteTypeStatus;
  let type: SiteType | null = null;
  let candidates: [SiteType, SiteType] | null = null;
  let askedMix = held?.asked_mix ?? null;
  let askedType = held?.asked_type ?? null;
  if (d.clear) {
    status = 'estimated';
    type = d.type;
  } else {
    // Asked once per material change: the stored answer stands while the mix has not moved from it.
    if ((!askedMix || mixMoved(askedMix, mix)) && deps.ask) {
      const calls: VendorCallFacts[] = [];
      const answer = await deps.ask(SITE_TYPE_QUESTION, siteTypeState(mix), SITE_TYPES, SITE_TYPE_CRITERIA, (c) => calls.push(c));
      result.asked = 1;
      for (const c of calls) {
        if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd) && c.costUsd > 0) result.costUsd += c.costUsd;
        await deps.recordCall?.({ ...c, workspaceId: ws, feature: SITE_TYPE_FEATURE, billedTo: 'convertlyft', meta: { ...(c.meta ?? {}), pages: mix.pages } });
      }
      askedMix = mix;
      askedType = isSiteType(answer) ? answer : null;
    }
    if (askedType && (d.candidates as readonly string[]).includes(askedType)) {
      status = 'estimated';
      type = askedType as SiteType;
    } else {
      status = 'needs_you';
      candidates = d.candidates;
    }
  }
  // The job never overwrites a confirmed row, even one confirmed while it was reading.
  const written = await db.query(
    `insert into site_types (workspace_id, status, type, candidates, reason, mix, asked_mix, asked_type, set_by)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'system')
     on conflict (workspace_id) do update
       set status = excluded.status, type = excluded.type, candidates = excluded.candidates, reason = excluded.reason,
           mix = excluded.mix, asked_mix = excluded.asked_mix, asked_type = excluded.asked_type,
           set_by = 'system', set_by_user = null, set_by_token = null, set_by_label = null,
           previous = null, previous_set_by_user = null, updated_at = now()
       where site_types.status <> 'confirmed'
     returning 1`,
    [ws, status, type, candidates, d.reason, JSON.stringify(mix), askedMix ? JSON.stringify(askedMix) : null, askedType],
  );
  result.written = written.length > 0;
  if (result.written) { result.status = status; result.type = type; }
  return result;
}

/**
 * CVL-388 S16-2: the main funnel is set up where the site type is WRITTEN (here, the page-types job, Settings
 * and cvl_set_site_type), never on a read: a read-scoped agent, a crawler or QA must not create data. Up to
 * date is a no-op; funnels_one_default_per_workspace and ensureMainFunnel's catch keep two writers to one.
 * Its failure never fails the type that was saved: the next type write or the job's next pass sets it up.
 */
async function setUpMainFunnel(db: PgDriver, ws: string): Promise<void> {
  // Reported, not only logged: a missing grant failed here ~252 times a day unseen (0454, 2026-10-22).
  await ensureMainFunnel(db, ws).catch((error) => captureAndSend('site-type', error, { step: 'main_funnel', workspace: ws }));
  // CVL-532: the stage steps follow the type too (a service site off the shop steps); same never-fails rule.
  await fitStageStepsToSiteType(db, ws).catch((error) => captureAndSend('site-type', error, { step: 'stage_steps', workspace: ws }));
}

/** Read one site's type from its mix (the page-types job, after it types a crawl). */
export async function refreshSiteType(db: PgDriver, ws: string, deps: SiteTypeDeps = {}): Promise<RefreshResult> {
  const mix = await readMix(db, ws);
  const result = await refreshOne(db, ws, mix, (await heldRows(db, ws)).get(ws), deps);
  await setUpMainFunnel(db, ws);
  return result;
}

/**
 * Every site whose mix is new or moved, in one pass (the job's pass: an owner's corrections move the
 * mix between crawls). `read` counts the sites whose type was written.
 */
export async function refreshSiteTypes(db: PgDriver, deps: SiteTypeDeps = {}): Promise<{ read: number; asked: number; costUsd: number }> {
  const mixes = await readMixes(db, null);
  const held = await heldRows(db, null);
  const out = { read: 0, asked: 0, costUsd: 0 };
  for (const [ws, mix] of mixes) {
    const h = held.get(ws);
    if (h && (h.status === 'confirmed' || !mixMoved(h.mix, mix))) continue;
    const r = await refreshOne(db, ws, mix, h, deps);
    if (r.written) out.read += 1;
    out.asked += r.asked;
    out.costUsd += r.costUsd;
  }
  // A typed site whose main funnel is missing, empty or set up for another type, read or not this pass: one
  // that starts sending its result after its type was set gets it here (a read never sets one up). The job
  // runs every few minutes, so only those are touched.
  // ponytail: a typed site that never sends a result is looked at every pass (one sent-keys read each);
  // remember "no plan" per site if that many sites ever sit there.
  const due = await db.query<{ workspace_id: string }>(
    `select t.workspace_id from site_types t
      where t.status in ('confirmed', 'estimated') and t.type is not null
        and not exists (select 1 from funnels f
                         where f.workspace_id = t.workspace_id and f.default_for = t.type
                           and exists (select 1 from funnel_steps s where s.funnel_id = f.id))`);
  for (const { workspace_id } of due) await setUpMainFunnel(db, workspace_id);
  // CVL-532: a service or lead-gen site with no template gets its stage steps fitted here too, whenever its type
  // was written (before this shipped, or by a pass that found its main funnel up to date). CVL-921 S8: only a
  // CONFIRMED type moves the steps, so only those are listed.
  // ponytail: one whose steps someone set stays in this list, one mappings read a pass; mark it if that grows.
  const steps = await db.query<{ workspace_id: string }>(
    `select t.workspace_id from site_types t join workspaces w on w.id = t.workspace_id
      where t.status = 'confirmed' and t.type in ('service', 'lead_gen') and w.funnel_template is null`);
  for (const { workspace_id } of steps) {
    await fitStageStepsToSiteType(db, workspace_id).catch((error) => captureAndSend('site-type', error, { step: 'stage_steps', workspace: workspace_id }));
  }
  return out;
}

/** The site's type as the room and the APIs read it. Never the mix, the question or its answer. */
export interface SiteTypeView {
  type: SiteType | null;
  status: SiteTypeStatus;
  candidates: [SiteType, SiteType] | null;
  reason: string | null;
  setBy: 'you' | 'teammate' | 'app' | 'system';
  setByUser: string | null;
  setByLabel: string | null;
}

export const SITE_TYPE_VIEW_SQL = `select type, status, candidates, reason, set_by as "setBy", set_by_user::text as "setByUser", set_by_label as "setByLabel"
                                     from site_types where workspace_id = $1`;

export async function readSiteType(db: PgDriver, ws: string): Promise<SiteTypeView | null> {
  const [r] = await db.query<SiteTypeView>(SITE_TYPE_VIEW_SQL, [ws]);
  return r ?? null;
}

export type SiteTypeActor =
  | { kind: 'you' | 'teammate'; userId: string }
  | { kind: 'app'; tokenId: string; label: string };

/** What setting `type` would do: the type now, and whether it changes. Writes nothing. */
export async function previewSetSiteType(db: PgDriver, ws: string, type: SiteType): Promise<{ now: SiteTypeView | null; wouldChange: boolean }> {
  const now = await readSiteType(db, ws);
  return { now, wouldChange: !(now?.status === 'confirmed' && now.type === type) };
}

/**
 * Confirm the site's type, set by you, a teammate or an app. A type already confirmed as exactly that
 * is not rewritten (the attribution stays with whoever set it first). The row as it was is kept for its
 * Undo (undoSiteType). The reason line stays only while the type is the one it explains.
 */
export async function setSiteType(db: PgDriver, ws: string, type: SiteType, actor: SiteTypeActor): Promise<{ changed: boolean; from: { status: SiteTypeStatus; type: SiteType | null } | null; undo: boolean }> {
  const now = await readSiteType(db, ws);
  const from = now ? { status: now.status, type: now.type } : null;
  if (now?.status === 'confirmed' && now.type === type) return { changed: false, from, undo: false };
  const user = actor.kind === 'app' ? null : actor.userId;
  const token = actor.kind === 'app' ? actor.tokenId : null;
  const label = actor.kind === 'app' ? actor.label : null;
  await db.query(
    `insert into site_types (workspace_id, status, type, set_by, set_by_user, set_by_token, set_by_label, confirmed_at)
     values ($1, 'confirmed', $2, $3, $4, $5, $6, now())
     on conflict (workspace_id) do update
       set status = 'confirmed', type = excluded.type, candidates = null,
           reason = case when site_types.type = excluded.type then site_types.reason else null end,
           previous = jsonb_build_object('status', site_types.status, 'type', site_types.type, 'candidates', site_types.candidates,
             'reason', site_types.reason, 'set_by', site_types.set_by, 'set_by_token', site_types.set_by_token,
             'set_by_label', site_types.set_by_label, 'confirmed_at', site_types.confirmed_at),
           previous_set_by_user = site_types.set_by_user,
           set_by = excluded.set_by, set_by_user = excluded.set_by_user, set_by_token = excluded.set_by_token,
           set_by_label = excluded.set_by_label, confirmed_at = now(), updated_at = now()`,
    [ws, type, actor.kind, user, token, label],
  );
  await setUpMainFunnel(db, ws);
  return { changed: true, from, undo: from !== null };
}

/**
 * Undo the last answer: put back exactly the row it replaced — Estimated, Needs you with its two, or
 * another person's confirmation — once. Nothing to put back (no answer since, or the site had no type
 * before it): restored false. A restored estimate is the job's again.
 */
export async function undoSiteType(db: PgDriver, ws: string): Promise<{ restored: boolean; siteType: SiteTypeView | null }> {
  const done = await db.query(
    `update site_types
        set status = previous->>'status', type = previous->>'type',
            candidates = case when jsonb_typeof(previous->'candidates') = 'array'
                              then array(select jsonb_array_elements_text(previous->'candidates')) end,
            reason = previous->>'reason', set_by = previous->>'set_by', set_by_user = previous_set_by_user,
            set_by_token = (previous->>'set_by_token')::uuid, set_by_label = previous->>'set_by_label',
            confirmed_at = (previous->>'confirmed_at')::timestamptz,
            previous = null, previous_set_by_user = null, updated_at = now()
      where workspace_id = $1 and previous is not null
      returning 1`,
    [ws],
  );
  if (done.length > 0) await setUpMainFunnel(db, ws);
  return { restored: done.length > 0, siteType: await readSiteType(db, ws) };
}

/** The evaluation set's word for the site's stored type (0317 has no lead_gen: a lead-gen site is a service business there). */
export async function siteTypeForEval(db: PgDriver, ws: string): Promise<'shop' | 'service' | 'saas' | 'content' | null> {
  const [r] = await db.query<{ type: SiteType }>(
    `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]);
  if (!r) return null;
  return r.type === 'lead_gen' ? 'service' : r.type;
}
