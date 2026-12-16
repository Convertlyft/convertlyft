/**
 * WHAT TO DO'S FIVE GROUPS (CVL-388 What to do rework, owner-decided 2026-10-19; owner words TODO_GROUPS).
 *
 * A to-do sits in the group that says what is at stake — Lost {result}, Broken, Found on Google, Set-up, Good news —
 * never in the room its number came from. Pure: every producer (insights, watch, errors) asks here when it hands a
 * to-do over, and the list is ordered by group, then technical last inside the group, then the producer's own rank.
 *
 * TECHNICAL (owner: they stay in What to do, below everything else in their group, never a group of their own):
 *   - crawl checks in the AI-assistant, AMP (→ Found on Google), accessibility and HTML-validation families (→ Broken),
 *     except an unlabelled field on a page where people buy or get in touch, which is plain Broken;
 *   - findings whose own Do is "nothing to do" or that only point at evidence (browser noise, bot storms, a funnel
 *     edited mid-window, a page that ends visits no more than the rest of the site, recordings, scroll depth).
 */
export type TodoGroup = 'lost' | 'broken' | 'google' | 'setup' | 'good';
/** `pinned`: a Set-up item without which no result is counted (or named) — first on the list while it is open. */
export type Placed = { group: TodoGroup; technical: boolean; pinned?: boolean };

/**
 * List order. Set-up comes after Found on Google, except a pinned Set-up item (results are not counted or named yet:
 * nothing else on the list is trustworthy until they are), which comes first. Good news is its own tab.
 */
export const GROUP_ORDER: Record<TodoGroup, number> = { lost: 1, broken: 2, google: 3, setup: 4, good: 5 };

/** At most this many Found on Google to-dos open at a time (owner: "~3 at a time"); the rest wait their turn. */
export const GOOGLE_OPEN_CAP = 3;

// The families by the crawler's own id prefixes (crawler-issues.json). The AI-assistant ids without one are listed
// (apps/web/src/dashboard/seo/agent-issue-types.js; todo-groups.test.ts holds the two equal).
export const AI_ACCESS_UNPREFIXED = new Set([
  'label-not-associated', 'api-catalog-invalid', 'ucp-profile-invalid', 'ai-preferences-conflict', 'content-signal-header-contradicts-robots',
]);
const isAiAccess = (id: string) => /^(webmcp-|a2a-|agent-|llms-|mcp-|markdown-negotiation)/.test(id) || AI_ACCESS_UNPREFIXED.has(id);
const isAmp = (id: string) => /^amp/.test(id);
const isA11y = (id: string) => id.startsWith('a11y-');
// [removed when published: a note that named a real site or a private business detail]
// size limits Google itself enforces, which are a search problem.
const VALIDATION = new Set([
  'body-before-html', 'charset-mismatch', 'charset-not-first', 'charset-not-utf8', 'content-type-charset-invalid',
  'critical-tags-past-2mb', 'head-not-first', 'invalid-elements-in-head', 'missing-body-tag', 'missing-doctype',
  'missing-favicon', 'missing-head-tag', 'multiple-body-tags', 'multiple-head-tags', 'no-charset-declared',
  'contains-plugins', 'deprecated-html', 'uses-flash', 'uses-frames',
]);
// Crawl checks that mean something on the site does not work for a visitor (audit 3e): error pages, broken links and
// files, loops, and insecure pages or forms. Every other non-technical crawl check is about search.
const CRAWL_BROKEN = new Set([
  'broken-page', 'server-error', 'no-response', 'broken-resources', 'redirect-loop', 'broken-links',
  'links-to-unreachable-host', 'outlinks-to-localhost', 'insecure-page', 'insecure-form-action', 'form-on-http', 'mixed-content',
]);
// An unlabelled field is plain Broken where people buy or get in touch.
const FORM_LABEL = new Set(['a11y-inputs-without-labels', 'a11y-label-title-only']);
const BUY_OR_CONTACT = /\/(cart|checkout|basket|bag|contact|book|booking|enquir|inquir|quote|sign-?up|register)(\/|$|\?)/i;

/** A crawl check's group, by its id (the crawler's issue id) and the pages it is on. */
export function crawlPlace(issueId: string, pages: readonly string[] = []): Placed {
  if (isAiAccess(issueId) || isAmp(issueId)) return { group: 'google', technical: true };
  if (isA11y(issueId)) {
    const onAForm = FORM_LABEL.has(issueId) && pages.some((p) => BUY_OR_CONTACT.test(p));
    return { group: 'broken', technical: !onAForm };
  }
  if (VALIDATION.has(issueId)) return { group: 'broken', technical: true };
  if (CRAWL_BROKEN.has(issueId)) return { group: 'broken', technical: false };
  return { group: 'google', technical: false };
}

