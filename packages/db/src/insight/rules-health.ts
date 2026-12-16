/**
 * Whether the site itself is working — the Health and Errors surfaces.
 *
 * The load-bearing idea in this file: spending the worst severity we have on
 * Safari's autofill bridge is how an owner learns to ignore the whole card, so
 * browser noise is separated from site code before anything is said about
 * either. The separation is the Errors room's own stored placement (fix batch
 * m3–4, #5), not a list kept here — `BENIGN_ERROR` became the room's rule 4.
 */

import type { Rule } from './types';
import { signal, signalsOf } from './signals';
import { silenceOf, type ResultTrail } from './result-trail';
import { countConfidence, pct, wilsonLower } from './math';
import { aOrAn, sessionsOf, trunc, candidate, full, resultsOf } from './rules-shared';

// CVL-388 S11 plain titles, in the glossary's SPEED words with the Core Web Vitals name in brackets (D5).
const VITAL_TITLE: Record<string, string> = {
  lcp: 'Pages load slowly (LCP)', inp: 'Pages react slowly to a tap (INP)', cls: 'Pages jump while loading (CLS)',
  fcp: 'Pages take long to show anything (FCP)', ttfb: 'The server answers slowly (TTFB)',
};
const VITAL_HINT: Record<string, string> = {
  lcp: 'the biggest thing on the page paints late — usually an oversized hero image or a slow server',
  inp: 'taps and clicks answer slowly — long JavaScript tasks are the usual cause',
  cls: 'the layout jumps while loading — reserve height for images and embeds',
  fcp: 'the first pixel arrives late — check render-blocking scripts and fonts',
  ttfb: 'the server answers slowly — check hosting and caching',
};

const vitalPoor: Rule = {
  id: 'health.vital-poor',
  surface: 'health',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'INP from our tracker alone never grounds a to-do; speed is not a portable constant for sales',
  claimType: 'level',
  effort: 'large',
  defaults: { minMeasured: 30, maxPoorShare: 0.1 },
  fire(set, thr) {
    const measured = signalsOf(set, 'vitals.poor_share').filter((s) => (s.denominator ?? 0) >= thr('minMeasured'));
    return measured
      .filter((s) => (s.rate ?? 0) > thr('maxPoorShare'))
      .map((s) =>
        candidate(
          {
            ruleId: 'health.vital-poor',
            stableKey: `health:vital:${s.subject}`,
            subjectKind: 'site',
            subject: s.subject,
            surface: 'health',
            severity: (s.rate ?? 0) > 0.25 ? 'broken' : 'warn',
            effort: 'large',
          },
          {
            // Owner words: a measured load is one page view, so it says page views, never "loads".
            title: `${VITAL_TITLE[s.subject] ?? 'Pages are slow'} on ${pct(s.n, s.denominator)}% of page views`, // S11: glossary SPEED words
            body: `${full(s.n)} of ${full(s.denominator)} measured page views came back in the poor band for ${s.subject.toUpperCase()} — ${VITAL_HINT[s.subject] ?? 'above Google’s poor threshold'}.`,
            // The finding carries no page list; Site health's "Where it's slow" is the real one.
            fix: `Start with the slowest pages under "Where it’s slow" on the Site health page, not the site as a whole.`,
            metricName: `${s.subject.toUpperCase()} poor share`,
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: wilsonLower(s.n, s.denominator ?? 1),
            impactSessions: s.n,
            impactNote: 'page loads in the poor band',
            unit: 'page loads',
            test: {
              claim: 'level',
              successes: s.n,
              trials: s.denominator ?? 0,
              baseline: thr('maxPoorShare'),
              side: 'above',
              k: measured.length,
            },
            evidence: [
              { name: 'Metric', value: s.subject.toUpperCase() },
              { name: 'Poor loads', value: s.n },
              { name: 'Measured loads', value: Number(s.denominator ?? 0) },
              ...(s.meta?.p75 != null ? [{ name: 'p75', value: String(s.meta.p75) }] : []),
            ],
            prediction: { metric: `vitals.poor_share:${s.subject}`, direction: 'down', deltaPct: -40, afterDays: 21 },
          },
        ),
      );
  },
};

