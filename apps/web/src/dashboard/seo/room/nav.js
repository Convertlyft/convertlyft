// SEO room rebuild (PRD 2026-10-07 §1, "Navigation") — the room's one nav tree,
// and where every legacy key lands. Pure, so the nav-routes test can walk it.

import { SEO_ROOM as W } from '../../../../../../packages/db/src/owner-words';

/**
 * The sidebar, in order (owner ruling 2026-10-15 Q6): ONE flat list in the order an owner uses it —
 * the work loop (Overview → Content briefs → Drafts), results and inputs, then the deep tools. No
 * group headings (they stacked on each other when the list scrolled). Indexing lives under Site
 * audit; Domain, Backlinks and AI visibility under Research; Settings behind "Country & devices".
 */
export const ROOM_GROUPS = [
  {
    title: '',
    items: [
      { view: 'dashboard', label: W.menuOverview, icon: 'dashboard' },
      { view: 'opportunities', label: W.menuPlans, icon: 'spark', badge: 'opportunities' },
      { view: 'drafts', label: W.menuDrafts, icon: 'edit', badge: 'drafts' },
      { view: 'rank', label: W.menuRankings, icon: 'trend' },
      { view: 'keywords', label: W.menuKeywords, icon: 'search' },
      { view: 'competitors', label: W.menuCompetitors, icon: 'flag' },
      { view: 'audit', label: W.menuSiteAudit, icon: 'check' },
      { view: 'research', label: W.menuResearch, icon: 'search' },
    ],
  },
];

/** Screens the menu reaches through another item, and the item that lights up for them. */
export const NESTED_VIEWS = {
  indexing: { parent: 'audit', label: W.indexingTab },
  domain: { parent: 'research', label: W.researchDomain },
  backlinks: { parent: 'research', label: W.researchBacklinks },
  ai: { parent: 'research', label: W.researchAi },
  settings: { parent: 'dashboard', label: W.countryDevices },
};
/** The menu item a view lights up. */
export const navItemOf = (view) => NESTED_VIEWS[view]?.parent ?? view;

/**
 * CVL-482 3.1 (owner Q7, 2026-10-24; revives #1257's design app-11/12): the room's four tabs across the top —
 * Overview, Content briefs, Rankings, Site audit. Every other screen lives under one of them (owner no-loss rule):
 * Drafts under Content briefs (CVL-482 3.4: inside each brief, as its Draft tab); Keywords, Competitors and Research (with Domain, Backlinks, AI) under Rankings;
 * Indexing under Site audit; Settings behind Overview's "Country & devices".
 */
export const PLACES = [['dashboard', W.menuOverview], ['opportunities', W.menuPlans], ['rank', W.menuRankings], ['audit', W.menuSiteAudit]];
const PLACE_OF = { settings: 'dashboard', drafts: 'opportunities', keywords: 'rank', keyword: 'rank', competitors: 'rank', research: 'rank' };
/** Which of the four tabs a view lights up. */
export const placeOf = (view) => { const v = navItemOf(view); return PLACE_OF[v] ?? (PLACES.some(([p]) => p === v) ? v : 'dashboard'); };
/** The row under a tab (Rankings | Keywords | Competitors | Research), else none. CVL-482 3.4 (owner Q10): Content
 *  briefs has no row — a brief's draft is the Draft tab inside its brief; an old Drafts link still lights Content briefs. */
export const PLACE_ROWS = {
  rank: [{ view: 'rank', label: W.menuRankings }, { view: 'keywords', label: W.menuKeywords }, { view: 'competitors', label: W.menuCompetitors }, { view: 'research', label: W.menuResearch }],
};

/** The tabs across the top of a menu item that holds other screens (Site audit, Research), else []. */
const FIRST_TAB = { audit: W.menuSiteAudit, research: W.researchKeywords };
export function sectionTabsOf(view) {
  const parent = navItemOf(view);
  if (!FIRST_TAB[parent]) return [];
  return [{ view: parent, label: FIRST_TAB[parent] }, ...Object.entries(NESTED_VIEWS).filter(([, x]) => x.parent === parent).map(([v, x]) => ({ view: v, label: x.label }))];
}

export const WIZARD_VIEW = 'setup';
export const ROOM_VIEWS = [WIZARD_VIEW, ...ROOM_GROUPS.flatMap((g) => g.items.map((i) => i.view)), ...Object.keys(NESTED_VIEWS), 'keyword'];
export const DEFAULT_VIEW = 'dashboard';