const RULE: Record<string, Placed> = {
  'install.conversion-mapping': { group: 'setup', technical: false, pinned: true },
  'install.site-type': { group: 'setup', technical: false, pinned: true },
  'seo.not-set-up': { group: 'setup', technical: false },
  'acq.unattributed': { group: 'setup', technical: false },
  'health.ad-blocked': { group: 'setup', technical: false },
  'acq.paid-no-conversion': { group: 'lost', technical: false },
  'acq.conversion-trend': { group: 'lost', technical: false },
  'form.abandon': { group: 'lost', technical: false },
  'ecom.step-drop': { group: 'lost', technical: false },
  'funnel.anomaly': { group: 'lost', technical: false },
  'paths.exit-spike': { group: 'lost', technical: false },
  'cro.page-leak': { group: 'lost', technical: false },
  'cro.source-landing': { group: 'lost', technical: false },
  'acq.ad-wrong-page': { group: 'lost', technical: false },
  'acq.ai-tools': { group: 'lost', technical: false },
  'health.slow-money-page': { group: 'lost', technical: false },
  'cro.product-short': { group: 'lost', technical: false },
  'acq.campaign-nothing': { group: 'lost', technical: false },
  'heatmaps.no-contact': { group: 'lost', technical: false },
  'behavior.scroll-bottom': { group: 'lost', technical: true },
  'friction.dead-cta': { group: 'broken', technical: false },
  'friction.dead-block': { group: 'broken', technical: false },
  'friction.rage': { group: 'broken', technical: false },
  'health.vital-poor': { group: 'broken', technical: false },
  'health.results-stopped': { group: 'broken', technical: false },
  'health.slow-page': { group: 'broken', technical: false },
  'sessions.crashed': { group: 'broken', technical: false },
  'errors.site-code': { group: 'broken', technical: false },
  'errors.browser-noise': { group: 'broken', technical: true },
  'replays.friction-evidence': { group: 'broken', technical: true },
  'seo.rank-lost': { group: 'google', technical: false },
  'seo.no-structured-data': { group: 'google', technical: false },
  'seo.crawl-stale': { group: 'google', technical: false },
  'seo.crawl-more': { group: 'google', technical: true },
  'seo.brand-unrecognised': { group: 'google', technical: false },
  'acq.source-win': { group: 'good', technical: false },
  'cro.page-win': { group: 'good', technical: false },
};

/** CVL-444 S2: the rules whose findings can be placed in Found on Google (seo.crawl-problem by its crawl check), so a
 *  producer can read just those findings in SQL; insightPlace still decides each one's group. */
export const GOOGLE_RULE_IDS: readonly string[] = ['seo.crawl-problem', ...Object.keys(RULE).filter((r) => RULE[r]!.group === 'google')];

/** An insight finding's group: by rule, then the variant its stable key names; a win is Good news. */
export function insightPlace(f: { ruleId: string; stableKey: string; severity: string; pages?: readonly string[]; usual?: boolean }): Placed {
  if (f.severity === 'win') return { group: 'good', technical: false };
  if (f.ruleId === 'seo.crawl-problem') return crawlPlace(f.stableKey.replace(/^seo:defect:/, ''), f.pages);
  const base = RULE[f.ruleId] ?? { group: 'broken', technical: false };
  // A funnel edited inside the window (nothing to compare), a page that ends visits no more than the site's usual, and
  // the site-wide exit line: kept, last in their group.
  const lastVariant = /:edited$/.test(f.stableKey) || /^paths:exit:(site-wide|.*:usual)$/.test(f.stableKey) || (f.ruleId === 'paths.exit-spike' && f.usual === true);
  return lastVariant ? { group: base.group, technical: true } : base;
}

const WATCH: Record<string, Placed> = {
  checkout_drop: { group: 'lost', technical: false },
  form_abandon: { group: 'lost', technical: false },
  tag_quiet: { group: 'broken', technical: false },
  dead_clicks: { group: 'broken', technical: false },
  rage_clicks: { group: 'broken', technical: false },
  page_slow: { group: 'broken', technical: false },
  resource_broken: { group: 'broken', technical: false },
  new_error_group: { group: 'broken', technical: false },
  bot_storm: { group: 'broken', technical: true },
};

/** A watch trip's group, by its kind (the problem key's first part after `watch:`). */
export function watchPlace(kind: string): Placed {
  return WATCH[kind] ?? { group: 'broken', technical: false };
}

/** Where a to-do sorts (todos.place): lower first; pinned Set-up first; technical after the rest of its group. */
/** The badge follows the group, never the rule (owner 2026-10-19): every Broken row is Fix, every Good news row Good.
 *  The other groups keep the producer's own (fix or grow). */
const GROUP_TAG: Partial<Record<TodoGroup, 'fix' | 'good'>> = { broken: 'fix', good: 'good' };
export function tagFor<T extends string>(place: Placed | null | undefined, tag: T): T | 'fix' | 'good' {
  return (place && GROUP_TAG[place.group]) ?? tag;
}

export function placeOrder(p: Placed): number {
  return p.pinned ? 0 : GROUP_ORDER[p.group] * 2 + (p.technical ? 1 : 0);
}
