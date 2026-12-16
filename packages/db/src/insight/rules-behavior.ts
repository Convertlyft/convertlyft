/**
 * What people did once the page was in front of them — the Friction, Heatmaps,
 * Sessions and Replays surfaces.
 *
 * These four pages are one subject seen four ways: a click that did nothing, a
 * page nobody acted on, a session that died, and the recording that shows it.
 * Grouping them here is what lets the same measurement be worded for the page
 * the owner is standing on without the wording drifting apart.
 */

import type { Rule, Signal } from './types';
import { signal, signalsOf } from './signals';
import { countConfidence, pct, wilsonLower } from './math';
import { sessionsOf, topDevice, trunc, candidate, full, pageViewRate } from './rules-shared';
import { ROOMS } from '../owner-words';

/** R-S11-02: a friction row's rate is per page view, so its unit, stake and comparison are too, when views are known. */
const perPageView = (s: Signal, site: { value: number; n: number } | null, unknownViews: { stakeUnit?: string } = {}) =>
  s.denominator != null && s.denominator > 0
    ? { unit: 'page views', stakeCount: s.denominator, ...(site ? { siteRate: site } : {}) }
    // CVL-846 S20: with no page views to count, the stake is the rule's own count (taps, clicks), said in its words.
    : unknownViews;

