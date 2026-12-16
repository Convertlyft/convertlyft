/**
 * #3 EVERY CRAWL PROBLEM IN WHAT TO DO (touch-ups 2026-10-11). Replaces
 * `seo.issue-on-earning-page`, which said a crawl problem only when the pages
 * [removed when published: a note that named a real site or a private business detail]
 * 60 days) saw none of its 35 problem types, and the gate read the crawl
 * through a dictionary that knew 4 of them.
 *
 *   seo.crawl-problem  one finding per problem type, the top 8 (crawl-problems.ts)
 *   seo.crawl-more     the rest, in one roll-up that links to SEO → Pages → Findings
 *   seo.crawl-stale    a crawl over 90 days old: re-run it
 *
 * THE PROBLEM IS INDEXED, THE TRAFFIC IS MEASURED. The crawl read the page;
 * the tracker counted the visits. The finding's class is `indexed` and every
 * tracker count is labelled measured where it is said.
 *
 * A problem keeps the key it always had (`seo:defect:<id>`), so a row the old
 * rule opened carries on as this rule's row while the crawl still finds it.
 * Class by impact: eligibility (E), ranking signal and comprehension (R),
 * hygiene (H) — `guardClaim` holds the H wording to its promise.
 */

import type { Candidate, ClaimClass, Rule, SignalSet } from './types';
import { signal, signalsOf } from './signals';
import { RESULTS } from '../owner-words';
import { full } from './rules-shared';
import {
  CRAWL_FRESH_DAYS,
  CRAWL_STALE_DAYS,
  chipOf,
  crawlAgeDays,
  selectCrawlProblems,
  type CrawlProblem,
} from './crawl-problems';

const GUARD =
  'a crawl problem is a fact about the pages it was found on — never a promise that fixing it moves a position or brings revenue back';

const CLASS: Record<string, ClaimClass> = {
  'blocks-search-visibility': 'E',
  'hurts-ranking-ctr-or-agent-use': 'R',
  hygiene: 'H',
};

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

interface Crawl {
  crawledAt: string | null;
  pages: number;
  age: number | null;
  open: string[];
  truncated: boolean;
  problems: CrawlProblem[];
  setAside: string[];
}

/** The crawl as the rules read it, or null when there is none to read (no
 *  crawl, or one whose findings could not be read this week). */
function crawlOf(set: SignalSet): Crawl | null {
  const s = signal(set, 'seo.crawl');
  if (!s || s.meta?.state === 'unread') return null;
  const crawledAt = typeof s.meta?.crawledAt === 'string' ? s.meta.crawledAt : null;
  return {
    crawledAt,
    pages: s.n,
    age: crawlAgeDays(crawledAt, set.windowTo),
    open: Array.isArray(s.meta?.open) ? (s.meta.open as string[]) : [],
    truncated: s.meta?.truncated === true,
    problems: signalsOf(set, 'seo.crawl_problem').map((p) => p.meta?.problem as CrawlProblem).filter(Boolean),
    setAside: signalsOf(set, 'seo.crawl_set_aside').map((p) => p.subject),
  };
}

const isStale = (c: Crawl): boolean => c.age != null && c.age > CRAWL_STALE_DAYS;

/** The impact of a problem on pages with no measured visit: under one visit. */
const NO_TRAFFIC = 0.5;

/**
 * "From an older crawl, on 2026-07-08." past 30 days; otherwise when it ran. CVL-399: the date, never an age — the
 * body is stored and read for weeks, so "45 days ago" or "today" froze at the run (a hidden to-do said "33 days ago").
 */
function when(c: Crawl): string {
  const day = c.crawledAt ? c.crawledAt.slice(0, 10) : null;
  if (c.age != null && c.age > CRAWL_FRESH_DAYS && day) return `From an older crawl, on ${day}.`;
  return day ? `Found by the crawl on ${day}.` : 'Found by the last crawl.';
}