/** Sub-tabs a screen owns (kept in `tab=`), and the first one is its default. */
export const VIEW_TABS = {
  dashboard: ['overview', 'search-console'],
  competitors: ['domains', 'pages', 'local', 'compare', 'clients'],
  audit: ['issues', 'pages', 'history', 'speed', 'advanced'],
  backlinks: ['referring', 'backlinks', 'top-pages', 'link-gap'],
  ai: ['mentions', 'prompts'],
  research: ['ideas', 'related', 'questions'],
  domain: ['keywords', 'pages', 'competitors'],
};

/**
 * EVERY OLD KEY LANDS ON ITS NEW HOME (story 9). Old screens are keyed by
 * `area` + `view` (SEO-1 tabs.js), older ones by `tab=` alone.
 */
export const LEGACY_VIEWS = {
  // area=overview
  'overview:': ['dashboard'],
  // area=research
  'research:discover': ['research'],
  'research:domain': ['domain'],
  'research:backlinks': ['backlinks'],
  'research:link-gap': ['backlinks', 'link-gap'],
  'research:ai-visibility': ['ai'],
  'research:prompts': ['ai', 'prompts'],
  // area=site
  'site:results': ['dashboard', 'search-console'],
  'site:tracked': ['rank'],
  'site:rivals': ['competitors'],
  'site:saved': ['keywords'],
  'site:findings': ['audit', 'issues'],
  'site:all-pages': ['audit', 'pages'],
  'site:history': ['audit', 'history'],
  'site:speed': ['audit', 'speed'],
  'site:drafts': ['drafts'],
  'site:ai-agents': ['audit', 'advanced'],
  'site:logs': ['audit', 'advanced'],
  // area=reports
  'reports:reports': ['settings', 'reports'],
  'reports:white-label': ['settings', 'reports'],
  'reports:templates': ['settings', 'reports'],
  'reports:context': ['settings', 'site'],
  'reports:agent-setup': ['settings', 'agent'],
};
/** The nine old `tab=` keys (pre-SEO-1). */
export const LEGACY_TABS = {
  overview: ['dashboard'], keywords: ['research'], rank: ['rank'], competitors: ['competitors'], backlinks: ['backlinks'],
  audit: ['audit', 'issues'], ai: ['ai'], content: ['drafts'], 'search-console': ['dashboard', 'search-console'],
};
/** S26's `area=` shortcuts. */
export const LEGACY_AREAS = { pages: ['audit', 'pages'], keywords: ['keywords'], authority: ['backlinks'] };

/**
 * Where the room opens for these route params: `{ view, tab }`. A current
 * `view` wins; then the old area/view pair; then an old `tab=`; then the
 * wizard while setup is unfinished; then the Dashboard.
 */
export function roomViewOf(params = {}, { wizardDone = true } = {}) {
  const v = params.view;
  if (v && ROOM_VIEWS.includes(v) && !params.area) return { view: v, tab: tabFor(v, params.tab) };
  if (params.area) {
    const hit = LEGACY_VIEWS[`${params.area}:${params.view ?? ''}`] ?? LEGACY_VIEWS[`${params.area}:`] ?? LEGACY_AREAS[params.area];
    if (hit) return { view: hit[0], tab: tabFor(hit[0], hit[1]) };
  }
  if (params.tab && LEGACY_TABS[params.tab] && !VIEW_TABS[v]) {
    const hit = LEGACY_TABS[params.tab];
    return { view: hit[0], tab: tabFor(hit[0], hit[1]) };
  }
  if (!wizardDone) return { view: WIZARD_VIEW, tab: null };
  return { view: DEFAULT_VIEW, tab: tabFor(DEFAULT_VIEW) };
}

export function tabFor(view, tab) {
  const tabs = VIEW_TABS[view];
  if (!tabs) return tab ?? null;
  return tabs.includes(tab) ? tab : tabs[0];
}

/** Route params for a view. Only `market` is sticky across screens; filters belong to their screen. */
export function roomRoute(params = {}, view, extra = {}) {
  const out = { view };
  if (params.market) out.market = params.market;
  for (const [k, val] of Object.entries(extra)) if (val != null && val !== '') out[k] = String(val);
  return out;
}

export const VIEW_LABELS = Object.fromEntries([
  [WIZARD_VIEW, 'Set up SEO'], ['keyword', 'Keyword'],
  ...ROOM_GROUPS.flatMap((g) => g.items.map((i) => [i.view, i.label])),
  ...Object.entries(NESTED_VIEWS).map(([v, x]) => [v, x.label]),
]);