const deadCta: Rule = {
  id: 'friction.dead-cta',
  surface: 'friction',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a dead click can be a tap that opened another app, such as WhatsApp or a call; never call the control broken from the count alone',
  claimType: 'presence',
  effort: 'small',
  defaults: { minClicks: 2 },
  fire(set, thr) {
    const site = pageViewRate(set, ['friction.dead_cta', 'friction.dead_click']);
    return signalsOf(set, 'friction.dead_cta')
      .filter((s) => s.n >= thr('minClicks'))
      .map((s) => {
        const dev = topDevice(s.meta?.devices);
        const only = dev && dev.share >= 0.8 ? ` Every one of them was on ${dev.device}.` : '';
        return candidate(
          {
            ruleId: 'friction.dead-cta',
            stableKey: `friction:dead:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'friction',
            severity: 'broken',
            effort: 'small',
          },
          {
            title: `A contact button or link on ${s.subject} does nothing`, // S11 plain title
            body: `"${trunc(String(s.meta?.sampleText ?? 'a contact button'))}" on ${s.subject} was clicked ${full(s.n)} time${s.n > 1 ? 's' : ''} and the page did not respond.${only} These are people who tried to reach you and could not.`,
            // The device is in the evidence, which sits BELOW the fix; with no
            // device recorded there is nothing to point at.
            fix: `Open ${s.subject}${dev ? ` on ${dev.device}` : ''} and tap it yourself. If it is a phone or WhatsApp link, check the number in it; if it only looks like a button, make it a real link.`,
            metricName: 'Taps on a contact button that did nothing',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            // R-S11-02: counted per page view, beside the whole site's rate of the same thing.
            ...perPageView(s, site, { stakeUnit: 'attempts to contact you' }),
            confidence: countConfidence(s.n, 10),
            impactSessions: s.n,
            impactNote: 'attempts to contact you that failed',
            test: { claim: 'presence', sessions: sessionsOf(s) },
            evidence: [
              { name: 'Page', value: s.subject },
              { name: 'What was clicked', value: String(s.meta?.sampleText ?? '—') },
              { name: 'Clicks that did nothing', value: s.n },
              ...(s.denominator ? [{ name: 'Page views in range', value: s.denominator }] : []),
              ...(dev ? [{ name: 'Device', value: `${dev.device} ${Math.round(dev.share * 100)}%` }] : []),
            ],
            prediction: { metric: `friction.dead_cta:${s.subject}`, direction: 'down', deltaPct: -90, afterDays: 7 },
          },
        );
      });
  },
};

/**
 * CVL-399 #9: plain heading or paragraph text the tracker did not stamp interactive (no link, button, role, onclick
 * or tabindex on it or its parents). A click on it that does nothing is most often someone selecting or copying the
 * text, so the finding may not call it a control. A div or an unknown element keeps the control wording.
 */
const TEXT_TAGS: Record<string, string> = {
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  p: 'paragraph', span: 'text', strong: 'text', em: 'text', b: 'text', i: 'text', small: 'text', li: 'list', blockquote: 'quote', figcaption: 'caption',
};
const plainText = (s: Signal): string | null => {
  // CVL-562 part 2 (review of #1851): a named row (sampleQuote false) had no text at all, so it cannot be "plain text"
  // someone was selecting: its tag and stamp are a text-less click's.
  if (s.meta?.sampleQuote === false) return null;
  const tag = typeof s.meta?.sampleTag === 'string' ? s.meta.sampleTag : null;
  return tag && Object.hasOwn(TEXT_TAGS, tag) && s.meta?.sampleInteractive !== true ? `${tag} (${TEXT_TAGS[tag]} text)` : null;
};
/**
 * CVL-469 A3: a sectioning element (a page area, not a control) the tracker did not stamp interactive. The click landed
 * on the area itself, so the finding names the area, never quotes its text (the first 90 characters of the whole
 * section), and makes no claim that it looks clickable. A div keeps the control wording: fake buttons are built from
 * divs (div.card), not from sections.
 */
const AREA_TAGS: Record<string, string> = {
  section: 'a section', article: 'the article', aside: 'a side panel', main: 'the main area', header: 'the header', footer: 'the footer', nav: 'a menu',
};
const pageArea = (s: Signal): string | null => {
  const tag = typeof s.meta?.sampleTag === 'string' ? s.meta.sampleTag : null;
  return tag && Object.hasOwn(AREA_TAGS, tag) && s.meta?.sampleInteractive !== true ? tag : null;
};

const deadBlock: Rule = {
  id: 'friction.dead-block',
  surface: 'friction',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a dead click can be a tap that opened another app, such as WhatsApp or a call; never call the control broken from the count alone',
  claimType: 'presence',
  effort: 'small',
  // A rate, not a count: 38 dead clicks on 251 views and 40 on 5,000 are not
  // the same finding, and the old absolute threshold ranked the second higher.
  defaults: { minClicks: 5, minRate: 0.02 },
  fire(set, thr) {
    const site = pageViewRate(set, ['friction.dead_cta', 'friction.dead_click']);
    return signalsOf(set, 'friction.dead_click')
      .filter((s) => s.n >= thr('minClicks') && (s.rate == null || s.rate >= thr('minRate')))
      .map((s) => {
        const text = plainText(s);
        const area = pageArea(s);
        return candidate(
          {
            ruleId: 'friction.dead-block',
            stableKey: `friction:dead:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'friction',
            severity: text || area ? 'info' : 'warn',
            effort: 'small',
          },
          {
            title: `People click or swipe something on ${s.subject} and nothing happens`,
            // CVL-487: s.n counts the whole page; sampleText is its newest sample with text only, so the body says which is which.
            // CVL-562 part 2: sampleQuote false is the element's name ("the url box"), said as itself, not quoted.
            body: `${full(s.n)} clicks or swipes on ${s.subject} did nothing${s.rate != null ? " — " + pct(s.n, s.denominator) + "% of that page's views" : ''}. ${area ? `The most recent one was on ${AREA_TAGS[area]} of the page itself, not on a link or button in it, so the count alone does not show a broken control.` : `${s.meta?.sampleQuote === false && s.meta?.sampleText ? `The most recent one was on ${trunc(String(s.meta.sampleText))}.` : `The most recent one with text was on "${trunc(String(s.meta?.sampleText ?? 'a block'))}".`}${text ? ` That is plain ${TEXT_TAGS[String(s.meta?.sampleTag)]} text with no link or button on it, so it was most likely someone selecting or copying the text, not a broken control.` : ' It reads as interactive and is not.'}`}`,
            fix: text
              ? 'No change is needed if people are selecting the text. If they expect it to lead somewhere, make it a link to that page.'
              : area
                ? 'Watch a recording of one of these visits before changing anything. If people were reaching for something in that part of the page, make that thing a link or button; if not, no change is needed.'
                : 'Either make it do what people expect when they click or swipe it, or remove the styling that makes it look clickable or swipeable.',
            metricName: 'Clicks that did nothing',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            // R-S11-02: counted per page view, beside the whole site's rate of the same thing.
            ...perPageView(s, site, { stakeUnit: 'clicks' }),
            confidence: (s.denominator ? wilsonLower(s.n, s.denominator) * 4 : countConfidence(s.n)) * (text || area ? 0.5 : 1),
            impactSessions: s.n,
            impactNote: 'clicks that produced nothing',
            test: { claim: 'presence', sessions: sessionsOf(s) },
            evidence: [
              { name: 'Page', value: s.subject },
              // Review of #1956: an area's "What was clicked" is none ('—'), never a phrase: titles.ts quotes any value of
              // 40 characters or fewer as the words clicked ("a menu of the page …" did). The area is named in Element.
              { name: 'What was clicked', value: area ? '—' : String(s.meta?.sampleText ?? '—') },
              ...(text ? [{ name: 'Element', value: text }] : area ? [{ name: 'Element', value: `${area} (page area)` }] : []),
              { name: 'Clicks that did nothing', value: s.n },
              ...(s.denominator ? [{ name: 'Page views in range', value: s.denominator }] : []),
            ],
            prediction: { metric: `friction.dead_click:${s.subject}`, direction: 'down', deltaPct: -70, afterDays: 14 },
          },
        );
      });
  },
};

