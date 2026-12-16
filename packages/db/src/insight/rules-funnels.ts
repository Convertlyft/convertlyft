/**
 * The ladders — the Funnels surface.
 *
 * A funnel rule may only ever compare a rung with the rung ABOVE it or with
 * the same rung in an earlier window. Comparing one site's funnel to another's,
 * or to an industry figure, is refused outright: `facts-conversion.md` records
 * that "industry average conversion is 2-3%" is not a comparison we make.
 */

import type { Candidate, Rule, Signal } from './types';
import { signal, signalsOf } from './signals';
import { countConfidence, pct, wilsonLower } from './math';
// Structural provenance — see the note in rules-paths.ts.
import { CONVERSION_MIN_ENTERING_SESSIONS, CONVERSION_RELATIVE_THRESHOLD } from '../digest';
import { candidate, full } from './rules-shared';
import { ACTIONS, ROOMS } from '../owner-words';

/** A funnel step's event key in the owner's words (owner-words ACTIONS): add_to_cart → “Added to cart”. */
const stepWord = (key: string): string => `“${(ACTIONS as Record<string, string>)[key] ?? key.replace(/_/g, ' ')}”`;

const formAbandon: Rule = {
  id: 'form.abandon',
  surface: 'funnels',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'form counts are visits and are narrated as visits, never people',
  claimType: 'level',
  effort: 'medium',
  defaults: { minStarts: 10, maxCompletion: 0.6 },
  fire(set, thr) {
    const completion = signal(set, 'form.completion');
    if (!completion || (completion.denominator ?? 0) < thr('minStarts')) return [];
    if ((completion.rate ?? 1) >= thr('maxCompletion')) return [];
    const starts = completion.denominator ?? 0;
    const lost = starts - completion.n;
    return [
      candidate(
        {
          ruleId: 'form.abandon',
          stableKey: 'form:abandon',
          subjectKind: 'form',
          subject: '',
          surface: 'funnels',
          severity: 'warn',
          effort: 'medium',
        },
        {
          title: 'People start your form and do not finish it',
          body: `${full(starts)} people started a form and ${full(completion.n)} sent it — ${full(lost)} typed something and left.`,
          fix: 'Cut the form to the fields you really need to reply. Every field you remove is one fewer place to stop.',
          metricName: 'Form completion rate',
          metricValue: completion.n,
          denominator: starts,
          rate: completion.rate,
          confidence: wilsonLower(lost, starts),
          impactSessions: lost,
          impactNote: 'people who began a form and abandoned it',
          unit: 'form starts',
          test: { claim: 'level', successes: completion.n, trials: starts, baseline: thr('maxCompletion'), side: 'below' },
          evidence: [
            { name: 'Form starts', value: starts },
            { name: 'Submits', value: completion.n },
            { name: 'Abandoned', value: lost },
            { name: 'Completion rate', value: `${pct(completion.n, starts)}%` },
          ],
          prediction: { metric: 'form.completion', direction: 'up', deltaPct: 20, afterDays: 21 },
        },
      ),
    ];
  },
};

