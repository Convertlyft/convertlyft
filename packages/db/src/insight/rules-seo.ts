/**
 * The SEO rules — the surface the weekly review declared and never covered.
 *
 * `Surface` has listed `'seo'` since the engine was written and no rule ever
 * emitted it, so the SEO page rendered "nothing here needs your attention" in
 * win-green above a crawl full of defects. Absence of a rule is not absence of
 * a problem, and these three close the gap.
 *
 * They live in their own file because `rules.ts` is already past the 500-line
 * limit; the registry imports them and nothing else changes.
 *
 * WHAT THESE MAY AND MAY NOT SAY. Two of the three are search-lane class H and
 * E — hygiene and eligibility — and `guardClaim` in engine.ts fails the run if
 * either words itself as a ranking lever. That is not pedantry: "add schema and
 * you will rank higher" is the single most-repeated false claim in this
 * industry, and the guard exists so this engine cannot join in. Only
 * `seo.rank-lost` is class R, because it reports a position we measured
 * ourselves rather than a lever we are recommending.
 */

import type { Candidate, Rule } from './types';
import { signal } from './signals';
import { wilsonLower } from './math';
import { SEO_CRAWL_RULES } from './rules-seo-crawl';
import { full } from './rules-shared';
import { BRAND_COPY } from './brand-copy';

/** How stale the crawl these findings rest on is, said plainly. A crawl is
 *  owner-triggered and occasional, so it is routinely older than the window
 *  and every sentence built on it has to admit that. */
function crawlAge(crawledAt: unknown): string {
  if (typeof crawledAt !== 'string') return 'the last crawl';
  const ms = Date.parse(crawledAt);
  if (Number.isNaN(ms)) return 'the last crawl';
  // CVL-399: the date, never "N days ago" — the body is stored, and an age froze at the run.
  return `the crawl on ${new Date(ms).toISOString().slice(0, 10)}`;
}

/** The same phrase where a sentence starts. Every use of `crawlAge` in a body
 *  below follows a full stop, and the lowercase version read as a typo. */