const rage: Rule = {
  id: 'friction.rage',
  surface: 'friction',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a rage click means a control did not respond; never answer it with copy',
  claimType: 'presence',
  effort: 'medium',
  defaults: { minClicks: 3 },
  fire(set, thr) {
    const site = pageViewRate(set, ['friction.rageclick']);
    return signalsOf(set, 'friction.rageclick')
      .filter((s) => s.n >= thr('minClicks'))
      .map((s) =>
        candidate(
          {
            ruleId: 'friction.rage',
            stableKey: `friction:rage:${s.subject}`,
            subjectKind: 'page',
            subject: s.subject,
            surface: 'friction',
            severity: 'warn',
            effort: 'medium',
          },
          {
            title: `People clicked the same spot again and again on ${s.subject}`,
            body: `${full(s.n)} bursts of fast repeated clicks on ${s.subject}: what people do when something does not respond.`,
            fix: `Watch a recording of one of these visits before changing anything; it shows what they kept clicking.`,
            metricName: 'Repeated clicks',
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            // R-S11-02: counted per page view, beside the whole site's rate of the same thing.
            ...perPageView(s, site),
            confidence: countConfidence(s.n, 15),
            impactSessions: s.n,
            impactNote: 'visits that hit an unresponsive control',
            test: { claim: 'presence', sessions: sessionsOf(s) },
            evidence: [
              { name: 'Page', value: s.subject },
              ...(s.meta?.sampleText ? [{ name: 'What was clicked', value: String(s.meta.sampleText) }] : []),
              { name: 'Repeated clicks', value: s.n },
            ],
            prediction: { metric: `friction.rageclick:${s.subject}`, direction: 'down', deltaPct: -70, afterDays: 14 },
          },
        ),
      );
  },
};

