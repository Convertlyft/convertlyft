/**
 * PAGE TYPES (epic slice PT18) — what each page of the site is for, as the store holds it.
 *
 *   cvl_page_types   every page with its type, its status in the owner's four words, who set it,
 *                    and its measured page views over the last 30 days; a summary by status and by
 *                    type, and how much of the traffic lands on a typed page.
 *   pageTypeLookup   the same type and status, joined on the path key, for the readings that list
 *                    pages (cvl_paths, cvl_page_conversions, cvl_site_pages, cvl_page_content).
 *
 * WHAT NEVER LEAVES. The store's internal columns (platform_certain, basis, rules_type,
 * asked_type, fingerprint) and its ids (set_by_user, set_by_rule, set_by_token) are not selected
 * by the reader, so no answer can carry them. No answer says how a type was reached either: the
 * owner is told what the page is and how sure we may be, and the evidence class FOLLOWS THE
 * STATUS — confirmed is a record (indexed), estimated and needs-you are estimates (modelled).
 *
 * THE WORDS beside each value are the room's own (apps/web/src/dashboard/internals/pageTypesCopy.js),
 * held equal by apps/mcp-server/tests/page-types-tool.test.ts.
 */
import { readPageTypes, visitWindow, VISIT_DAYS, type PageTypeRow } from '../../../../packages/db/src/page-types/read';
import { ROLLUP_EVENTS_V_OK, ROLLUP_SESSIONS_V_OK } from '../../../web/rollup-versions.mjs';
import { typeIndex } from '../../../../packages/db/src/page-types/store';
import { pagePathKey } from '../../../../packages/db/src/page-types/path-key';
import {
  PAGE_TYPES, PAGE_TYPE_STATUSES,
  type NotSortedReason, type PageType, type PageTypeStatus,
} from '../../../../packages/db/src/page-types/types';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { slice } from './paging';
import { siteTypeSummary } from './site-type';

export const PAGE_TYPE_NAMES: Readonly<Record<PageType, string>> = {
  home: 'Home',
  category_listing: 'Category pages',
  product: 'Product pages',
  cart: 'Cart',
  checkout: 'Checkout',
  pricing: 'Pricing',
  signup: 'Sign-up',
  contact: 'Contact',
  booking: 'Booking',
  service: 'Service pages',
  blog_post: 'Blog posts',
  blog_index: 'Blog home',
  about: 'About',
  legal: 'Legal',
  thank_you: 'Thank-you pages',
  search: 'Search results',
  other: 'Other',
};

export const STATUS_NAMES: Readonly<Record<PageTypeStatus, string>> = {
  confirmed: 'Confirmed',
  estimated: 'Estimated',
  needs_you: 'Needs you',
  not_sorted: 'Not sorted yet',
};

export const NOT_SORTED_WHY: Readonly<Record<NotSortedReason, string>> = {
  not_read_yet: 'Nothing on this page points to one type yet.',
  not_reachable: 'We could not open this page: it asks for a login, or it refused us.',
  no_content: 'There is no page to read at this address: an error, a redirect or a file.',
  seen_in_visits_only: 'Visitors reach this address, but it was not in the last crawl of your site.',
};

/** Evidence follows the status: a confirmed type is a record, an estimated or needs-you one an estimate. */
export function typeEvidence(status: string): 'indexed' | 'modelled' | null {
  if (status === 'confirmed') return 'indexed';
  if (status === 'estimated' || status === 'needs_you') return 'modelled';
  return null;
}

const shown = (status: string, type: string | null): PageType | null =>
  (status === 'confirmed' || status === 'estimated') && type !== null ? (type as PageType) : null;

const listOf = (v: unknown): string[] | null =>
  v === undefined || v === null ? null : (Array.isArray(v) ? v : [v]).map((x) => String(x).trim());

function oneOrMore<T extends string>(args: Record<string, unknown>, key: string, allowed: readonly T[]): Set<T> | null {
  const asked = listOf(args[key]);
  if (asked === null) return null;
  const bad = asked.filter((x) => !(allowed as readonly string[]).includes(x));
  if (bad.length > 0) {
    throw new ToolFailure(`${key} must be one or more of: ${allowed.join(', ')}. Not: ${bad.join(', ')}.`, { code: `bad_${key}`, allowed });
  }
  return new Set(asked as T[]);
}

/** The single `type` filter the page-listing readings take, or null. */
export function readTypeFilter(args: Record<string, unknown>): PageType | null {
  if (args.type === undefined || args.type === null || args.type === '') return null;
  const type = String(args.type).trim();
  if (!(PAGE_TYPES as readonly string[]).includes(type)) {
    throw new ToolFailure(`type must be one of: ${PAGE_TYPES.join(', ')}.`, { code: 'bad_type', allowed: PAGE_TYPES });
  }
  return type as PageType;
}