const pathOf = (u: string): string => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};

function findingFor(p: CrawlProblem, c: Crawl): Candidate {
  const chip = chipOf(p);
  // Q3: a crawl over 30 days old lists nothing above Watch.
  const severity = c.age != null && c.age > CRAWL_FRESH_DAYS && chip === 'broken' ? 'warn' : chip;
  const listed = p.pages.length;
  const shown = p.pages.slice(0, 5).map(pathOf);
  const measured = listed - p.unmeasuredPages;
  const counted =
    listed === 0
      ? ''
      : measured > 0
        ? ` Your tracker counted ${full(p.sessions)} ${plural(p.sessions, 'visit', 'visits')} and ${full(p.conversions)} ` +
          `${plural(p.conversions, RESULTS.unknown.one, RESULTS.unknown.many)} on ${listed === p.pageCount ? (listed === 1 ? 'it' : 'them') : `the ${full(listed)} pages listed`} this week` +
          (p.unmeasuredPages > 0 ? `; ${full(p.unmeasuredPages)} ${plural(p.unmeasuredPages, 'has', 'have')} no tracker reading.` : '.')
        : ` Your tracker has no reading for ${listed === 1 ? 'that page' : 'those pages'} this week.`;
  const partial = !p.pagesComplete && p.pageCount > listed ? ` We list ${full(listed)} of the ${full(p.pageCount)} pages here; SEO › Site audit has them all.` : '';
  const setAside =
    p.setAside > 0
      ? ` ${full(p.setAside)} more ${plural(p.setAside, 'page carries', 'pages carry')} it but ${plural(p.setAside, 'was', 'were')} set aside because ${plural(p.setAside, 'it looks', 'they look')} deliberate (cart, checkout, account, thank-you, search) — estimated.`
      : '';
  return {
    ruleId: 'seo.crawl-problem',
    stableKey: `seo:defect:${p.id}`,
    subjectKind: 'site',
    subject: p.id,
    surface: 'seo',
    severity,
    effort: 'medium',
    lane: 'search',
    evidenceClass: 'indexed',
    claimClass: CLASS[p.impactClass ?? ''] ?? 'H',
    laneState: 'ok',
    refusalGuard: GUARD,
    title: p.pageCount > 0 ? `${p.title} — on ${full(p.pageCount)} ${plural(p.pageCount, 'page', 'pages')}` : p.title,
    body: `${when(c)}${p.why ? ` ${p.why}` : ''}${counted}${partial}${setAside}`,
    fix: p.fix ?? `Fix ${p.title.toLowerCase()} on those pages, then run the crawl again.`,
    metricName: 'Pages with this problem',
    metricValue: p.pageCount,
    // Q2: ONE basis, the measured visits on its pages, as a share of the
    // site's sessions (a converting visit is already a visit; conversions only
    // break a tie in the order). With no measured visit the STORED figure is
    // the real 0 and the owner sees no number; the engine ranks it as half a
    // visit (`rankFloor`): above 0, so a Fix there never sinks under every
    // Note, and below any problem the tracker saw one visit on.
    denominator: null,
    rate: null,
    confidence: 0.9,
    impactSessions: p.sessions,
    ...(p.sessions > 0 ? {} : { rankFloor: NO_TRAFFIC }),
    impactNote: p.sessions > 0
      ? 'visits this week to pages carrying this problem'
      : 'no measured visits this week on pages carrying this problem',
    unit: 'pages',
    stakeCount: p.pageCount, // IR-3: the pages carrying it, not the visits that rank it
    evidence: [
      { name: 'Problem (indexed)', value: p.title },
      { name: 'Pages affected', value: p.pageCount },
      ...(shown.length ? [{ name: 'Pages', value: shown.join(' · ') + (p.pageCount > shown.length ? ` and ${full(p.pageCount - shown.length)} more` : '') }] : []),
      ...(measured > 0 ? [{ name: 'Visits counted (measured)', value: p.sessions }, { name: `${RESULTS.unknown.headline} counted (measured)`, value: p.conversions }] : []),
      ...(p.unmeasuredPages > 0 ? [{ name: 'Pages with no tracker reading', value: p.unmeasuredPages }] : []),
      ...(p.setAside > 0 ? [{ name: 'Set aside as deliberate (estimated)', value: p.setAside }] : []),
      ...(c.crawledAt ? [{ name: 'Crawl', value: c.crawledAt.slice(0, 10) }] : []),
    ],
  };
}