const crashed: Rule = {
  id: 'sessions.crashed',
  surface: 'sessions',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard:
    'never estimate the visits a crash lost, and never read the count as a count of faults — the flag is latched per visit',
  claimType: 'presence',
  effort: 'medium',
  defaults: { minShare: 0.02, minCount: 3 },
  fire(set, thr) {
    const s = signal(set, 'session.crashed');
    if (!s || s.n < thr('minCount') || (s.rate ?? 0) < thr('minShare')) return [];
    return [
      candidate(
        {
          ruleId: 'sessions.crashed',
          stableKey: 'sessions:crashed',
          subjectKind: 'site',
          subject: '',
          surface: 'sessions',
          severity: 'broken',
          effort: 'medium',
        },
        {
          // THE NUMBER GOES IN THE TITLE. "Some sessions end in a crash" was
          // the live headline over a row that already held the count. Refusing
          // to state a number we have is the same failure as inventing one:
          // the owner has to open the card to learn whether "some" is three or
          // a hundred and twenty.
          title: `Something broke during ${full(s.n)} visits`,
          // AND IT IS NOT A COUNT OF FAULTS. `sessions-issues.ts:90` latches
          // the flag on the FIRST unhandled error in a session and never
          // clears it, so this counts affected sessions and several of them
          // are usually the same bug seen again.
          body: `${full(s.n)} of ${full(s.denominator)} visits (${pct(s.n, s.denominator)}%) hit an error your page did not catch. A visit counts once however many errors it hit, so this is ${full(s.n)} visits, not ${full(s.n)} separate problems — most are usually one bug.`,
          fix: `Start with the top message on the Errors page: one bug usually explains most of these. Then show only "crashed" visits on the ${ROOMS.sessions.menu} page and watch the newest one.`,
          metricName: 'Visits that hit an error',
          metricValue: s.n,
          denominator: s.denominator,
          rate: s.rate,
          confidence: wilsonLower(s.n, s.denominator ?? 1),
          impactSessions: s.n,
          impactNote: 'visits that hit an unhandled error',
          // Already distinct sessions: the flag is latched once per session.
          test: { claim: 'presence', sessions: s.n },
          evidence: [
            { name: 'Visits that hit an error', value: s.n },
            { name: 'Visits in range', value: Number(s.denominator ?? 0) },
          ],
          prediction: { metric: 'session.crashed', direction: 'down', deltaPct: -80, afterDays: 14 },
        },
      ),
    ];
  },
};

const replayEvidence: Rule = {
  id: 'replays.friction-evidence',
  surface: 'replays',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'a recording is evidence, never impact',
  claimType: 'fact',
  effort: 'small',
  // Mirrors the friction rules' own floors on purpose: pointing at a recording
  // of a problem the owner was never told about reads as a non-sequitur.
  defaults: { minSamples: 1, minCta: 2, minDead: 5 },
  fire(set, thr) {
    // The store has held 888 replays and no finding has ever pointed at one.
    // The friction payload already carries session ids per row; this rule does
    // nothing but say so, on the page where they can be watched.
    const worst = [...signalsOf(set, 'friction.dead_cta'), ...signalsOf(set, 'friction.dead_click')]
      .filter((s) => s.n >= thr(s.key === 'friction.dead_cta' ? 'minCta' : 'minDead'))
      .filter((s) => ((s.meta?.samples ?? []) as unknown[]).length >= thr('minSamples'))
      .sort((a, b) => b.n - a.n)[0];
    if (!worst) return [];
    // IR-4: one recording once (a visit with two stuck clicks is two samples of the same session).
    const samples = [...new Map(((worst.meta?.samples ?? []) as Array<{ sessionId?: string }>)
      .filter((s) => s.sessionId).map((s) => [s.sessionId, s])).values()];
    if (samples.length === 0) return [];
    return [
      candidate(
        {
          ruleId: 'replays.friction-evidence',
          stableKey: `replays:evidence:${worst.subject}`,
          subjectKind: 'page',
          subject: worst.subject,
          surface: 'replays',
          severity: 'info',
          effort: 'small',
        },
        {
          title: `${samples.length} recordings show the problem on ${worst.subject}`,
          body: `We recorded visits with the ${full(worst.n)} clicks that did nothing on ${worst.subject}. Watching one is quicker than guessing.`,
          fix: `Open the first recording below and jump to the first stuck-spot mark on its timeline.`,
          metricName: 'Recorded visits with this problem',
          metricValue: samples.length,
          denominator: null,
          rate: null,
          confidence: 1,
          impactSessions: 0,
          impactNote: 'evidence, not impact',
          unit: 'recordings',
          stakeCount: samples.length, // IR-3
          evidence: samples.slice(0, 5).map((s, i) => ({ name: `Session ${i + 1}`, value: String(s.sessionId ?? '—') })),
        },
      ),
    ];
  },
};

export const BEHAVIOR_RULES: Rule[] = [deadCta, deadBlock, rage, crashed, replayEvidence];
