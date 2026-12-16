/**
 * VISITS AFFECTED (CVL-889 S9; Orchestrator 12 Nov): how many VISITS a finding's problem touched over its own window,
 * so To do can be ordered by it inside each group and every row says the same unit ("N visits affected").
 *
 * The stake (at_stake.count) is in each rule's own unit: pages, page views, page loads, events, enquiries. This is not
 * a stake; it is one more number, always visits, never people. Each rule names where its visits are:
 *   site     every visit of the window, only where every visit is affected (its results miscounted or stopped, its type);
 *   signal   a visit count the window already holds (VISIT_SIGNALS: each is counted per visit);
 *   paths    the visits that viewed these pages (session_paths, read by the weekly run: scripts/insight/visits-affected.ts);
 *   none     the problem is not a set of visits (form starts, events, search positions, the crawl's age, an ad blocker),
 *            or a site row with no page list whose stake is a share of page views or loads (scroll, vitals, site-wide
 *            exits: all visits would overclaim, Orchestrator 12 Nov 22:58Z):
 *            the row says "visits not counted" and sorts last in its group.
 * A rule with no entry (an outside lane's reader) is `none`.
 */
import type { Candidate, Signal, SignalSet } from './types';

export type VisitScope =
  | { kind: 'site' }
  | { kind: 'signal'; key: string; subject: string; field: 'n' | 'denominator' | 'sessions' }
  | { kind: 'paths'; paths: string[] }
  | { kind: 'none' };

/**
 * The signals whose number is a count of VISITS, and which field holds it. Each is counted per visit where it is
 * built: the window's sessions (ANALYTICS_SQL channels, attribution, crashes), Traffic › Sources' visits, the utm
 * rows' sessions, buildFunnelSql's chain (keyed on the visit, though FunnelWindow calls its field `visitors`), and
 * SESSION_COUNTS_SQL's distinct sessions per error.
 */
export const VISIT_SIGNALS: Record<string, 'n' | 'denominator' | 'sessions'> = {
  'channel.conversion': 'denominator',
  'attribution.unknown': 'n',
  'session.crashed': 'n',
  'source.total': 'denominator',
  'source.page': 'denominator',
  'utm.conversion': 'denominator',
  'utm.campaign': 'denominator',
  'funnel.step': 'denominator',
  'error.thrown': 'sessions',
};

const NONE: VisitScope = { kind: 'none' };
const SITE: VisitScope = { kind: 'site' };

const valueOf = (s: Signal, field: 'n' | 'denominator' | 'sessions'): number | null => {
  const v = field === 'sessions' ? s.meta?.sessions : s[field];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** The visit signal `key` for the subject, when the window holds a count for it. */
function signalOf(set: SignalSet, subject: string, key: string): VisitScope {
  const s = set.signals.find((x) => x.key === key && x.subject === subject);
  return s && valueOf(s, VISIT_SIGNALS[key]!) != null ? { kind: 'signal', key, subject, field: VISIT_SIGNALS[key]! } : NONE;
}
/** The subject's visits from the signal its rule fires from, and only that one: a utm source named like a channel
 *  (utm_source=email) is not the email channel (BL #2530). */
const from = (key: string) => (c: Candidate, set: SignalSet) => signalOf(set, c.subject, key);

const page = (c: Candidate): VisitScope => (c.subjectKind === 'page' && c.subject.startsWith('/') ? { kind: 'paths', paths: [c.subject] } : NONE);
const pathOf = (u: string) => { try { return new URL(u).pathname; } catch { return u.startsWith('/') ? u : null; } };

export const VISIT_SCOPE: Record<string, (c: Candidate, set: SignalSet) => VisitScope> = {
  'install.conversion-mapping': () => SITE,
  'install.site-type': () => SITE,
  'acq.paid-no-conversion': from('channel.conversion'),
  'acq.unattributed': (_c, set) => signalOf(set, '', 'attribution.unknown'),
  'acq.source-win': from('utm.conversion'),
  'health.ad-blocked': () => NONE,
  'acq.conversion-trend': from('channel.conversion'),
  'friction.dead-cta': page,
  'friction.dead-block': page,
  'friction.rage': page,
  'sessions.crashed': (_c, set) => signalOf(set, '', 'session.crashed'),
  'replays.friction-evidence': page,
  'behavior.scroll-bottom': () => NONE,
  'heatmaps.no-contact': page,
  'form.abandon': () => NONE,
  'ecom.step-drop': () => NONE,
  // An owner funnel's step (`<funnel id>:<step id>`): the visits that reached the step before it. The event-step form
  // (`add_to_cart->checkout_start`, an ecom.step signal) counts events the site sent, not visits: no funnel.step, none.
  'funnel.anomaly': from('funnel.step'),
  'paths.exit-spike': page, // the site-wide row lists no page: none
  'cro.page-leak': page,
  'cro.page-win': page,
  'health.vital-poor': () => NONE,
  'health.slow-page': page,
  'health.slow-money-page': page,
  'errors.site-code': from('error.thrown'),
  'errors.browser-noise': () => NONE,
  'health.results-stopped': () => SITE,
  // The visits that viewed its pages, only when the crawl listed every one of them.
  'seo.crawl-problem': (c, set) => {
    const p = set.signals.find((x) => x.key === 'seo.crawl_problem' && x.subject === c.subject)?.meta?.problem as
      { pages?: unknown; pagesComplete?: unknown } | undefined;
    if (!p || p.pagesComplete !== true || !Array.isArray(p.pages) || p.pages.length === 0) return NONE;
    const paths = [...new Set(p.pages.map((u) => pathOf(String(u))).filter((x): x is string => x != null))];
    return paths.length ? { kind: 'paths', paths } : NONE;
  },
  'seo.crawl-more': () => NONE,
  'seo.crawl-stale': () => NONE,
  'seo.no-structured-data': () => NONE,
  'seo.rank-lost': () => NONE,
  'seo.not-set-up': () => NONE,
  'seo.brand-unrecognised': () => NONE,
  'cro.source-landing': from('source.page'),
  'acq.ad-wrong-page': page,
  'acq.ai-tools': from('source.total'),
  'cro.product-short': page,
  'acq.campaign-nothing': from('utm.campaign'),
};

export const scopeOf = (c: Candidate, set: SignalSet): VisitScope => VISIT_SCOPE[c.ruleId]?.(c, set) ?? NONE;

/** The visits a site or signal scope counts in this window; null for pages (the run reads them) and for none. */
export function countVisits(scope: VisitScope, set: SignalSet): number | null {
  if (scope.kind === 'site') return set.sessions;
  if (scope.kind !== 'signal') return null;
  const s = set.signals.find((x) => x.key === scope.key && x.subject === scope.subject);
  return s ? valueOf(s, scope.field) : null;
}
