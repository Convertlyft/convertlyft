/**
 * THE SEO ROOM'S SECTIONS — open-seo's, with ours beside them (wave 2; owner
 * decision 2026-10-05: "open-seo is the BASE of the SEO room").
 *
 *   Overview   what to do next
 *   Research   look anything up: keywords, backlinks, what AI answers say
 *   My site    this site's own tracked data: Search Console, ranks, the crawl
 *
 * The grouping is open-seo's, and so is its reason: Research looks up
 * anything; My site is what we track for this site. Ours sit beside the
 * open-seo screen they belong to — Rivals under Rankings, Link gap under
 * Backlinks — and the crawl's six screens sit inside Site audit, which is
 * where open-seo keeps its own crawl.
 *
 * A SECTION WITH NO SCREEN IS NOT LISTED. The owner's tree has three more, and
 * each is being built elsewhere; a tab that opens onto nothing claims a feature
 * we do not have. Each one's key is reserved at the place it goes, below, and
 * it is registered by adding its line there and its screen in `SeoGrid.jsx`:
 *
 *   research › domain       Domain overview    (P5)
 *   research › prompts      Prompt explorer    (P8)
 *   site     › saved        Saved keywords     (P2)
 *
 * EVERY SCREEN KEPT ITS KEY; only the areas moved. A saved URL has no
 * migration, so both older sets of keys still resolve: the nine `tab=` keys
 * (`LEGACY_TABS` — every email, the MCP tool's link, the report page's way
 * back) and S26's `area=pages|keywords|authority` (`LEGACY_AREAS`).
 * `seo-nav-routes.test.ts` walks every one of them through the hash route.
 */
import { SEO_ROOM } from '../../../../../packages/db/src/owner-words';

const SITE_AUDIT = 'Site audit';

/**
 * WHITE-LABEL IS AN OPT-IN MODULE, OFF BY DEFAULT (owner, 2026-10-06): it is
 * not for every owner, and it comes back later as a side option a workspace
 * switches on. Until then its screen (`reports › white-label`) is not listed,
 * its old address opens Reports, and the code stays as it is. This constant is
 * the one switch; tests/seo-white-label-off.test.ts holds it off.
 */
export const WHITE_LABEL_MODULE = false;

export const AREAS = [
  { key: 'overview', label: 'Overview', views: [] },
  {
    key: 'research',
    label: 'Research',
    views: [
      { key: 'discover', label: 'Keyword research' },
      { key: 'domain', label: 'Domain overview' },
      { key: 'backlinks', label: SEO_ROOM.researchBacklinks },
      // S31 — the link gap was computed and stored (S34) and had no screen.
      // Read off backlinks, so it hangs off them.
      { key: 'link-gap', label: 'Link gap', under: 'backlinks' },
      { key: 'ai-visibility', label: 'AI visibility' },
      // P8 (wave 2, R4) — one question to several AI assistants, paid on press.
      { key: 'prompts', label: 'Prompt explorer' },
    ],
  },
  {
    key: 'site',
    label: 'My site',
    views: [
      { key: 'results', label: 'Search Console' },
      { key: 'tracked', label: SEO_ROOM.menuRankings },
      // Positions on our own tracked keywords, so it hangs off Rankings
      // rather than Domain overview, which looks up any domain.
      { key: 'rivals', label: 'Rivals', under: 'tracked' },
      // P2 — kept from research, tagged. Free, and apart from tracking.
      { key: 'saved', label: 'Saved keywords' },
      { key: 'findings', label: 'Issues', group: SITE_AUDIT },
      // S23 — the expert layer: every row of a crawl with every column it
      // stored, and two crawls of the site side by side.
      { key: 'all-pages', label: 'All pages', group: SITE_AUDIT },
      { key: 'history', label: 'Crawl history', group: SITE_AUDIT },
      // Wave 4 (unit E) — open-seo's site-wide Performance tab: every tested
      // page's Google speed scores, phone and computer, with field data beside.
      { key: 'speed', label: 'Speed', group: SITE_AUDIT },
      { key: 'drafts', label: 'Drafts', group: SITE_AUDIT },
      // S15 — who may read this site. A fact about the PAGES (robots.txt, per
      // template, per agent), so it is under the crawl, not under AI visibility.
      { key: 'ai-agents', label: 'AI agents', group: SITE_AUDIT },
      // S29 — what Google asks the site for, from the owner's own access log.
      { key: 'logs', label: 'Server logs', group: SITE_AUDIT },
    ],
  },
  // R3 — the share card (S30), moved out of Findings; open-seo keeps its
  // reports in the last group, and so do we. White-label (S31) joins it only
  // when its module is switched on.
  {
    key: 'reports',
    label: 'Reports & setup',
    views: [
      { key: 'reports', label: 'Reports' },
      ...(WHITE_LABEL_MODULE ? [{ key: 'white-label', label: 'White-label', under: 'reports' }] : []),
      // Wave 3 (unit D) — open-seo's three screens the room lacked: which parts
      // of a shared report a link carries, what the owner writes about the site
      // for the drafts, and the room's entry to the site-wide MCP setup.
      { key: 'templates', label: 'Report templates', under: 'reports' },
      { key: 'context', label: 'Context' },
      { key: 'agent-setup', label: 'Agent setup' },
    ],
  },
];