/** Not a finding, a reason: a page set aside (the footer counts it), or a
 *  problem now in the roll-up (its open row leaves saying so). */
function holdOf(key: string, subject: string, hold: NonNullable<Candidate['hold']>): Candidate {
  return {
    ruleId: 'seo.crawl-problem', stableKey: key, subjectKind: 'page', subject, surface: 'seo',
    severity: 'info', effort: 'small', lane: 'search', evidenceClass: 'indexed', laneState: 'ok', title: subject, body: '',
    evidence: [], metricName: null, metricValue: null, denominator: null, rate: null, confidence: 0, impactSessions: 0, hold,
  };
}
const setAsideHold = (path: string): Candidate =>
  holdOf(`seo:deliberate:${path}`, path, { code: 'deliberate', page: path, reason: `set aside: ${path} looks deliberate (estimated)` });
const platformHold = (p: CrawlProblem): Candidate =>
  holdOf(`seo:defect:${p.id}`, p.id, { code: 'deliberate', platform: true, page: p.id, reason: `set aside: the files ${p.id} names belong to the site's platform` });
const rolledUpHold = (p: CrawlProblem): Candidate =>
  holdOf(`seo:defect:${p.id}`, p.id, { code: 'rolled_up', page: p.id, reason: `${p.id} is in the smaller-problems roll-up this week` });

const crawlProblem: Rule = {
  id: 'seo.crawl-problem',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'indexed',
  claimClass: 'H',
  refusalGuard: GUARD,
  claimType: 'fact',
  effort: 'medium',
  defaults: {},
  fire(set) {
    const c = crawlOf(set);
    if (!c) return [];
    const holds = [...c.setAside.map(setAsideHold), ...c.problems.filter((p) => p.platformOnly).map(platformHold)];
    // Q3: past 90 days nothing is re-listed; the open rows stay open (the
    // weekly job keeps them) and seo.crawl-stale asks for a new crawl.
    if (isStale(c)) return holds;
    const { own, rest } = selectCrawlProblems(c.problems, c.open);
    return [...own.map((p) => findingFor(p, c)), ...rest.map(rolledUpHold), ...holds];
  },
};

