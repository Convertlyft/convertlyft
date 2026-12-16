/**
 * The Heatmaps surface — what the page did with the attention it got.
 *
 * The owner's words about this page: "what am i to get inishgts and information
 * here? The data is being shwocased? But they're are no key inishgts?" It had
 * one rule, and that rule fired only on an exact zero. `InsightsCard` is
 * mounted on every surface, so a rule declaring `surface: 'heatmaps'` appears
 * here with no UI work — the whole job is having something true to say.
 *
 * WHAT THE SUBSTRATE IS, AND THE FOUR WAYS A SENTENCE COULD LIE ABOUT IT.
 * `HEATMAP_SIGNAL_SQL` gives one bounded aggregate per page per device.
 *
 *  1. The points are POINTERMOVE SAMPLES, every 200ms, capped at 2,000 per
 *     session. Not clicks. Not intent. And because of that cap one visitor can
 *     dominate a page's total, which is why no rule here counts people with
 *     them — the exposed population is the page's own view count.
 *  2. `element_text` exists now because the owner approved capturing on-page
 *     text, and it is what lets a finding say "the Add to cart button" instead
 *     of `button.btn-primary`. The boundary travels with it: never an input,
 *     textarea or select, never inside a form control, never a
 *     `data-cvl-no-capture` subtree, and a typed value is length-only
 *     everywhere. No sentence here may imply we can see what anyone typed.
 *  3. `fixedShare` exists because sticky chrome used to smear down the page.
 *     Fixed points are now excluded from the map and from both halves of the
 *     depth figure. A high share is a fact about the page's FURNITURE.
 *  4. Depth mixes three provenance tiers — measured, rescaled and legacy — and
 *     the query returns no per-page split, by design: there was no backfill
 *     because the transform would bake in the drift the new column exists to
 *     avoid. So a depth claim from this payload is inference wearing
 *     measurement, and NO RULE IN THIS FILE MAKES ONE. When the tier counts
 *     arrive, that is the only thing that has to change.
 */

import type { Candidate, Rule } from './types';
import { signal, signalsOf } from './signals';
import { countConfidence, pct, wilsonLower } from './math';
import { candidate, contactBaseline, full, per100, resultsOf } from './rules-shared';

const scrollDepth: Rule = {
  id: 'behavior.scroll-bottom',
  // ON THE HEATMAPS PAGE, not Analytics. This finding's only useful next step
  // is "look at where the colour stops", and the scroll map that draws that is
  // on the Heatmaps page. It rendered on Analytics, where there is nothing to
  // check it against, while the Heatmaps page carried one rule and the owner
  // asked "what am i to get insights and information here?". Analytics keeps
  // its own rules, so COVERED_SURFACES does not lose a page over this.
  surface: 'heatmaps',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'above the fold is not a law; scroll behaviour varies by intent and device',
  claimType: 'level',
  effort: 'medium',
  defaults: { maxShare: 0.25, minViews: 50 },
  fire(set, thr) {
    const s = signal(set, 'behavior.scroll_bottom');
    const R = resultsOf(set);
    if (!s || (s.denominator ?? 0) < thr('minViews') || (s.rate ?? 1) > thr('maxShare')) return [];
    return [
      candidate(
        {
          ruleId: 'behavior.scroll-bottom',
          stableKey: 'behavior:scroll-depth',
          subjectKind: 'site',
          subject: '',
          surface: 'heatmaps',
          severity: 'info',
          effort: 'medium',
        },
        {
          title: 'Most people never reach the bottom of a page',
          body: `${pct(s.n, s.denominator)}% of ${full(s.denominator)} scrolled page views reached the bottom. Anything below the halfway mark is seen by a minority.`,
          // THE POINTER TRAILS ARE NOT CLICKS. `packages/tracker/src/heatmap.ts`
          // samples `pointermove`; the grid on this page is where the mouse
          // travelled, and reading it as intent is the single easiest way to
          // misread the whole screen. The fix says so where the owner is
          // standing, because that is the only place it matters.
          // NO SCROLL VIEW EXISTS. The Heatmaps page draws pointer samples over
          // a screenshot and lists the most active elements; it has no
          // per-page scroll depth, and the finding is read on What to do, where
          // there is no page list "above" either. Say the limit instead.
          fix: `Keep the price and your ${R.cta} in the top half of your busiest pages, where most people still are. The dashboard cannot show yet how far people scroll on one particular page, and the heatmap shows where the mouse moved, not clicks.`,
          metricName: 'Share reaching the bottom',
          metricValue: s.n,
          denominator: s.denominator,
          rate: s.rate,
          confidence: wilsonLower(s.n, s.denominator ?? 1) > 0 ? 0.9 : 0.7,
          // IMPACT IS ZERO ON PURPOSE. Counting everyone who did not reach the
          // bottom as "at risk" made scroll depth the highest-reach finding on
          // [removed when published: a note that named a real site or a private business detail]
          // outranked a broken condition affecting one session in eight. Most
          // people not reaching the bottom of most pages is how the web works,
          // not a leak, and we cannot say who missed something without a
          // per-CTA denominator. That denominator is what the `scroll_cta`
          // lane reader produces, and only where the owner has pasted
          // `data-cvl-track`. Until then this is an observation with its reach
          // in the sentence, not a quantity of harm.
          impactSessions: 0,
          impactNote: 'context for where to put the things people must see',
          unit: 'page views',
          // The claim is "most people": under half reach the bottom.
          test: { claim: 'level', successes: s.n, trials: s.denominator ?? 0, baseline: 0.5, side: 'below' },
          evidence: [
            { name: 'Scrolling page views', value: Number(s.denominator ?? 0) },
            { name: 'Reached the bottom', value: s.n },
          ],
        },
      ),
    ];
  },
};

