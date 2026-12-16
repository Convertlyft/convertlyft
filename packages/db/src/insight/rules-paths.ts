/**
 * Where people went, and which page is carrying the site — the Paths surface.
 *
 * THE COMPLAINT THIS FILE ANSWERS. The owner's words about the Paths page:
 * "i see many details ... however i am unable to understand what actions i
 * should take from this?" The page had exactly one rule, and that rule was
 * median-relative. `InsightsCard` is mounted on every surface, so a rule
 * declaring `surface: 'paths'` appears on that page with no UI work at all —
 * the whole fix is to have something true to say there.
 *
 * WHY THE MEDIAN WAS NOT ENOUGH (playbook §3.7, reproduced on prod). A page
 * [removed when published: a note that named a real site or a private business detail]
 * exit share is ~0.6, so 1.6x is 0.96 and a product page ending 100 of 143
 * visits stayed silent beside one ending 47 of 55. When everything bleeds,
 * nothing is an outlier. `exitSpike` now also fires on an absolute share, and
 * `cro.page-leak` / `cro.page-win` compare a page with the SITE's own outcome
 * rate rather than with the middle of a distribution — playbook §4E.
 *
 * WHAT THESE RULES COUNT. `cro.page-leak` and `cro.page-win` prefer the MAPPED
 * CONVERSION, per landing page, out of the sessions that arrived there — the
 * §4E measure, from the `page.conversion` signal. Where a workspace has mapped
 * nothing, or has mapped something that has never fired, they fall back to
 * contact clicks per page view and say so in the sentence. That fallback is not
 * an edge case: `install.conversion-mapping` is the top-scoring open insight on
 * [removed when published: a note that named a real site or a private business detail]
 * today. The two modes have separate wording in `WORDS` below, because a
 * sentence about one of them is false about the other.
 */

import type { Candidate, Rule } from './types';
import { signalsOf } from './signals';
import { countConfidence, median, pct, wilsonLower } from './math';
import { aOrAn, candidate, full, outcomeBaseline, per100, resultsOf } from './rules-shared';
// The provenance is STRUCTURAL, not a comment: change the constant in
// digest.ts and these move with it. Re-typing 0.2 and 50 here made three
// comments claim a link that nothing enforced. `digest.ts` imports nothing,
// so this costs stage 5 no dependency and no impurity.
import { CONVERSION_MIN_ENTERING_SESSIONS, CONVERSION_RELATIVE_THRESHOLD } from '../digest';
import { funnelEnds } from './expected-exit';
import { hidesExit } from './type-gate';
import { ROOMS, type ResultWords } from '../owner-words';