export const DEFAULT_AREA = 'overview';

/** The nine tab keys, and where each one lives now. Nothing may leave this map
 *  without a redirect: it is what keeps saved links working. */
export const LEGACY_TABS = {
  overview: ['overview', null],
  audit: ['site', 'findings'],
  content: ['site', 'drafts'],
  rank: ['site', 'tracked'],
  keywords: ['research', 'discover'],
  competitors: ['site', 'rivals'],
  console: ['site', 'results'],
  backlinks: ['research', 'backlinks'],
  ai: ['research', 'ai-visibility'],
};

/** S26's areas (2026-09-14 to wave 2) and their screens, in their old order:
 *  the first is where a bare `area=` opened, and still does. */
export const LEGACY_AREAS = {
  pages: ['findings', 'all-pages', 'history', 'drafts', 'ai-agents', 'logs'],
  keywords: ['tracked', 'discover', 'rivals', 'results'],
  authority: ['backlinks', 'link-gap', 'ai-visibility'],
};

/** The area a key names, or null. */
function area(key) {
  return AREAS.find((a) => a.key === key) ?? null;
}

/** An area's screens; empty for one that is a single screen. */
export function viewsOf(areaKey) {
  return area(areaKey)?.views ?? [];
}

/** The screen an area opens on, or null when it has none. */
export function defaultView(areaKey) {
  return viewsOf(areaKey)[0]?.key ?? null;
}

/** The label for an area key; `null` for one we do not have. */
export function areaLabel(areaKey) {
  return area(areaKey)?.label ?? null;
}

/** The label for a screen inside an area; `null` when that area has no such
 *  screen — including when the key belongs to a DIFFERENT area, which is how
 *  a stale route param reads. */
export function viewLabel(areaKey, viewKey) {
  return viewsOf(areaKey).find((v) => v.key === viewKey)?.label ?? null;
}

/**
 * AN AREA AND A SCREEN, IN TODAY'S KEYS: `{ area, view }`, or null for an area
 * nobody has.
 *
 * Today's area: its screen if it has it, else its first. S26's area: its
 * screen if it had it, else its first, then wherever that screen lives now —
 * so `area=keywords&view=backlinks` opens Rankings, as it did under S26.
 */
function resolvePlace(areaKey, viewKey) {
  if (area(areaKey)) {
    if (viewsOf(areaKey).length === 0) return { area: areaKey, view: null };
    return { area: areaKey, view: viewLabel(areaKey, viewKey) ? viewKey : defaultView(areaKey) };
  }
  const old = LEGACY_AREAS[areaKey];
  if (!old) return null;
  const view = old.includes(viewKey) ? viewKey : old[0];
  const home = AREAS.find((a) => a.views.some((v) => v.key === view));
  return home ? { area: home.key, view } : null;
}

/** A place in words, as the rail shows it: "My site › Site audit › Issues",
 *  "Research › Link gap", "Overview". Null for an area nobody has. */
export function placeLabel(areaKey, viewKey) {
  const place = resolvePlace(areaKey, viewKey);
  if (!place) return null;
  const screen = viewsOf(place.area).find((v) => v.key === place.view);
  return [areaLabel(place.area), screen?.group, screen?.label].filter(Boolean).join(' › ');
}

/** An old tab key, in the room's words today. Null for a key we never had.
 *  Used by the sections' own links, which are written against the nine and
 *  say where they go. */
export function legacyLabel(tab) {
  const place = LEGACY_TABS[tab];
  return place ? placeLabel(place[0], place[1]) : null;
}

/**
 * THE RAIL'S ROWS FOR AN AREA: each screen in order, with a heading row before
 * the first screen of a group ("Site audit"). `nested` screens are indented:
 * a group's, and one that hangs off the screen before it.
 *
 * @param {string} areaKey
 * @returns {Array<{ kind: 'group', label: string } | { kind: 'view', key: string, label: string, nested: boolean }>}
 */