const ecomStep: Rule = {
  id: 'ecom.step-drop',
  surface: 'funnels',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard: 'never estimate the revenue a step drop cost',
  claimType: 'level',
  effort: 'large',
  defaults: { minTop: 10, maxCarry: 0.5 },
  fire(set, thr) {
    const steps = signalsOf(set, 'ecom.step').filter((s) => (s.denominator ?? 0) >= thr('minTop'));
    return steps
      .filter((s) => (s.rate ?? 1) < thr('maxCarry'))
      .map((s) => {
        const from = String(s.meta?.from ?? '');
        const to = String(s.meta?.to ?? '');
        const lost = (s.denominator ?? 0) - s.n;
        return candidate(
          {
            ruleId: 'ecom.step-drop',
            stableKey: `ecom:step:${from}->${to}`,
            subjectKind: 'funnel',
            subject: s.subject,
            surface: 'funnels',
            severity: 'warn',
            effort: 'large',
          },
          {
            title: `Most people stop between ${stepWord(from)} and ${stepWord(to)}`,
            body: `${full(s.denominator)} got to ${stepWord(from)} and ${full(s.n)} went on to ${stepWord(to)} — ${full(lost)} stopped there.`,
            fix: `Go from ${stepWord(from)} to ${stepWord(to)} yourself on a phone. This is where you lose the most people.`,
            metricName: `${from} → ${to} carry-through`,
            metricValue: s.n,
            denominator: s.denominator,
            rate: s.rate,
            confidence: wilsonLower(lost, s.denominator ?? 1),
            impactSessions: lost,
            impactNote: 'people who stopped at this step',
            unit: 'events',
            test: {
              claim: 'level',
              successes: s.n,
              trials: s.denominator ?? 0,
              baseline: thr('maxCarry'),
              side: 'below',
              k: steps.length,
            },
            evidence: [
              { name: 'Reached ' + from, value: Number(s.denominator ?? 0) },
              { name: 'Reached ' + to, value: s.n },
              { name: 'Carry-through', value: `${pct(s.n, s.denominator)}%` },
            ],
            prediction: { metric: `ecom.step:${s.subject}`, direction: 'up', deltaPct: 25, afterDays: 21 },
          },
        );
      });
  },
};

/** One comparable rung, whatever produced it. The three sources — the built-in
 *  ecommerce ladder, the built-in form ladder, and the owner's own funnels —
 *  differ in exactly three ways, so those three are the fields: what identifies
 *  the rung, what unit it is counted in, and the sentence that says which
 *  funnel the owner is looking at. */
interface Rung {
  s: Signal;
  from: string;
  to: string;
  subject: string;
  stableKey: string;
  counted: 'visits' | 'events';
  which: string;
  /** Owner funnels only: when this rung's definition last changed. */
  editedAt?: string | null;
}

/**
 * A rung that moved against the window before it.
 *
 * DETECTION ONLY. The owner asked to "create 'alerts' that i am notified about
 * ... if they're are any anomolies on my funnels". This rule is the anomaly;
 * the notification and its channels are a separate concern and a separate
 * lane. What this owes that lane is a row it can act on without recomputing
 * anything, so the baseline travels with the finding: the rate it was judged
 * against, how long that baseline covers, and how many observations carried it.
 *
 * BUILT ON THE DETECTOR THAT ALREADY EXISTS, not a new one. `digest.ts` fixed
 * these two numbers for the daily briefing and they are reused here rather
 * than re-chosen: `CONVERSION_RELATIVE_THRESHOLD = 0.2` is the relative
 * distance from a baseline that makes a transition worth a sentence, and
 * `CONVERSION_MIN_ENTERING_SESSIONS = 50` is what the reported window has to
 * carry before the transition may be judged at all. Two detectors with two
 * different definitions of "anomaly" is how an owner gets an email that
 * disagrees with the dashboard.
 *
 * WHERE IT IS WEAKER THAN THE DIGEST, said out loud in the sentence: the
 * digest compares a day against a seven-day trailing MEAN. The insight engine
 * holds one prior window, so this compares a week against the single week
 * before it. One unusual week is enough to move it, and the body says so
 * rather than letting the owner read a two-point comparison as a trend.
 *
 * NO NEW STATISTICS. There is no z-score, no standard deviation and no rolling
 * detector anywhere in this repo; a relative move against a stated baseline,
 * gated on sample, is the house method and this rule does not introduce a
 * second one.
 *
 * WHAT IT WATCHES, AND WHAT IT DOES NOT. This rule reads the tracker's own
 * ecommerce and form event ladders out of `analytics.eventDaily`. It does NOT
 * read `funnels` — the owner-authored, named funnels in `packages/db/src/
 * funnels.ts` — because a rule is a pure function of one `SignalSet` and
 * `listFunnels` is an async call that needs a database driver. Stage 5 having
 * no database is the property that makes the whole matrix testable against a
 * fixture, and it is not worth trading for this. The seam for owner funnels is
 * the payload, not the rule: `insight-cron.ts` would fetch them and their
 * per-step counts into `RawWindow`, and `signals.ts` would emit one signal per
 * step carrying the two identities below.
 *
 * THE IDENTITY CONTRACT, for whoever extends this. `funnels.ts` is explicit:
 * `funnels.id` and `funnel_steps.id` are stable across rename, reorder and an
 * in-place edit of a step; `funnel_steps.position` is rewritten on every save
 * and `funnels.name` is display only. NEITHER may be keyed on. The stable key
 * below survives that rule today by not touching funnels at all — it is built
 * from EVENT KEYS (`add_to_cart->checkout_start`), which are the tracker's own
 * vocabulary and do not move. An owner-funnel version must key on
 * `funnel:anomaly:<funnels.id>:<funnel_steps.id>` and nothing else.
 *
 * AND WHICH FUNNELS IT SHOULD COVER WHEN IT DOES, decided here so the answer
 * does not get invented later:
 *
 *   * `kind = 'steps'` — YES. An owner-authored conversion path is exactly what
 *     an anomaly alert is for.
 *   * `kind = 'stage_model'` — NO. That funnel is the workspace's INGEST
 *     CLASSIFIER. A move in it means event attribution changed, which is a
 *     measurement-integrity finding (playbook Family A, `mi.*`) and Family A
 *     exists to SUPPRESS the families that depend on it. Reporting it as a
 *     funnel warning would file a measurement defect under conversion advice
 *     and let it be ranked, muted and ignored as one.
 *   * `source = 'suggested'` — NO. A suggestion no person has adopted carries
 *     `evidenceClass: 'modelled'`, and this rule declares `measured`. Emitting
 *     a measured-labelled anomaly about a modelled funnel breaks law 3 — one
 *     label per number, in the same sentence as the claim. `seed` and `owner`
 *     are both fine.
 */