const exitSpike: Rule = {
  id: 'paths.exit-spike',
  surface: 'paths',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'an exit is not a bounce, and neither is a ranking signal',
  claimType: 'level',
  effort: 'medium',
  // TWO GATES, NOT ONE, because they answer two different questions. The
  // median catches a page that is worse than the rest of this site. The
  // absolute share catches a page that ends most of the visits reaching it
  // whatever the rest of the site does — which is the only thing left to say
  // when the whole site bleeds and the median has moved up to meet it.
  // `absoluteExit` is three visits in four: a share the sentence can stand on
  // without any comparison at all.
  defaults: { minViews: 20, overMedian: 1.6, absoluteExit: 0.75, siteWideShare: 0.5 },
  fire(set, thr) {
    const exits = signalsOf(set, 'page.exit').filter((s) => (s.denominator ?? 0) >= thr('minViews'));
    const mid = median(exits.map((s) => s.rate ?? 0).filter((r) => r > 0));
    if (mid == null || exits.length < 3) return [];
    const bleeding = exits.filter((s) => (s.rate ?? 0) >= thr('absoluteExit'));
    // WHEN EVERYTHING BLEEDS, THAT IS ONE FINDING ABOUT THE SITE.
    //
    // The absolute gate exists because the median goes silent on a uniformly
    // bleeding site — but on its own it then names EVERY page, ten times over,
    // each saying "this is not an outlier here; it is a page that ends the
    // visit, on a site where most pages do". Ten rows of that is the same
    // sentence ten times and it is still not the finding: the finding is that
    // the site does this, and no single page fix will move it. So above
    // `siteWideShare` the per-page absolute rows are replaced by one site row.
    // A genuine relative OUTLIER still gets its own line either way, because
    // "worse than the rest of your site" is a different claim that survives.
    //
    // #6: pages where leaving is expected (thank-you, confirmation, legal, a
    // funnel's last step) are left out of the site row — its count, its worst
    // list and the median it quotes. If the site only bled because of them,
    // the row is held as an expected exit and the pages still bleeding are
    // said one by one again.
    //
    // PT13: "expected" here is the one gate's HIDE (type-gate.ts) — a trusted
    // page type or a funnel end; a page whose type is only estimated stays in.
    const ends = funnelEnds(set);
    const expected = (s: { subject: string }) => hidesExit(s.subject, ends, set.pageTypes);
    const kept = exits.filter((s) => !expected(s));
    const keptBleeding = bleeding.filter((s) => !expected(s));
    const keptMid = median(kept.map((s) => s.rate ?? 0).filter((r) => r > 0)) ?? mid;
    const siteWideAll = bleeding.length > exits.length * thr('siteWideShare');
    const siteWide = keptBleeding.length > 0 && keptBleeding.length > kept.length * thr('siteWideShare');
    const out: Candidate[] = [];
    if (siteWideAll && !siteWide) {
      const worstExpected = [...bleeding].filter(expected).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))[0]!;
      out.push({
        ...candidate(
          { ruleId: 'paths.exit-spike', stableKey: 'paths:exit:site-wide', subjectKind: 'site', subject: '', surface: 'paths', severity: 'warn', effort: 'medium' },
          { title: 'Most of your pages end the visit', body: '', metricName: null, metricValue: null, denominator: null, rate: null, confidence: 0, impactSessions: 0, evidence: [] },
        ),
        hold: {
          code: 'expected_exit',
          page: worstExpected.subject,
          reason: 'not flagged: without the pages where leaving is expected, most pages do not end the visit (estimated)',
        },
      });
    }
    if (siteWide) {
      const n = keptBleeding.reduce((a, s) => a + s.n, 0);
      const den = keptBleeding.reduce((a, s) => a + (s.denominator ?? 0), 0);
      const worst = [...keptBleeding]
        .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))
        .slice(0, 3)
        .map((s) => `${s.subject} (${pct(s.n, s.denominator)}%)`)
        .join(', ');
      out.push(
        candidate(
          {
            ruleId: 'paths.exit-spike',
            stableKey: 'paths:exit:site-wide',
            subjectKind: 'site',
            subject: '',
            surface: 'paths',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: 'Most of your pages end the visit',
            body:
              `${full(keptBleeding.length)} of the ${full(kept.length)} pages we can measure end more than ${Math.round(thr('absoluteExit') * 100)}% of the visits that reach them — the worst are ${worst}. ` +
              `Across those pages ${full(n)} of ${full(den)} visits finished there. ` +
              `This is how the whole site behaves, so fixing one page will not move the total.`,
            fix:
              `Start with the busiest page on that list: give it one clear next step and see whether fewer visits end there by next week. ` +
              `If nothing moves, look at who is arriving instead — ${ROOMS.analytics.menu} shows what each source does after it lands.`,
            metricName: 'Visits ending on those pages',
            metricValue: n,
            denominator: den,
            rate: den > 0 ? n / den : null,
            confidence: wilsonLower(n, den || 1),
            impactSessions: n,
            impactNote: 'visits that ended on a page which ends most of its visits',
            unit: 'visits',
            stakeUnit: 'visits', // CVL-889 (Orchestrator 13 Nov): these visits ended here, they did not go through: said in its own words
            test: { claim: 'level', successes: n, trials: den, baseline: 0.5, side: 'above', per: 'page views' },
            evidence: [
              { name: 'Pages ending most visits', value: `${keptBleeding.length} of ${kept.length}` },
              { name: 'Worst', value: worst },
              { name: 'Site median exit share', value: `${Math.round(keptMid * 100)}%` },
            ],
            // No prediction: there is no site-level exit metric for the verify
            // stage to read back, and naming one page's would check the wrong
            // thing. A finding that cannot be verified teaches nothing, which
            // is the right price for not inventing a claim we cannot check.
          },
        ),
      );
    }
    return exits
      .filter((s) => {
        const outlier = (s.rate ?? 0) >= mid * thr('overMedian');
        const absolute = (s.rate ?? 0) >= thr('absoluteExit');
        return outlier || (absolute && !siteWide);
      })
      .map((s) => {
        const outlier = (s.rate ?? 0) >= mid * thr('overMedian');
        return candidate(
          {
            ruleId: 'paths.exit-spike',
            // One key per page (IR-1: a ":usual" key made a page crossing the bar close its to-do and open another).
            // Whether it is an outlier is its evidence ("Why it fired"), which its title and place read (titles.ts).
            stableKey: `paths:exit:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'paths',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: outlier
              ? `${s.subject} ends more visits than the rest of the site`
              : `Most visits to ${s.subject} end there`,
            body: outlier
              ? `${pct(s.n, s.denominator)}% of visits to ${s.subject} end there, against a site median of ${Math.round(mid * 100)}%. ${full(s.n)} visits in this range finished on that page.`
              : `${pct(s.n, s.denominator)}% of visits to ${s.subject} end there — ${full(s.n)} of ${full(s.denominator)}. The rest of your site sits at a median of ${Math.round(mid * 100)}%, so this is not an outlier here; it is a page that ends the visit, on a site where most pages do.`,
            fix: `Give ${s.subject} one clear next step — the one thing you want people to do after reading it — where the reading stops, not at the very bottom. Compare it with a page where fewer visits end (see "Where visits end" on the ${ROOMS.paths.menu} page).`,
            metricName: 'Exit share',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: wilsonLower(s.n, s.denominator ?? 1),
            impactSessions: s.n,
            impactNote: 'visits that ended on this page',
            unit: 'visits',
            stakeUnit: 'visits', // CVL-889 (Orchestrator 13 Nov): these visits ended here, they did not go through: said in its own words
            // The claim is the sentence's: above the site's median, or (the
            // absolute gate) that most visits end here.
            test: {
              claim: 'level',
              successes: s.n,
              trials: s.denominator ?? 0,
              baseline: outlier ? mid : 0.5,
              per: 'page views',
              side: 'above',
              k: exits.length,
            },
            evidence: [
              { name: 'Page', value: s.subject },
              { name: 'Exits', value: s.n },
              { name: 'Page views in range', value: Number(s.denominator ?? 0) },
              { name: 'Site median exit share', value: `${Math.round(mid * 100)}%` },
              { name: 'Why it fired', value: outlier ? 'above the site median' : 'above three visits in four' },
            ],
            prediction: { metric: `page.exit:${s.subject}`, direction: 'down', deltaPct: -20, afterDays: 21 },
          },
        );
      })
      .concat(out);
  },
};

/**
 * The two vocabularies, kept apart on purpose.
 *
 * `outcomeBaseline` returns one of two different measurements, and the sentence
 * for each is not a rewording of the other — they count different things over
 * different denominators. A conversion is entry-scoped (of the people who
 * ARRIVED here, how many converted) and is defined by a mapping only the owner
 * made, so the sentence has to say both. A contact click is per page view and
 * is emphatically not a sale, so the sentence has to say that instead. Holding
 * the two apart in one table is what stops a template describing the signal it
 * did not fire on.
 */
/** The two wordings, in the site's own result words (resultsOf). */
const wordsOf = (R: ResultWords) => ({
  conversion: {
    metricName: R.headline,
    one: R.one,
    many: R.many,
    /** Reads as "11 of the 66 sessions that started on /x converted". */
    of: (n: number, base: number, path: string) =>
      `${full(n)} of the ${full(base)} visits that started on ${path} ${R.did}`,
    per: 'per 100 arrivals',
    pageNoun: 'landing pages',
    caveat:
      // No pointer to a screen: no dashboard page shows or edits event
      // mappings (the same phantom install.conversion-mapping named).
      `A ${R.one} here is what this site is set to count as one, and these are the visits that LANDED on this page — someone who arrived elsewhere and passed through it is in neither number.`,
    signalKey: 'page.conversion',
    floorNote: (base: number) =>
      `${full(base)} arrivals is not enough to separate this from chance, so treat it as a place to look and not a result.`,
    compare:
      'whether the page delivers what the ad or the search result promised, where the next step sits, and how far down the page it is',
    copy: 'what it promises, where the next step sits, and what the first paragraph says',
    unit: 'Visits that started here',
    pageWord: 'landing page',
    /** Where a rate to compare against is shown: Paths → "Landing pages" has
     *  a Conversion column for sessions that started on each page. */
    where: ` (see "Landing pages" on the ${ROOMS.paths.menu} page)`,
    lowest: `the landing page with the lowest rate (see "Landing pages" on the ${ROOMS.paths.menu} page)`,
  },
  contact: {
    metricName: 'Contact clicks',
    one: 'tap to get in touch',
    many: 'taps to get in touch',
    of: (n: number, base: number, path: string) =>
      `${full(n)} of ${full(base)} page views on ${path} tapped to get in touch`,
    per: 'per 100 page views',
    pageNoun: 'pages',
    caveat:
      'These count taps on a phone number, WhatsApp or email, not sales.',
    signalKey: 'contact.click',
    floorNote: (base: number) =>
      `${full(base)} page views is not enough to separate this from chance, so treat it as a place to look and not a result.`,
    compare:
      'where the contact button sits, how far down the page it is, and whether the page answers the question the person arrived with',
    copy: 'the offer, where the contact button sits, and what the first paragraph says',
    unit: 'Page views in range',
    pageWord: 'page',
    /** No screen lists contact clicks per 100 page views by page (Analytics'
     *  Event explorer shows counts only), so there is nowhere to point. */
    where: '',
    lowest: 'one of those weaker pages',
  },
}) as const;

/**
 * A page whose outcome rate sits below the site's own — playbook §4E.
 *
 * THE THREE NUMBERS AND WHERE EACH COMES FROM.
 *
 * The GATE is the site's own rate cut by `leakRatio`. 0.8 is not a new
 * constant: `packages/db/src/digest.ts` already fixed 0.2 as the relative
 * distance from a baseline that makes a conversion transition worth a sentence
 * (`CONVERSION_RELATIVE_THRESHOLD`), and a rate 20% under the site's is the
 * same statement about a page. The SAMPLE FLOOR is the other number from that
 * file: `CONVERSION_MIN_ENTERING_SESSIONS = 50` is what a conversion rate needs
 * before it may be judged at all, and it is applied to arrivals in conversion
 * mode. Contact mode keeps the 20-page-view floor `exitShares()` already uses,
 * because a page view is a cheaper observation than an arrival.
 *
 * The IMPACT is arithmetic on two measured numbers and nothing else: the site's
 * own rate applied to this page's own denominator, minus what the page
 * produced. It is a count, never money — no workspace has supplied a value per
 * conversion, so a currency figure here would be invented.
 *
 * The CONFIDENCE backs the sentence that is actually written. The claim is
 * "most of the people who reached this page did not go on", so the number under
 * it is the Wilson lower bound on the share that did not — not the Wilson bound
 * on the outcome rate itself, which is small precisely because the finding is
 * that it is small, and which the 0.12 floor would then silence.
 *
 * `belowFloor` carries the honest half. At 66 arrivals the Wilson interval on a
 * 16.7% page still covers a 23.8% site rate, so the two are not separated and
 * the finding is a place to look rather than a verdict. It stays in the list —
 * dropping it would hide a real observation — and `score()` keeps it from
 * outranking anything the sample does carry.
 */
const pageLeak: Rule = {
  id: 'cro.page-leak',
  surface: 'paths',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard:
    'never compare either rate against an industry average, never turn the gap into money, and never let the contact-click fallback be worded as a rate of sales or enquiries — a contact click is not a sale',
  claimType: 'level',
  effort: 'medium',
  defaults: {
    minViews: 20,
    minEntries: CONVERSION_MIN_ENTERING_SESSIONS,
    leakRatio: 1 - CONVERSION_RELATIVE_THRESHOLD,
  },
  fire(set, thr) {
    const base = outcomeBaseline(set);
    if (!base || base.rate <= 0) return [];
    const R = resultsOf(set);
    const w = wordsOf(R)[base.kind];
    const floor = base.kind === 'conversion' ? thr('minEntries') : thr('minViews');
    const out: Candidate[] = [];
    for (const [path, row] of base.byPath) {
      if (row.base < floor) continue;
      const rate = row.outcomes / row.base;
      if (rate > base.rate * thr('leakRatio')) continue;
      // Wilson is symmetric under the complement, so the upper bound on this
      // page's rate is 1 minus the lower bound on the share that did nothing.
      // No second statistical method enters the codebase for this.
      const missed = row.base - row.outcomes;
      const belowFloor = 1 - wilsonLower(missed, row.base) >= base.rate;
      // CERTAINTY IS NOT `1 - THE RATE`. This field used to be
      // `wilsonLower(missed, row.base)`, which is a Wilson bound on the share
      // that did NOT act — so at the same sample size the page that produced
      // LEAST scored HIGHEST, and every leak on a site came back within a
      // rounding error of every other. It measured a different claim than the
      // sentence makes, and it could not rank.
      //
      // The sentence's claim has three parts and each is carried by the field
      // that can actually hold it: HOW BIG the gap is lives in
      // `impactSessions` over `denominator`, which is what `score()` reads as
      // reach; WHETHER the two rates are genuinely separated lives in
      // `belowFloor`, computed above from the real Wilson interval; and
      // `confidence` is left to say the only thing it honestly can — how many
      // times we looked at this page. Same helper `heatmaps.no-contact` uses,
      // for the same reason.
      const confidence = countConfidence(row.base, 100);
      const shortfall = Math.max(0, Math.round(row.base * base.rate) - row.outcomes);
      out.push(
        candidate(
          {
            ruleId: 'cro.page-leak',
            stableKey: `cro:page-leak:${path}`,
            subjectKind: 'page',
            subject: path,
            surface: 'paths',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title:
              base.kind === 'conversion'
                ? `Fewer visits that start on ${path} end in ${aOrAn(R.one)} than on your other pages`
                : `Fewer people contact you from ${path} than from your other pages`,
            body:
              `${w.of(row.outcomes, row.base, path)} — ${per100(rate)} ${w.per}, against ${per100(base.rate)} ${w.per} across the ${full(base.pages)} ${w.pageNoun} we can measure. ` +
              `At that rate this page would have had ${full(shortfall)} more ${shortfall === 1 ? w.one : w.many}. ` +
              w.caveat +
              (belowFloor ? ` ${w.floorNote(row.base)}` : ''),
            fix:
              `Open ${path} next to a ${w.pageWord} with a higher rate${w.where} and compare three things: ${w.compare}. ` +
              `Change one of them, not all three, so next week shows which one made the difference.`,
            metricName: w.metricName,
            metricValue: row.outcomes,
            denominator: row.base,
            rate,
            confidence,
            impactSessions: shortfall,
            // CVL-846 S20: the stake is results short of the site's rate, said with its word first (as cro.page-win).
            impactNote: `${w.many} short of what the site's own rate would give this page`,
            stakeUnit: w.many,
            belowFloor,
            unit: base.kind === 'conversion' ? 'arrivals' : 'page views',
            test: { claim: 'level', successes: row.outcomes, trials: row.base, baseline: base.rate, side: 'below', k: base.pages },
            evidence: [
              { name: 'Page', value: path },
              { name: w.metricName, value: row.outcomes },
              { name: w.unit, value: row.base },
              { name: 'This page', value: `${per100(rate)} ${w.per}` },
              { name: `The ${base.pages} ${w.pageNoun} we can measure`, value: `${per100(base.rate)} ${w.per}` },
            ],
            prediction: { metric: `${w.signalKey}:${path}`, direction: 'up', deltaPct: 20, afterDays: 21 },
          },
        ),
      );
    }
    return out;
  },
};