const slowPage: Rule = {
  id: 'health.slow-page',
  surface: 'health',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'one second of load time is not seven percent of sales',
  claimType: 'level',
  effort: 'medium',
  defaults: { minMeasured: 20, minPoorShare: 0.08 },
  fire(set, thr) {
    const pages = signalsOf(set, 'page.slow').filter((s) => (s.denominator ?? 0) >= thr('minMeasured'));
    return pages
      .filter((s) => (s.rate ?? 0) >= thr('minPoorShare'))
      .map((s) =>
        candidate(
          {
            ruleId: 'health.slow-page',
            stableKey: `health:slow:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'health',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `${s.subject} is slow for one visitor in ${Math.max(2, Math.round(1 / (s.rate || 1)))}`,
            body: `${full(s.n)} of ${full(s.denominator)} measured page views of ${s.subject} were very slow. The typical visitor may be fine; these are not.`,
            fix: `Open ${s.subject} on a phone with a weak signal and watch what appears last; that is what to make smaller or load later.`,
            metricName: 'Very slow loads',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: wilsonLower(s.n, s.denominator ?? 1),
            impactSessions: s.n,
            impactNote: 'very slow page loads',
            unit: 'page loads',
            test: {
              claim: 'level',
              successes: s.n,
              trials: s.denominator ?? 0,
              baseline: thr('minPoorShare'),
              side: 'above',
              k: pages.length,
            },
            evidence: [
              { name: 'Page', value: s.subject },
              { name: 'Very slow loads', value: s.n },
              { name: 'Measured loads', value: Number(s.denominator ?? 0) },
            ],
            prediction: { metric: `page.slow:${s.subject}`, direction: 'down', deltaPct: -50, afterDays: 21 },
          },
        ),
      );
  },
};

/**
 * WHOSE ERROR IT IS IS THE ERRORS ROOM'S ANSWER, read from its stored column (Q13: every reader on the one
 * column; fix batch m3–4, #5). These rules used to read the tracker's `inApp` hint and a message list of
 * their own, so What to do said "Your code threw" for errors the room places as Platform, Network or
 * Browser. Site health's reader hands over the room's `owner` and `status` per message; a message with no
 * stored owner yet is nobody's, never the owner's.
 */
const SET_ASIDE_OWNERS = new Set(['ours', 'browser', 'network']);
const isYours = (s: { meta?: Record<string, unknown> }) => s.meta?.owner === 'yours' && s.meta?.status !== 'ignored';
const isSetAside = (s: { meta?: Record<string, unknown> }) => SET_ASIDE_OWNERS.has(String(s.meta?.owner));
/** The room's short ref (Ruling R3), so What to do opens the error itself. */
const refOf = (fingerprint: unknown) =>
  typeof fingerprint === 'string' && /^[0-9a-f]{8}/i.test(fingerprint) ? `CVL-E${fingerprint.slice(0, 8).toLowerCase()}` : null;

const realError: Rule = {
  id: 'errors.site-code',
  surface: 'errors',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never claim an error cost a sale without the funnel number beside it',
  claimType: 'presence',
  effort: 'medium',
  defaults: { minCount: 3 },
  fire(set, thr) {
    return signalsOf(set, 'error.thrown')
      .filter((s) => isYours(s) && s.n >= thr('minCount'))
      .map((s) => {
        const ref = refOf(s.meta?.fingerprint);
        const browsers = Object.entries((s.meta?.browsers ?? {}) as Record<string, number>).sort(
          (a, b) => b[1] - a[1],
        );
        const only = browsers.length === 1 ? ` Only on ${browsers[0]?.[0]}.` : '';
        return candidate(
          {
            ruleId: 'errors.site-code',
            stableKey: `errors:${s.subject}`,
            subjectKind: 'error',
            subject: s.subject,
            surface: 'errors',
            severity: 'broken',
            effort: 'medium',
          },
          {
            // S11 plain title: what happened and how often; the message itself is in the evidence (Message).
            title: `Something broke on your pages ${full(s.n)} ${s.n === 1 ? 'time' : 'times'}`, // glossary D20 (exception); the signal carries no page
            body: `${full(s.n)} times in this range, across ${pct(s.n, s.denominator) ?? '—'}% of visits.${only}`,
            // What the error's page on Errors really shows; it links to no session.
            fix: 'Open it on the Errors page for the stack, the page it happened on, and when it was first seen.',
            metricName: 'Occurrences',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: countConfidence(s.n),
            impactSessions: s.n,
            impactNote: 'times your code threw it',
            stakeUnit: 'times', // CVL-846 S20: the stake is how often it threw, not visits
            test: { claim: 'presence', sessions: sessionsOf(s) },
            evidence: [
              { name: 'Message', value: s.subject },
              { name: 'Occurrences', value: s.n },
              ...browsers.slice(0, 3).map(([b, n]) => ({ name: `Browser ${b}`, value: n })),
              ...(ref ? [{ name: 'Reference', value: ref }] : []),
            ],
            prediction: { metric: `error.thrown:${s.subject}`, direction: 'down', deltaPct: -95, afterDays: 7 },
          },
        );
      });
  },
};

const browserNoise: Rule = {
  id: 'errors.browser-noise',
  surface: 'errors',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never report browser noise as site code, and never report it as a fix',
  claimType: 'fact',
  effort: 'small',
  defaults: { minCount: 10 },
  fire(set, thr) {
    const noisy = signalsOf(set, 'error.thrown').filter(isSetAside);
    const total = noisy.reduce((a, s) => a + s.n, 0);
    if (total < thr('minCount')) return [];
    return [
      candidate(
        {
          ruleId: 'errors.browser-noise',
          stableKey: 'errors:browser-noise',
          subjectKind: 'site',
          subject: '',
          surface: 'errors',
          severity: 'info',
          effort: 'small',
        },
        {
          title: 'Most of your errors are not yours',
          body: `${full(total)} of the errors in this range come from visitors' browsers and extensions, from the network, or from Convertlyft's own tag, not from your site's code. The Errors page sets them aside so they stop crowding out the real ones.`,
          fix: 'Nothing to do. Named so you know we checked.',
          metricName: 'Non-site errors',
          metricValue: total,
          denominator: null,
          rate: null,
          confidence: 1,
          impactSessions: 0,
          impactNote: 'no visitor impact',
          evidence: noisy.slice(0, 6).map((s) => ({ name: trunc(s.subject, 60), value: s.n })),
        },
      ),
    ];
  },
};