const crawlMore: Rule = {
  id: 'seo.crawl-more',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'indexed',
  claimClass: 'H',
  refusalGuard: GUARD,
  claimType: 'fact',
  effort: 'medium',
  defaults: {},
  fire(set) {
    const c = crawlOf(set);
    if (!c || isStale(c)) return [];
    const { rest } = selectCrawlProblems(c.problems, c.open);
    if (rest.length === 0) return [];
    const notes = rest.filter((p) => chipOf(p) === 'info').length;
    const biggest = [...rest].sort((a, b) => b.pageCount - a.pageCount).slice(0, 3);
    return [
      {
        ruleId: 'seo.crawl-more',
        stableKey: 'seo:crawl:more',
        subjectKind: 'site',
        subject: '',
        surface: 'seo',
        severity: 'info',
        effort: 'medium',
        lane: 'search',
        evidenceClass: 'indexed',
        claimClass: 'H',
        laneState: 'ok',
        refusalGuard: GUARD,
        title: `${full(rest.length)} more ${plural(rest.length, 'issue', 'issues')} in Site audit`, // S11 plain title
        body:
          `${when(c)} Besides the ones listed here, the crawl found ${full(rest.length)} more problem ` +
          `${plural(rest.length, 'type', 'types')}${notes > 0 ? `, ${full(notes)} of them ${plural(notes, 'a note', 'notes')}` : ''}. ` +
          `The ones on the most pages: ${biggest.map((p) => `${p.title} (${full(p.pageCount)} ${plural(p.pageCount, 'page', 'pages')})`).join(', ')}.`,
        fix: 'See them in SEO › Site audit, where each one lists the pages it is on and what to change.',
        metricName: 'Problem types not listed here',
        metricValue: rest.length,
        denominator: null,
        rate: null,
        confidence: 0.9,
        impactSessions: 0,
        impactNote: 'problem types the crawl found, listed in the SEO room',
        unit: 'problem types',
        stakeCount: rest.length, // IR-3
        evidence: [
          { name: 'Problem types', value: rest.length },
          ...(notes > 0 ? [{ name: 'Of them notes', value: notes }] : []),
          ...biggest.map((p) => ({ name: p.title, value: `${full(p.pageCount)} ${plural(p.pageCount, 'page', 'pages')}` })),
          // S9-4: which problems these are, so the to-do opens Site audit showing just them (?only=).
          { name: 'Problem ids', value: rest.map((p) => p.id).join(',') },
        ],
      },
    ];
  },
};

const crawlStale: Rule = {
  id: 'seo.crawl-stale',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'indexed',
  claimClass: 'H',
  refusalGuard: GUARD,
  claimType: 'fact',
  effort: 'small',
  defaults: {},
  fire(set) {
    const c = crawlOf(set);
    if (!c || !isStale(c)) return [];
    return [
      {
        ruleId: 'seo.crawl-stale',
        stableKey: 'seo:crawl:stale',
        subjectKind: 'site',
        subject: '',
        surface: 'seo',
        severity: 'warn',
        effort: 'small',
        lane: 'search',
        evidenceClass: 'indexed',
        claimClass: 'H',
        laneState: 'ok',
        refusalGuard: GUARD,
        title: `Your last crawl is ${full(c.age)} days old, so these SEO to-dos may be out of date`,
        body:
          `The crawl problems listed from it are kept as they were, not re-checked: a crawl from ` +
          `${c.crawledAt?.slice(0, 10)} says what the pages were then, not now.`,
        fix: 'Run a new crawl from the SEO page. It quotes its cost before it spends anything.',
        metricName: 'Days since the last crawl',
        metricValue: c.age,
        denominator: null,
        rate: null,
        confidence: 1,
        impactSessions: 0,
        impactNote: 'the age of the crawl the SEO to-dos rest on',
        evidence: [{ name: 'Last crawl', value: c.crawledAt?.slice(0, 10) ?? '' }],
      },
    ];
  },
};

export const SEO_CRAWL_RULES: Rule[] = [crawlProblem, crawlMore, crawlStale];

/**
 * #3: the rules whose open rows the weekly job must NOT resolve this run,
 * because their substrate was not re-read: a crawl the crawler did not answer
 * for keeps every crawl row (and the structured-data one, read from the same
 * rows); a crawl over 90 days old, or one that stopped at its page cap, keeps
 * the problems it listed, which nothing re-checked. Persisted as "not
 * rechecked this week"; a problem held as rolled up still leaves (persist.ts).
 */
export function crawlKeepOpen(set: SignalSet): string[] {
  const s = signal(set, 'seo.crawl');
  if (!s) return [];
  // The legacy rule's rows (seo.issue-on-earning-page, same keys) are crawl rows too.
  const listed = ['seo.crawl-problem', 'seo.crawl-more', 'seo.issue-on-earning-page'];
  if (s.meta?.state === 'unread') return [...listed, 'seo.crawl-stale', 'seo.no-structured-data'];
  const c = crawlOf(set);
  // A crawl that stopped at its page cap never re-read the pages past it.
  return c && (isStale(c) || c.truncated) ? listed : [];
}