const funnelAnomaly: Rule = {
  id: 'funnel.anomaly',
  surface: 'funnels',
  lane: 'conversion',
  evidenceClass: 'measured',
  refusalGuard:
    'a two-window comparison is not a trend and never a cause — name what moved and by how much, never why it moved, and never call a drop a collapse',
  claimType: 'change',
  effort: 'medium',
  defaults: {
    relativeThreshold: CONVERSION_RELATIVE_THRESHOLD,
    minEntering: CONVERSION_MIN_ENTERING_SESSIONS,
  },
  fire(set, thr) {
    // The EVENT KEYS stay in the stable key; only the sentence is humanised.
    // `add_to_cart` is the tracker's vocabulary, not the owner's.
    const plain = (k: string) => k.replace(/_/g, ' ');
    // A built-in ladder is summed from EVENT counts, so one person adding to
    // cart twice is two. An owner funnel comes from `buildFunnelSql`, which
    // groups by `visitor_id`, so it really is people. Calling either one by the
    // other's unit is a wrong number, so the unit travels with the rung.
    const builtIn = (ladder: string) => ({
      counted: 'events' as const,
      which:
        `This is the built-in ${ladder} ladder, counted from the events your site already sends — ` +
        `it is not one of the funnels you built on the Funnels page.`,
    });
    const rungs: Rung[] = [
      ...signalsOf(set, 'ecom.step').map((s) => ({
        s,
        from: plain(String(s.meta?.from ?? '')),
        to: plain(String(s.meta?.to ?? '')),
        subject: s.subject,
        stableKey: `funnel:anomaly:${s.subject}`,
        ...builtIn('ecommerce'),
      })),
      ...signalsOf(set, 'form.completion').map((s) => ({
        s,
        from: 'form start',
        to: 'form submit',
        subject: 'form_start->form_submit',
        stableKey: 'funnel:anomaly:form_start->form_submit',
        ...builtIn('form'),
      })),
      // The owner's own funnels. Keyed on `funnels.id` and `funnel_steps.id`,
      // never on the name (free text) or the position (rewritten every save).
      ...signalsOf(set, 'funnel.step').map((s) => ({
        s,
        from: String(s.meta?.fromLabel ?? ''),
        to: String(s.meta?.toLabel ?? ''),
        subject: s.subject,
        stableKey: `funnel:anomaly:${s.meta?.funnelId}:${s.meta?.toStepId}`,
        // CVL-388 S16 (owner 2026-10-18): a funnel counts visits, each visit's own journey.
        counted: 'visits' as const,
        which: `This is your own funnel "${String(s.meta?.funnelName ?? '')}", counted as the visits that did each step in order.`,
        editedAt: (s.meta?.editedAt as string | null | undefined) ?? null,
      })),
    ];
    const out: Candidate[] = [];
    // THE SPAN THE TWO NUMBERS ARE DRAWN FROM starts one full window before
    // this one, because that is what the prior window is.
    const priorDays = set.priorDays ?? set.days;
    // #4: with tiers on the baseline is the 28 days before this week, and
    // every sentence below names the window it actually is.
    const same = priorDays === set.days;
    const before = same ? 'the week before' : `the ${priorDays} days before`;
    const comparedFrom = new Date(
      Date.parse(`${set.windowFrom}T00:00:00Z`) - priorDays * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    for (const { s, from, to, subject, stableKey, counted, which, editedAt } of rungs) {
      const den = s.denominator ?? 0;
      const rate = s.rate;
      const priorRate = s.priorRate;
      const priorN = s.priorN;
      // No prior window, no baseline, no finding. A first run says nothing here
      // rather than treating "we have never looked" as "it was zero".
      if (rate == null || priorRate == null || priorN == null || priorRate <= 0) continue;
      // The prior denominator is not carried on the signal; it is exactly
      // priorN / priorRate, which is arithmetic on two stored numbers rather
      // than a second query.
      const priorDen = s.priorDenominator ?? Math.round(priorN / priorRate);
      if (den < thr('minEntering') || priorDen < thr('minEntering')) continue;
      // AN IMPOSSIBLE RATE IS CAUGHT IN ONE PLACE. This rule used to `continue`
      // past a rate above 1 — 40 form submits against 11 starts — so the run
      // reported neither the finding nor the instrument fault, while
      // `cro.page-win` composed its sentence and let `qualify` refuse it. Two
      // rules, two answers. `engine.ts:135` is the single guard: it drops the
      // row AND records the contradiction in the run's suppressed list, which
      // is the only place an operator can see that the numerator and the
      // denominator disagree. Swallowing it here loses that.
      const move = (rate - priorRate) / priorRate;
      if (Math.abs(move) < thr('relativeThreshold')) continue;
      // A STEP THAT CHANGED WHAT IT MATCHES MOVES ITS OWN COUNTS.
      //
      // `funnel_steps.definition_updated_at` exists for this: an owner who
      // repoints a step at a different event or page filter will see the
      // numbers move, and that move is a definition change wearing a
      // conversion drop. We cannot separate the two from counts alone, so we
      // refuse rather than guess — and we refuse LOUDLY, with `laneState:
      // 'refused'`, so `qualify` files it in the run's suppressed list where an
      // operator can see why this funnel said nothing, instead of the rule
      // silently skipping and the week looking clean.
      //
      // Checked only after the move gate: a rung that would not have fired
      // anyway needs no explanation, and refusing every edited step every week
      // would bury the ones that matter.
      if (editedAt && editedAt.slice(0, 10) >= comparedFrom) {
        out.push(
          candidate(
            {
              ruleId: 'funnel.anomaly',
              stableKey: `${stableKey}:edited`,
              subjectKind: 'funnel',
              subject,
              surface: 'funnels',
              severity: 'info',
              effort: 'small',
            },
            {
              laneState: 'refused',
              title: same ? `We cannot compare ${from} to ${to} across these two weeks` : `We cannot compare ${from} to ${to} with ${before}`,
              body:
                `This step changed what it matches on ${editedAt.slice(0, 10)}, inside the ${same ? 'two weeks' : 'span'} being compared. ` +
                `The numbers did move, but a step that now matches something different moves them on its own, so we cannot tell you which of the two happened.`,
              fix: `Leave it one clear week after the edit and this comparison means something again.`,
              metricName: 'Step completion',
              metricValue: s.n,
              denominator: den,
              rate,
              confidence: countConfidence(s.n),
              impactSessions: 0,
              impactNote: 'not measurable across a definition change',
            },
          ),
        );
        continue;
      }
      const down = move < 0;
      const movedPct = Math.abs(Math.round(move * 100));
      const expected = Math.round(den * priorRate);
      const gap = Math.abs(expected - s.n);
      const label = `${from} → ${to}`;
      out.push(
        candidate(
          {
            ruleId: 'funnel.anomaly',
            stableKey,
            subjectKind: 'funnel',
            subject,
            surface: 'funnels',
            severity: down ? 'warn' : 'win',
            effort: 'medium',
          },
          {
            title: down
              ? `Fewer ${counted === 'visits' ? 'visits' : 'people'} are getting from ${from} to ${to} than ${before}`
              : `More ${counted === 'visits' ? 'visits' : 'people'} are getting from ${from} to ${to} than ${before}`,
            body:
              `${full(s.n)} of ${full(den)} made it through ${label} in this range — ${pct(s.n, den)}%. In ${same ? 'the previous week' : before} it was ${pct(priorN, priorDen)}% (${full(priorN)} of ${full(priorDen)}), a ${movedPct}% ${down ? 'drop' : 'rise'}. ` +
              `At the earlier rate this range would have produced ${full(expected)}, so the difference is ${full(gap)} ${down ? 'fewer' : 'more'}` +
              (counted === 'visits'
                ? ' visits. '
                : ' — counted as events your site sent rather than as people, because one person can trigger a step more than once. ') +
              `${which} ` +
              (priorDays === set.days
                ? `It compares one week against the week before it and not against a longer average, so a single unusual week shows up here as a move.`
                : `It compares this week against the ${priorDays} days before it, as a rate.`),
            fix: down
              ? `Check what changed on the page for ${label} since ${same ? 'the week before' : before} — a new version, a price, a form field, a new ad. If nothing changed on the page, compare where visitors came from in the two ${same ? 'weeks' : 'periods'} (${ROOMS.analytics.menu}, "Compare vs prior period") before you touch anything.`
              : `Write down what changed since ${same ? 'the week before' : before} while you still know — a new version, a price, a new ad — so the next drop has something to be read against.`,
            metricName: 'Step completion',
            metricValue: s.n,
            denominator: den,
            rate,
            // Certainty is how many times we saw the transition happen, on the
            // thinner of the two weeks — not the rate, which is the thing
            // under judgement.
            confidence: countConfidence(Math.min(s.n, priorN)),
            impactSessions: gap,
            impactNote: down
              ? `${counted === 'visits' ? 'visits that' : 'people who'} would have reached the next step at the earlier rate`
              : `${counted === 'visits' ? 'visits that' : 'people who'} reached the next step above the earlier rate`,
            unit: counted === 'visits' ? 'visits' : 'events',
            test: { claim: 'change', now: [s.n, den], prior: [priorN, priorDen], side: down ? 'down' : 'up', k: rungs.length },
            evidence: [
              { name: 'Step', value: label },
              { name: 'Counted in', value: counted === 'visits' ? 'visits' : 'events' },
              { name: 'This range', value: `${s.n} of ${den} (${pct(s.n, den)}%)` },
              { name: priorDays === set.days ? 'Week before' : `${priorDays} days before`, value: `${priorN} of ${priorDen} (${pct(priorN, priorDen)}%)` },
              { name: 'Change', value: `${down ? '-' : '+'}${movedPct}%` },
              { name: 'Baseline window', value: priorDays === set.days ? 'the one window immediately before this one' : `the ${priorDays} days immediately before this week` },
              { name: 'Baseline samples', value: priorDen },
            ],
            ...(down
              ? {
                  prediction: {
                    metric: `${s.key}:${s.subject}`,
                    direction: 'up' as const,
                    deltaPct: 20,
                    afterDays: 7,
                  },
                }
              : {}),
          },
        ),
      );
    }
    return out;
  },
};

export const FUNNEL_RULES: Rule[] = [formAbandon, ecomStep, funnelAnomaly];