/** "Oct 5" from a YYYY-MM-DD day, in UTC (the rollup's day). */
const shortDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * S14 (CVL-388, owner-approved 2026-10-20) — RESULTS THAT STOPPED BEING RECORDED while the step before them carries
 * on: a tag that broke, not a quiet week. result-trail.ts decides it from the site's own rate and says nothing unless
 * the silence is both long and unlikely; this words it with the numbers that make the case.
 */
const resultsStopped: Rule = {
  id: 'health.results-stopped',
  surface: 'health',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never from a site that has too few results to have a rate, or a silence its own rate explains',
  claimType: 'fact',
  effort: 'small',
  defaults: {},
  fire(set) {
    const trail = signal(set, 'result.trail', '')?.meta as unknown as ResultTrail | undefined;
    const silence = silenceOf(trail);
    if (!trail || !silence) return [];
    const R = resultsOf(set);
    const since = shortDay(trail.lastResultDay);
    const usual = Math.max(2, Math.round(1 / silence.rate));
    const expected = Math.max(1, Math.round(silence.expected));
    return [
      candidate(
        {
          ruleId: 'health.results-stopped',
          stableKey: `health:results-stopped:${trail.lastResultDay}`,
          subjectKind: 'site',
          subject: '',
          surface: 'health',
          severity: 'broken',
          effort: 'small',
        },
        {
          title: `${R.many[0]!.toUpperCase()}${R.many.slice(1)} stopped being recorded after ${since}`,
          body: (trail.lastResultPath
            ? `Your last ${R.one} was recorded on ${trail.lastResultPath} on ${since}. Since then ${trail.pathVisitsSince != null ? `${full(trail.pathVisitsSince)} ${trail.pathVisitsSince === 1 ? 'visit' : 'visits'} reached that page, and ` : ''}${full(trail.stepsSince)} ${trail.stepWord}, with no ${R.one} recorded. `
            : `${full(trail.stepsSince)} ${trail.stepWord} since ${since} and no ${R.one} recorded. `)
            + `At your usual 1 in ${usual}, about ${full(expected)} ${expected === 1 ? 'was' : 'were'} expected, so this is very unlikely to be a quiet spell.`,
          // The fix, named from the data: the page that recorded the last result is where its event went missing.
          fix: (trail.lastResultPath
            ? `Put the Convertlyft tag and its ${trail.resultKeys[0]} event back on ${trail.lastResultPath}.${SHOPIFY_THANKS.test(trail.lastResultPath) ? ' On Shopify, turn the Convertlyft pixel back on in Settings › Customer events.' : ''}`
            : `Put the Convertlyft tag and its ${trail.resultKeys[0]} event back on the page people see after ${aOrAnFor(R.one)}.`)
            + ` We check that ${R.many} are recorded again within 7 days.`,
          metricName: `${trail.stepWord} since the last ${R.one}`,
          metricValue: trail.stepsSince,
          denominator: null,
          rate: silence.rate,
          confidence: 1 - silence.pZero,
          impactSessions: trail.stepsSince,
          impactNote: `${trail.stepWord} with no ${R.one} recorded`,
          stakeUnit: trail.stepWord, // CVL-846 S20: the stake is the steps since the last result, not visits
          test: { claim: 'fact' },
          evidence: [
            { name: 'Last recorded', value: trail.lastResultDay },
            ...(trail.lastResultPath ? [{ name: 'Recorded on', value: trail.lastResultPath }] : []),
            ...(trail.pathVisitsSince != null ? [{ name: 'Visits to it since', value: trail.pathVisitsSince }] : []),
            { name: 'Step', value: trail.stepKey },
            { name: 'Steps since', value: trail.stepsSince },
            { name: 'Usual rate', value: `1 in ${usual}` },
            { name: 'Expected', value: Math.round(silence.expected * 10) / 10 },
            { name: 'Recorded', value: 0 },
          ],
          prediction: { metric: 'conversions', direction: 'up', deltaPct: 0, afterDays: 7 },
        },
      ),
    ];
  },
};
/** A Shopify order-status page: the fix there is the Customer events pixel, not a page edit. */
const SHOPIFY_THANKS = /\/(checkouts|orders)\/.*thank[_-]?you|\/thank_you\b/i;
const aOrAnFor = (word: string): string => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;