export function railRows(areaKey) {
  const rows = [];
  let group = null;
  for (const v of viewsOf(areaKey)) {
    if (v.group && v.group !== group) rows.push({ kind: 'group', label: v.group });
    group = v.group ?? null;
    rows.push({ kind: 'view', key: v.key, label: v.label, nested: Boolean(v.group || v.under) });
  }
  return rows;
}

/**
 * WHERE THE ROOM OPENS: `{ area, view }`.
 *
 * In order: the route's own area (today's or S26's), then an old `tab` key,
 * then a free scan waiting to be claimed, then the Overview.
 *
 * THE SCAN CASE IS NOT DECORATION. The marketing page hands a scan id over on
 * the query string (`?scan=`) with a stored copy (`localStorage.cvl_scan_id`)
 * for the person who wandered off and came back another way, and the claim
 * effect lives on the crawl findings screen. With the Overview as the default,
 * a brand-new owner would land with their scan unclaimed until they happened
 * to open it.
 *
 * The `@param` lines are load-bearing, not decoration: without them tsc infers
 * each parameter from its DEFAULT, so `storage = null` becomes the type `null`
 * and every caller passing a real storage-like object is a type error.
 *
 * @param {{ area?: string, view?: string, tab?: string, scan?: string } | null} [params]
 * @param {string} [search] The query string, with or without its leading `?`.
 * @param {{ getItem?: (key: string) => string | null } | null} [storage]
 *   Storage-like; a real `localStorage` throws in private mode, which is why
 *   the read is guarded.
 * @returns {{ area: string, view: string | null }}
 */
export function landingPlace(params, search = '', storage = null) {
  const routed = resolvePlace(params?.area, params?.view);
  if (routed) return routed;
  const legacy = LEGACY_TABS[params?.tab];
  if (legacy) return /** @type {{ area: string, view: string | null }} */ (resolvePlace(legacy[0], legacy[1]));

  let scanId = params?.scan ?? '';
  try {
    scanId =
      scanId ||
      new URLSearchParams(search ?? '').get('scan') ||
      storage?.getItem?.('cvl_scan_id') ||
      '';
  } catch {
    scanId = '';
  }
  const fallback = scanId ? resolvePlace('site', 'findings') : resolvePlace(DEFAULT_AREA, null);
  return /** @type {{ area: string, view: string | null }} */ (fallback);
}

/**
 * WHERE THE PERSON IS STANDING, for anything that has to say it in a sentence
 * — the assistant's context, a breadcrumb. Null when the route names no SEO
 * place at all.
 *
 * It takes raw route params rather than an area and a view because its callers
 * hold a route and nothing else, and because an un-navigated bookmark still
 * carries an old `tab` or `area` key.
 */
export function seoPlaceLabel(params) {
  if (params?.tab && !params?.area) return legacyLabel(params.tab);
  return placeLabel(params?.area, params?.view);
}

/**
 * THE SAME QUESTION, ASKED FROM TWO PLACES, ANSWERED ONCE.
 *
 * The room and the left rail both need to know which area is open, and they
 * are rendered in different components. `landingPlace` is pure — it takes the
 * query string and a storage — so asking it with different inputs gives
 * different answers: the room passed `window.location.search` and
 * `localStorage` and opened the crawl for a waiting scan, while the rail passed
 * nothing, resolved the Overview, and listed no screens at all.
 *
 * Both call this instead. It reads the browser's own two, guarded because a
 * real `localStorage` throws in a private window.
 */
export function roomPlace(params) {
  let storage = null;
  try { storage = window.localStorage; } catch { storage = null; }
  const search = typeof window === 'undefined' ? '' : window.location.search;
  return landingPlace(params, search, storage);
}

/**
 * THE ROUTE FOR A MOVE — every param that should survive it, and no more,
 * written in today's keys whichever ones the caller used.
 *
 * ONLY THE MARKET IS STICKY. It decides which country's SERP is bought, so
 * losing it costs money and prints a figure about the wrong place: it was
 * component state once, and switching from Rank tracking to Keyword research
 * dropped it, after which research was bought in whatever locale the server
 * fell back to with nothing on screen saying so (OBS-24).
 *
 * `focus`, `path` and `draft` are one-shot deep links INTO a screen and are
 * deliberately not carried: coming back to an area later must not re-open a
 * finding, a page drawer or a draft nobody asked for.
 *
 * Pure, and exported, because "the market survives a move" is an acceptance
 * criterion and a click is not needed to check it.
 */
export function areaRoute(params, areaKey, viewKey, extra) {
  const sticky = params?.market ? { market: params.market } : {};
  const place = resolvePlace(areaKey, viewKey) ?? { area: areaKey, view: null };
  return { ...sticky, area: place.area, ...(place.view ? { view: place.view } : {}), ...(extra ?? {}) };
}