export interface PageTypeField {
  type: PageType | null;
  status: PageTypeStatus;
  evidence: 'indexed' | 'modelled' | null;
}

/** Reads the store once; answers the page type of any path or url, or null when none is stored. */
export async function pageTypeLookup(ctx: ToolContext): Promise<(pathOrUrl: string) => PageTypeField | null> {
  const index = await typeIndex(ctx.db, ctx.workspaceId);
  return (pathOrUrl) => {
    const hit = index.get(pagePathKey(pathOrUrl));
    return hit ? { type: shown(hit.status, hit.type), status: hit.status, evidence: typeEvidence(hit.status) } : null;
  };
}

const pages = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`;

/**
 * The `next` hint, built from the answer's own counts. It names cvl_set_page_type only when that
 * tool is registered and the caller may use it, so a hint never sends an agent to a tool that is
 * not there.
 */
export function pageTypesNext(
  counts: { needs_you: number; not_sorted: number },
  path: string | null,
  canSet: boolean,
): Array<{ tool: string; args_prefilled: Record<string, unknown>; why: string }> {
  const { needs_you: need, not_sorted: unsorted } = counts;
  if (need === 0 && unsorted === 0) return [];
  const then = canSet ? ', then cvl_set_page_type with dry_run:true and show the owner the preview.' : null;
  let why: string;
  if (need > 0) {
    const head = `${pages(need)} ${need === 1 ? 'needs' : 'need'} you${unsorted > 0 ? ` and ${unsorted} ${unsorted === 1 ? 'is' : 'are'} not sorted yet` : ''}.`;
    why = `${head} Read one with cvl_page_content${then ?? ', then show the owner the two types it could be, with what the page says, and let them choose.'}`;
  } else {
    const head = `${pages(unsorted)} ${unsorted === 1 ? 'is' : 'are'} not sorted yet.`;
    const read = unsorted === 1 ? 'Read it' : 'Read one';
    why = `${head} ${read} with cvl_page_content${then ?? ' and tell the owner what it is for.'}`;
  }
  // No page the crawl can open: the hint still says what to do, with nothing prefilled.
  return [{ tool: 'cvl_page_content', args_prefilled: path === null ? {} : { path }, why }];
}

async function canSetTypes(ctx: ToolContext): Promise<boolean> {
  // Imported here, not at the top: the catalogue imports this file.
  const { visibleTools } = await import('../catalogue');
  const tool = visibleTools(ctx.scopedWorkspaceId).find((t) => t.name === 'cvl_set_page_type');
  return tool !== undefined && tool.scopes.every((s) => (ctx.scopes as readonly string[]).includes(s));
}

const byViews = (a: PageTypeRow, b: PageTypeRow) => b.views - a.views || (a.path_key < b.path_key ? -1 : a.path_key > b.path_key ? 1 : 0);
const typeOrder = (a: string, b: string) => PAGE_TYPES.indexOf(a as PageType) - PAGE_TYPES.indexOf(b as PageType);

function pageOf(r: PageTypeRow) {
  const type = shown(r.status, r.type);
  const candidates = r.status === 'needs_you' && r.candidates ? [...r.candidates].sort(typeOrder) : null;
  const reason = r.status === 'not_sorted' ? r.not_sorted_reason : null;
  return {
    path: r.path_key,
    url: r.url,
    type,
    type_name: type === null ? null : PAGE_TYPE_NAMES[type],
    status: r.status,
    status_name: STATUS_NAMES[r.status],
    ...(candidates ? { candidates, candidate_names: candidates.map((c) => PAGE_TYPE_NAMES[c]) } : {}),
    not_sorted_reason: reason,
    ...(reason ? { not_sorted_why: NOT_SORTED_WHY[reason] } : {}),
    set_by: r.set_by,
    ...(r.set_by === 'app' && r.set_by_label ? { set_by_name: r.set_by_label } : {}),
    // PT24: one of the owner's own types; `type` stays its parent, the one the 17 name.
    ...(type !== null && r.custom_type_id ? { custom_type: { id: r.custom_type_id, name: r.custom_type_name ?? '' } } : {}),
    // R-S5-09: estimated from the address alone (no crawl has typed the page yet).
    ...(r.from_address ? { from_address: true } : {}),
    views: r.views,
    evidence: { type: typeEvidence(r.status), views: 'measured' as const },
  };
}

function under(prefix: string): (key: string) => boolean {
  const p = pagePathKey(prefix);
  return (key) => p === '/' || key === p || key.startsWith(`${p}/`);
}

export const pageTypes: McpTool = {
  ...spec('cvl_page_types'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const types = oneOrMore(args, 'type', PAGE_TYPES);
    const statuses = oneOrMore(args, 'status', PAGE_TYPE_STATUSES);
    const prefix = typeof args.path_prefix === 'string' && args.path_prefix.trim() ? under(args.path_prefix.trim()) : null;
    const withViews = args.with_views === true || args.with_views === 'true' ? true
      : args.with_views === false || args.with_views === 'false' ? false : null;

    const window = visitWindow(new Date(), ctx.reportZone);
    const all = (await readPageTypes(ctx.db, ctx.workspaceId, window, { events: ROLLUP_EVENTS_V_OK, sessions: ROLLUP_SESSIONS_V_OK }, ctx.reportZone)).sort(byViews);

    const by_status = PAGE_TYPE_STATUSES.map((status) => {
      const rows = all.filter((r) => r.status === status);
      return { status, name: STATUS_NAMES[status], pages: rows.length, views: rows.reduce((n, r) => n + r.views, 0) };
    });
    const by_type = PAGE_TYPES.map((type) => {
      const rows = all.filter((r) => shown(r.status, r.type) === type);
      return { type, name: PAGE_TYPE_NAMES[type], pages: rows.length, views: rows.reduce((n, r) => n + r.views, 0) };
    }).filter((t) => t.pages > 0);
    // PT24: the owner's own types, each with its parent, in the order of their parents then by name.
    const custom = new Map<string, { id: string; name: string; parent: PageType; pages: number; views: number }>();
    for (const r of all) {
      const parent = shown(r.status, r.type);
      if (!r.custom_type_id || parent === null) continue;
      const c = custom.get(r.custom_type_id) ?? { id: r.custom_type_id, name: r.custom_type_name ?? '', parent, pages: 0, views: 0 };
      c.pages += 1;
      c.views += r.views;
      custom.set(r.custom_type_id, c);
    }
    const by_custom_type = [...custom.values()].sort((a, b) => typeOrder(a.parent, b.parent) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    const allViews = by_status.reduce((n, s) => n + s.views, 0);
    // R-S5-09: a page estimated from its address alone is counted apart (from_address), not as a page with a stored
    // type, so view_coverage says what the Page types room's own coverage line says.
    const fromAddress = all.filter((r) => r.from_address);
    const typedViews = all.filter((r) => (r.status === 'confirmed' || r.status === 'estimated') && !r.from_address).reduce((n, r) => n + r.views, 0);
    const count = (status: PageTypeStatus) => by_status.find((s) => s.status === status)!.pages;

    const matching = all.filter((r) =>
      (types === null || types.has(shown(r.status, r.type) as PageType))
      && (statuses === null || statuses.has(r.status))
      && (prefix === null || prefix(r.path_key))
      && (withViews === null || (r.views > 0) === withViews));
    const page = slice(matching, args, 25, 100);

    // The page to read first: the busiest one that needs the owner AND that cvl_page_content can
    // open with something to show — a crawled url, not one the crawl could not reach, found no
    // page at, or read and found nothing pointing to a type (not_read_yet).
    const lane = (status: PageTypeStatus) => all.filter((r) => r.status === status);
    const first = [...lane('needs_you'), ...lane('not_sorted')];
    const pick = first.find((r) => r.url !== null && r.not_sorted_reason === null);
    const next = pageTypesNext(
      { needs_you: count('needs_you'), not_sorted: count('not_sorted') },
      pick?.url ?? null,
      first.length > 0 && (await canSetTypes(ctx)),
    );

    return {
      evidence: 'indexed' as const,
      window: { ...window, time_zone: ctx.reportZone, days: VISIT_DAYS },
      counts: 'views are page views (not sessions) of the address over the window, counted from this site’s own visitors, the owner’s own left out. An address visitors viewed that has no stored page type is listed as not sorted, seen in visits only, so the views of every page add up to all_views. A page no crawl has typed whose address alone says its type (/products/…, /cart, /search) is listed as estimated with from_address true, and counted in summary.from_address, not in view_coverage.',
      summary: {
        pages: all.length,
        by_status,
        by_type,
        by_custom_type,
        view_coverage: { typed_views: typedViews, all_views: allViews, share: allViews === 0 ? null : typedViews / allViews },
        from_address: { pages: fromAddress.length, views: fromAddress.reduce((n, r) => n + r.views, 0) },
        // PT27: what kind of site this is (site-type.ts), or null while it has too few typed pages.
        site_type: await siteTypeSummary(ctx),
      },
      pages: page.rows.map(pageOf),
      total: page.total,
      truncated: page.truncated,
      next_cursor: page.next_cursor,
      ...(next.length > 0 ? { next } : {}),
    };
  },
};