/**
 * CVL-388 S14 (grill Q9): a slow page that makes money — very slow for at least 1 in 12 of its measured loads and the
 * page where results start. The stake is those results, a count (no money: no site has told us a result's value).
 * health.slow-page still says the page is slow; diagnose() folds the two under one page.
 */
const slowMoneyPage: Rule = {
  id: 'health.slow-money-page',
  surface: 'health',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never say the slowness caused the lost results, and never turn them into money',
  claimType: 'level',
  effort: 'medium',
  defaults: { minMeasured: 20, minPoorShare: 0.08, minResults: 5 },
  fire(set, thr) {
    const R = resultsOf(set);
    const results = new Map(signalsOf(set, 'page.conversion').map((s) => [s.subject, s]));
    return signalsOf(set, 'page.slow')
      .filter((s) => (s.denominator ?? 0) >= thr('minMeasured') && (s.rate ?? 0) >= thr('minPoorShare'))
      .flatMap((s) => {
        const r = results.get(s.subject);
        if (!r || r.n < thr('minResults')) return [];
        const oneIn = Math.max(2, Math.round(1 / (s.rate || 1)));
        return [candidate(
          {
            ruleId: 'health.slow-money-page',
            stableKey: `health:slow-money:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'health',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `${s.subject} brings ${full(r.n)} ${r.n === 1 ? R.one : R.many} and is very slow for 1 in ${oneIn} loads`,
            body: `${full(s.n)} of ${full(s.denominator)} measured loads of ${s.subject} were very slow, and ${full(r.n)} of the visits that started on it ended in ${aOrAn(R.one)}. It is the slow page with the most riding on it.`,
            fix: `Make ${s.subject} load fast first: shrink its biggest image and load the scripts it does not need for the first screen after the page shows.`,
            metricName: 'Very slow page views',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: countConfidence(s.denominator ?? 0, 100),
            impactSessions: r.n,
            stakeCount: r.n,
            impactNote: `${R.many} from visits that started on this page`,
            unit: 'page views',
            // CVL-846 S20: the stake is results, not page views; the rate stays per page view.
            stakeUnit: R.many,
            test: { claim: 'presence', sessions: r.denominator ?? null },
            evidence: [
              { name: 'Page', value: s.subject },
              { name: 'Very slow page views', value: s.n },
              { name: 'Measured page views', value: s.denominator ?? 0 },
              { name: `${R.many.charAt(0).toUpperCase()}${R.many.slice(1)} from visits that started here`, value: r.n },
            ],
            prediction: { metric: `page.slow:${s.subject}`, direction: 'down', deltaPct: -50, afterDays: 21 },
          },
        )];
      });
  },
};

export const HEALTH_RULES: Rule[] = [vitalPoor, slowPage, slowMoneyPage, realError, browserNoise, resultsStopped];