const coldPage: Rule = {
  id: 'heatmaps.no-contact',
  surface: 'heatmaps',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a cold page is not proof the CTA is wrong; it is a reason to look',
  claimType: 'level',
  effort: 'medium',
  defaults: { minViews: 40 },
  fire(set, thr) {
    // CVL-388 What to do rework (owner 2026-10-19): on a shop a contact tap is not the result, so no contact-tap to-do.
    if (set.siteType === 'shop') return [];
    // THE UNITS LAW. The live sentence divided the site's contact clicks by
    // SESSIONS and printed that beside a per-PAGE-VIEW count for the page —
    // two denominators in one comparison, and an owner who checks finds the
    // second number does not mean what it says. `contactBaseline` builds both
    // halves over the same page set, in page views, once.
    //
    // CONTACT, NOT THE MAPPED CONVERSION, and deliberately so: this rule's
    // whole sentence is "nobody tried to reach you from this page", and the
    // heatmap is where you go to see why. `cro.page-leak` is the rule that
    // switches to conversions where a workspace has them.
    const base = contactBaseline(set);
    if (!base || base.rate <= 0) return [];
    return [...base.byPath]
      .filter(([, row]) => row.base >= thr('minViews') && row.outcomes === 0)
      .map(([path, { base: views }]) =>
        candidate(
          {
            ruleId: 'heatmaps.no-contact',
            stableKey: `heatmaps:no-contact:${path}`,
            subjectKind: 'page',
            subject: path,
            surface: 'heatmaps',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `Nobody on ${path} taps to contact you`,
            body: `0 of ${full(views)} page views on ${path} tapped a phone number, WhatsApp or email. Across the ${full(base.pages)} pages we can measure, it is ${per100(base.rate)} taps per 100 page views. This counts taps to get in touch, not sales.`,
            // No scroll view and no heatmap "above": see behavior.scroll-bottom.
            fix: `Find your contact button on the heatmap of ${path}. If it sits far down the page, move it up; if it is near the top and still gets nothing, make the page say plainly what to do next.`,
            metricName: 'Contact clicks',
            metricValue: 0,
            denominator: views,
            rate: 0,
            // Certainty here is not the rate — the rate is zero, which is the
            // finding. It is how many times we looked at this page.
            confidence: countConfidence(views, 100),
            impactSessions: views,
            impactNote: 'page views with no contact attempt',
            unit: 'page views',
            test: { claim: 'level', successes: 0, trials: views, baseline: base.rate, basis: 'site', baseN: base.base, result: 'contact clicks', side: 'below', k: base.pages },
            evidence: [
              { name: 'Page', value: path },
              { name: 'Page views in range', value: views },
              { name: 'Contact clicks', value: 0 },
              { name: 'Pages we can measure', value: `${per100(base.rate)} per 100 page views, over ${base.pages} pages` },
            ],
            prediction: { metric: `contact.click:${path}`, direction: 'up', deltaPct: 0, afterDays: 21 },
          },
        ),
      );
  },
};

export const HEATMAP_RULES: Rule[] = [scrollDepth, coldPage];