/**
 * The page worth copying — the green half of §4E.
 *
 * One-sided on purpose: the page only counts as a win when the LOW end of what
 * its own sample supports is still ahead of the site's rate. Three outcomes out
 * of four is a 75% rate and the old engine ranked findings like it; here the
 * sample floor refuses the page and the Wilson bound would refuse the rate even
 * if it did not.
 *
 * No prediction. The action this rule prescribes changes a DIFFERENT page from
 * the one it is about, and a prediction names one metric on one subject — so
 * this rule would have to predict a move it cannot address to the right page.
 * A finding with no prediction teaches the engine nothing, which is the correct
 * price for not inventing a falsifiable claim we cannot check.
 */
const pageWin: Rule = {
  id: 'cro.page-win',
  surface: 'paths',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard:
    'one good page is not proof of what caused it — never say this page wins because of any one thing we did not test, and never word the contact-click fallback as a rate of sales or enquiries',
  claimType: 'level',
  effort: 'medium',
  defaults: { minViews: 20, minEntries: CONVERSION_MIN_ENTERING_SESSIONS },
  fire(set, thr) {
    const base = outcomeBaseline(set);
    if (!base || base.rate <= 0) return [];
    const R = resultsOf(set);
    const w = wordsOf(R)[base.kind];
    const floor = base.kind === 'conversion' ? thr('minEntries') : thr('minViews');
    const out: Candidate[] = [];
    for (const [path, row] of base.byPath) {
      if (row.base < floor) continue;
      const lower = wilsonLower(row.outcomes, row.base);
      if (lower <= base.rate) continue;
      const rate = row.outcomes / row.base;
      const excess = Math.max(0, row.outcomes - Math.round(row.base * base.rate));
      out.push(
        candidate(
          {
            ruleId: 'cro.page-win',
            stableKey: `cro:page-win:${path}`,
            subjectKind: 'page',
            subject: path,
            surface: 'paths',
            severity: 'win',
            effort: 'medium',
          },
          {
            title:
              base.kind === 'conversion'
                ? `More visits that start on ${path} end in ${aOrAn(R.one)} than on your other pages`
                : `More people contact you from ${path} than from your other pages`,
            body:
              `${w.of(row.outcomes, row.base, path)} — ${per100(rate)} ${w.per}, against ${per100(base.rate)} ${w.per} across the ${full(base.pages)} ${w.pageNoun} we can measure. ` +
              `Even counting cautiously this page is ahead: ${full(excess)} more than your site's rate would give it. ` +
              w.caveat +
              ' This says the page is ahead — not why it is.',
            fix:
              `Read ${path} and write down the three things it does that your weaker ${w.pageNoun} do not: ${w.copy}. ` +
              `Put one of them on ${w.lowest} and leave the rest alone, so next week shows whether it helped there too.`,
            metricName: w.metricName,
            metricValue: row.outcomes,
            denominator: row.base,
            rate,
            confidence: lower,
            impactSessions: excess,
            impactNote: `${w.many} above what the site's own rate would give this page`,
            stakeUnit: w.many, // CVL-846 S20: the stake is results above the site's rate, not arrivals
            unit: base.kind === 'conversion' ? 'arrivals' : 'page views',
            test: { claim: 'level', successes: row.outcomes, trials: row.base, baseline: base.rate, side: 'above', k: base.pages },
            evidence: [
              { name: 'Page', value: path },
              { name: w.metricName, value: row.outcomes },
              { name: w.unit, value: row.base },
              { name: 'This page', value: `${per100(rate)} ${w.per}` },
              { name: 'Worst case this sample supports', value: `${per100(lower)} ${w.per}` },
              { name: `The ${base.pages} ${w.pageNoun} we can measure`, value: `${per100(base.rate)} ${w.per}` },
            ],
          },
        ),
      );
    }
    return out;
  },
};

export const PATH_RULES: Rule[] = [exitSpike, pageLeak, pageWin];
