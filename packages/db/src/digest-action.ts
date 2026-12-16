/**
 * Where a finding's ONE action points — decided once, for both surfaces.
 *
 * The digest exists in two places: the Digests page in the dashboard and the
 * briefing in an inbox. Before this module they routed independently, and the
 * inbox half pointed at `/app/perf` and `/app/cro`, which are pages of the
 * retired Next app and answer nothing today. Two copies of a routing table is
 * how one customer ends up with two different answers to "where do I go and
 * look at this".
 *
 * THE RULE, from `.claude/rules/voice.md` by way of the archived copy module:
 * an action may only point at a view that can actually answer the sentence
 * above it. That is why a slower page goes to Site health rather than to the
 * heatmap — the heatmap shows where people clicked, and cannot show an LCP —
 * and why a page nobody used goes to the heatmap, which is exactly the view
 * that can show that nobody clicked on it.
 *
 * `params` are the dashboard's own route params (internals/route.js EXTRA_KEYS).
 * Only keys that route module already carries are used, because a param no page
 * reads is a link that silently drops half of itself.
 */
import type { DigestFinding } from './digest';

export interface DigestAction {
  /** The words on the link. Plain, and specific to what the reader will find. */
  label: string;
  /** A dashboard page id (Dashboard.jsx / MenuContent.jsx). */
  page: string;
  /** Route params the page actually consumes. */
  params: Record<string, string>;
}

/** The one action for one finding, or null when nothing can answer it. */
export function findingAction(finding: DigestFinding | null | undefined): DigestAction | null {
  if (finding == null || typeof finding !== 'object') return null;
  switch (finding.type) {
    case 'leak':
      return { label: 'See where they stop', page: 'funnels', params: {} };
    case 'lift':
      return { label: 'See the step', page: 'funnels', params: {} };
    case 'new_issue':
    case 'error_escalating':
    case 'error_came_back':
      // THAT error, not the list: the Errors room opens one error's page when the route carries
      // `issue` (its fingerprint). A group regrouped since the row was written no longer answers
      // to it — the Digests page checks `listed` before it links one by one.
      return { label: 'See the error', page: 'errors', params: { issue: finding.fingerprint } };
    case 'vitals_regression':
      // Site health is the only page that carries the vitals this sentence is
      // about. The heatmap knows where people clicked and nothing about speed.
      return { label: 'See the page', page: 'health', params: {} };
    case 'dead_page':
      // The heatmap by path IS the evidence for "nobody clicked, scrolled or
      // used a form on it" — the same claim, drawn.
      return { label: 'See what people did there', page: 'heatmaps', params: { path: finding.path } };
    case 'channel_reauth':
      // Connections, not Settings: the Reconnect button lives there, and an
      // action that lands one page away from its own control is half an action.
      return { label: 'Reconnect', page: 'channels', params: {} };
    default:
      return null;
  }
}

/**
 * The same action as a clickable absolute URL, for an inbox.
 *
 * The dashboard is a hash-routed single page under /app, so the whole route
 * lives after the `#`. A relative href is unclickable in a mail client, which
 * is why the origin is required rather than defaulted here.
 */
export function actionHref(origin: string, action: DigestAction, workspaceId?: string): string {
  // CVL-388 S22: the site first, so a person with several sites lands on this one.
  const query = new URLSearchParams({ ...(workspaceId ? { ws: workspaceId } : {}), ...action.params }).toString();
  return `${origin.replace(/\/$/, '')}/app#/${action.page}${query ? `?${query}` : ''}`;
}

/**
 * The display name of a connected channel — one lookup, one spelling, shared by
 * the dashboard's digest copy, the briefing in an inbox and the alerts page.
 *
 * A slug the catalogue does not know prints AS the slug. Inventing a friendly
 * name for a provider we have not shipped support for would be inventing a
 * fact about the customer's own account.
 */
export const PROVIDER_TITLES: Record<string, string> = {
  google_search_console: 'Google Search Console',
  google_ads: 'Google Ads',
  google_analytics: 'Google Analytics',
  google_my_business: 'Google Business Profile',
  // The slug the connections store for it (app audit 2026-09-30: the page and
  // the email printed "google_business_profile").
  google_business_profile: 'Google Business Profile',
  github: 'GitHub',
  gitlab: 'GitLab',
  meta: 'Meta (Facebook & Instagram)',
};

export function channelTitle(provider: string): string {
  return PROVIDER_TITLES[provider] ?? provider;
}