function CrawlAge(crawledAt: unknown): string {
  const said = crawlAge(crawledAt);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/**
 * No structured data anywhere the crawler looked.
 *
 * Class E — eligibility. Structured data does not move a position; it makes a
 * page eligible for an appearance it cannot otherwise have. The wording says
 * exactly that and nothing more, which is the whole reason the class exists.
 */
const noStructuredData: Rule = {
  id: 'seo.no-structured-data',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'measured',
  claimClass: 'E',
  refusalGuard:
    'structured data is eligibility for an appearance, never a ranking factor — and the crawler reports presence, never whether the right type was used',
  claimType: 'fact',
  effort: 'medium',
  defaults: { minPages: 5, minShare: 0.8 },
  fire(set, thr) {
    const s = signal(set, 'seo.no_structured_data');
    if (!s || (s.denominator ?? 0) < thr('minPages')) return [];
    if ((s.rate ?? 0) < thr('minShare')) return [];
    return [
      {
        ruleId: 'seo.no-structured-data',
        stableKey: 'seo:no-structured-data',
        subjectKind: 'site' as const,
        subject: '',
        surface: 'seo' as const,
        severity: 'info' as const,
        effort: 'medium' as const,
        lane: 'search' as const,
        evidenceClass: 'measured' as const,
        claimClass: 'E' as const,
        laneState: 'ok' as const,
        refusalGuard:
          'structured data is eligibility for an appearance, never a ranking factor — and the crawler reports presence, never whether the right type was used',
        title: `${full(s.n)} of ${full(s.denominator)} pages do not tell Google what they are`, // S11 plain title (the bracket term is in the body)
        body:
          `${CrawlAge(s.meta?.crawledAt)} found no Schema.org markup on ${full(s.n)} of the ` +
          `${full(s.denominator)} pages it read. Structured data is what Google builds a rich result ` +
          `from — an address and opening hours for a business, the questions on an FAQ page. ` +
          `Adding it makes those appearances possible; it does not on its own change where a ` +
          `page sits in the results, and anyone who tells you otherwise is selling something.`,
        fix:
          'Add structured data (JSON-LD) that says what each page is, starting with the pages about your ' +
          'business and your services, then check them in Google’s Rich Results Test.',
        metricName: 'Pages with no structured data',
        metricValue: s.n,
        denominator: s.denominator,
        rate: s.rate,
        confidence: wilsonLower(s.n, s.denominator ?? 1),
        // Pages, matching the denominator's unit — `impactNote` names it, the
        // way the vitals and scroll rules name loads and views.
        impactSessions: s.n,
        impactNote: 'pages that cannot earn a rich result as they stand',
        // CVL-846 S20: pages, as the denominator is (the rate read "of visits"), and the stake is pages, not a flow.
        unit: 'pages',
        stakeUnit: 'pages',
        evidence: [
          { name: 'Pages with none', value: s.n },
          { name: 'Pages crawled', value: Number(s.denominator ?? 0) },
        ],
      } satisfies Candidate,
    ];
  },
};

/**
 * A keyword we found earlier in the week and could not find later in it.
 *
 * Class R: this is a position WE measured, twice, on the same depth — not a
 * lever being recommended. The wording carries the depth every time, because
 * "not found in the top 100" is a measurement and "not ranking" is a claim
 * about the whole index that we cannot make.
 */
const rankLost: Rule = {
  id: 'seo.rank-lost',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'measured',
  claimClass: 'R',
  refusalGuard:
    'not found inside the depth we paid to check is not "not ranking", and one week of movement is not a trend',
  claimType: 'fact',
  effort: 'medium',
  defaults: { minLost: 1 },
  fire(set, thr) {
    const s = signal(set, 'seo.rank_lost');
    if (!s || s.n < thr('minLost')) return [];
    const lost = (s.meta?.keywords ?? []) as Array<{
      keyword: string;
      wasPosition: number;
      depth: number;
    }>;
    const depth = lost[0]?.depth ?? 100;
    const named = lost
      .slice(0, 5)
      .map((k) => `“${k.keyword}” (was ${k.wasPosition})`)
      .join(', ');
    return [
      {
        ruleId: 'seo.rank-lost',
        stableKey: 'seo:rank-lost',
        subjectKind: 'site' as const,
        subject: '',
        surface: 'seo' as const,
        severity: 'warn' as const,
        effort: 'medium' as const,
        lane: 'search' as const,
        evidenceClass: 'measured' as const,
        claimClass: 'R' as const,
        laneState: 'ok' as const,
        refusalGuard:
          'not found inside the depth we paid to check is not "not ranking", and one week of movement is not a trend',
        title: `${full(s.n)} of ${full(s.denominator)} tracked searches dropped out of the top ${depth} this week`,
        body:
          `We found ${named}${lost.length > 5 ? ` and ${full(lost.length - 5)} more` : ''} earlier in ` +
          `the week and did not find ${lost.length === 1 ? 'it' : 'them'} in a later check of the ` +
          `same top ${depth}. That is what we measured, on one device in one location — it means ` +
          `the page was not in the first ${depth} results we looked through, not that it is gone ` +
          `from Google. A single week of movement is not a trend; two in a row is worth a look.`,
        fix:
          `Check the page that used to hold ${lost[0]?.keyword ? `“${lost[0].keyword}”` : 'the search'} ` +
          // S3: crawl issues are SEO › Site audit.
          `still opens — SEO › Site audit lists the pages the latest crawl found redirecting or broken.`,
        metricName: 'Searches lost from the checked depth',
        metricValue: s.n,
        denominator: s.denominator,
        rate: s.rate,
        confidence: 0.7,
        // Searches, matching the denominator (searches read this window).
        // Zero here would have scored every lost ranking at the bottom of the
        // list regardless of how many were lost.
        impactSessions: s.n,
        impactNote: 'tracked searches we no longer saw the site in',
        // CVL-846 S20: searches, as the denominator is (the rate read "of visits"), and the stake is searches.
        unit: 'searches',
        stakeUnit: 'tracked searches',
        evidence: [
          { name: 'Searches lost', value: s.n },
          { name: 'Searches read this window', value: Number(s.denominator ?? 0) },
          { name: 'Depth checked', value: `top ${depth}` },
        ],
        prediction: { metric: 'seo.rank_lost', direction: 'down', deltaPct: -50, afterDays: 14 },
      } satisfies Candidate,
    ];
  },
};

/**
 * We have never measured search for this site.
 *
 * The other three rules cover a site with data. This one covers the state
 * that used to be handled by the SEO surface simply not being in
 * COVERED_SURFACES — and which, now that it is, would otherwise render as a
 * green "nothing needs your attention" over a site nobody has ever crawled.
 *
 * NO `claimClass`, deliberately, and not as a way around `guardClaim`. The
 * classes describe what a search CLAIM is about — a ranking signal, an
 * eligibility, a comprehension or hygiene item. This finding makes no claim
 * about search at all; it reports that we have no measurement. `laneState:
 * 'absent'` is the field that carries exactly that, and it is what the type
 * documents it for.
 *
 * IT NEVER APPEARS IN THE RANKED LIST, and that is correct. `SAYABLE` in
 * engine.ts drops every `absent` candidate before ranking, because "we cannot
 * measure this yet" is not a finding to work through. What this rule actually
 * does is put the surface into `EngineOutput.absentSurfaces`, which is
 * persisted on the run and read by the insights card — so the card says "there
 * was nothing on it to measure" instead of the green all-clear. The rule's
 * title and body are written out in full anyway: the moment the report grows
 * its own "cannot measure" section, this is the sentence that belongs in it.
 */
const seoNotSetUp: Rule = {
  id: 'seo.not-set-up',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'measured',
  refusalGuard:
    'never let an unmeasured site read as a clean one — no crawl and no readings is missing data, not a pass',
  claimType: 'fact',
  effort: 'small',
  defaults: { always: 1 },
  fire(set, thr) {
    const s = signal(set, 'seo.absent');
    if (!s || s.n < thr('always')) return [];
    return [
      {
        ruleId: 'seo.not-set-up',
        stableKey: 'seo:not-set-up',
        subjectKind: 'site' as const,
        subject: '',
        surface: 'seo' as const,
        severity: 'info' as const,
        effort: 'small' as const,
        lane: 'search' as const,
        evidenceClass: 'measured' as const,
        laneState: 'absent' as const,
        refusalGuard:
          'never let an unmeasured site read as a clean one — no crawl and no readings is missing data, not a pass',
        title: 'We have not measured search for this site yet',
        body:
          'No crawl has run and no searches are being checked for this site, so the SEO page has ' +
          'nothing to report. That is missing data, not a clean bill of health — the weekly ' +
          'review cannot tell you anything about search here until one of the two exists.',
        fix:
          // "This page" is What to do, where the finding is read; both
          // controls are in the SEO room.
          'Set up tracking for the searches you care about, then run a crawl. Both are on the SEO ' +
          'page, and both quote their cost before they spend anything.',
        metricName: null,
        metricValue: null,
        denominator: null,
        rate: null,
        confidence: 1,
        impactSessions: 0,
        impactNote: 'nothing measured on this surface',
        evidence: [],
      } satisfies Candidate,
    ];
  },
};

// #3 (touch-ups 2026-10-11): `seo.issue-on-earning-page` is replaced by the
// crawl rules in rules-seo-crawl.ts, which say every crawl problem, not only
// those on a page that converted that week.
/**
 * CVL-463 #4 (owner 2026-10-31): Google may read the site's own name as something else (our own "convertlyft" search
 * showed Lyft questions). Class R: it reports a page we measured; its steps make the name consistent and promise no
 * position. Only from a tracked brand search's stored page, so it buys nothing; the digest waits 28 days after the first
 * crawl (seo-digest.ts BRAND_SETTLE_DAYS), since a new site is not found on its own name at once.
 */
const brandUnrecognised: Rule = {
  id: 'seo.brand-unrecognised',
  surface: 'seo',
  lane: 'search',
  evidenceClass: 'measured',
  claimClass: 'R',
  refusalGuard: 'one results page, on one device in one place, is what we measured; the steps make the name consistent and promise no position',
  claimType: 'fact',
  effort: 'medium',
  defaults: {},
  fire(set) {
    const s = signal(set, 'seo.brand_unrecognised');
    const m = s?.meta as { brand?: string; date?: string; question?: string } | undefined;
    if (!s || !m?.brand || !m.date || !m.question) return [];
    return [
      {
        ruleId: 'seo.brand-unrecognised',
        stableKey: 'seo:brand-unrecognised',
        subjectKind: 'site' as const,
        subject: '',
        surface: 'seo' as const,
        severity: 'warn' as const,
        effort: 'medium' as const,
        lane: 'search' as const,
        evidenceClass: 'measured' as const,
        claimClass: 'R' as const,
        laneState: 'ok' as const,
        refusalGuard: 'one results page, on one device in one place, is what we measured; the steps make the name consistent and promise no position',
        title: BRAND_COPY.title,
        body: `${BRAND_COPY.why(m.brand, m.date)} ${BRAND_COPY.example(m.question)}`,
        fix: BRAND_COPY.steps.join(' '),
        metricName: `${BRAND_COPY.check.charAt(0).toUpperCase()}${BRAND_COPY.check.slice(1)}`,
        metricValue: s.n,
        denominator: s.denominator,
        rate: s.rate,
        confidence: 0.6,
        impactSessions: s.n,
        impactNote: BRAND_COPY.impactNote,
        // CVL-846 S20: the checks of the site's own name, not visits.
        unit: 'searches',
        stakeUnit: 'tracked searches',
        evidence: [
          { name: BRAND_COPY.evidence.search, value: m.brand },
          { name: BRAND_COPY.evidence.checkedOn, value: m.date },
          { name: BRAND_COPY.evidence.question, value: m.question },
        ],
        prediction: { metric: 'seo.brand_unrecognised', direction: 'down', deltaPct: -100, afterDays: 28 },
      } satisfies Candidate,
    ];
  },
};

export const SEO_RULES: Rule[] = [...SEO_CRAWL_RULES, noStructuredData, rankLost, seoNotSetUp, brandUnrecognised];
