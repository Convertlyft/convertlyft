/**
 * #4 STRENGTH TIERS (touch-ups 2026-10-11, migration 0271) — stage 2 and the
 * ranking when `INSIGHT_TIERS` is on.
 *
 * The 0.12 floor it replaces checked how BIG a rate was, not how SURE we were:
 * a 1–5% conversion finding never showed however big the site, and the ranking
 * [removed when published: a note that named a real site or a private business detail]
 * candidate is judged on its rule's claim type (`math.tierOf`): likely real,
 * an early signal, or chance — and chance is held back and counted, never
 * listed. The ranking is the conservative excess past the baseline times the
 * volume it covers, over the site's total in the same unit.
 *
 * Pure, like the rest of stages 2–4.
 */

import type { Calibration, Candidate, Rule, SignalSet, StrengthBasis, StrengthTest, Tier } from './types';
import { tierOf } from './math';

/** `INSIGHT_TIERS`: `on` (default, owner 2026-10-11) · `shadow` computes and
 *  records the tier but admits and ranks by the old 0.12 floor · `off` is the
 *  old path, the kill switch. */
export type TiersMode = 'off' | 'shadow' | 'on';

export function tiersModeOf(value: string | undefined | null): TiersMode {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'off' || v === 'shadow' ? v : 'on';
}

/**
 * Why a candidate was held back, as a code the run stores (#5).
 *
 * OWNER-VISIBLE: `chance` (tiers on) or `small` (the old floor), `muted`,
 * `disagreed` (an impossible rate — our own numbers disagreed) and `failed`
 * (the rule threw: the check did not run). Everything else is an internal
 * guard and goes to the log, never to a sentence.
 */
export type HeldCode =
  | 'chance'
  | 'small'
  | 'muted'
  | 'disagreed'
  | 'failed'
  | 'not_measurable'
  | 'claim_guard'
  | 'collision'
  | 'refused'
  // #6: owner-visible counts, not findings. A page where leaving is the visit
  // ending as it should (thank-you, confirmation, legal, a funnel's last
  // step), and a crawled page whose problems look deliberate (cart, checkout,
  // account, search).
  | 'expected_exit'
  | 'deliberate'
  // #3: a listed crawl problem now in the smaller-problems roll-up. Not
  // counted anywhere; its row leaves with that reason.
  | 'rolled_up';

/** The test a candidate is judged on. A rule that states its numbers is judged
 *  on them; a lane reader's row with none is a fact unless it said its own
 *  sample was under its floor, which can never be more than early. */
export function testOf(c: Candidate): StrengthTest {
  if (c.test) return c.test;
  return c.belowFloor ? { claim: 'presence', sessions: null } : { claim: 'fact' };
}

const plural = (n: number, unit: string): string => (n === 1 ? unit.replace(/s$/, '') : unit);

/** The window a claim was read over, in the owner's words. */
function windowOf(test: StrengthTest, set: SignalSet): string {
  if (test.claim === 'fact') return '';
  if (test.claim === 'change' || test.claim === 'count-change') {
    return `this week vs the ${set.priorDays ?? set.days} days before`;
  }
  return set.days === 7 ? 'this week' : `last ${set.days} days`;
}

/** The chip's numbers: the tier and the rule's own real denominator. */
export function basisOf(c: Candidate, test: StrengthTest, tier: Tier, set: SignalSet): StrengthBasis {
  const unit = c.unit ?? '';
  const window = windowOf(test, set);
  switch (test.claim) {
    case 'presence': {
      const n = test.sessions ?? (c.metricValue ?? 0);
      return { tier, n, of: null, unit: test.sessions == null ? unit : plural(n, 'sessions'), window };
    }
    case 'level':
      return { tier, n: test.successes, of: test.trials, unit, window };
    case 'change':
      return { tier, n: test.now[0], of: test.now[1], unit, window };
    case 'count-change':
      return { tier, n: test.now, of: null, unit, window };
    case 'fact':
      return { tier, n: c.metricValue ?? 0, of: null, unit, window };
  }
}

/**
 * The site's total in the candidate's own unit, so volume never cancels out of
 * the ranking: a 25-load page is 25 of the site's page views, not 100% of
 * itself.
 *
 *   page views, page loads           -> the site's page views
 *   visits, sessions, arrivals,      -> the site's sessions
 *   people, events, form starts
 *
 * Form starts, funnel steps and ladder events have no site-wide count of their
 * own: the form signal is already the sum across forms (it is one site-wide
 * signal), so its own count would cancel again. Each of them happens inside a
 * session, so the site's sessions are the honest whole. `per` lets a rule
 * whose chip unit and denominator differ say which total it is a share of
 * (exits are counted per page view but read as visits).
 */
function unitTotal(unit: string | undefined, set: SignalSet, own: number, per?: 'page views' | 'sessions'): number {
  const pageviews = set.pageviews && set.pageviews > 0 ? set.pageviews : null;
  const sessions = set.sessions > 0 ? set.sessions : null;
  const byViews = per === 'page views' || (per == null && (unit === 'page views' || unit === 'page loads'));
  return Math.max(own, (byViews ? (pageviews ?? sessions) : (sessions ?? pageviews)) ?? own);
}

/**
 * The share of the site this finding conservatively covers — what the score
 * multiplies. Level and change: the excess past the baseline at the tier
 * reached, times the volume it was measured over, over the site's total in
 * that unit. Presence: distinct sessions over the site's sessions. Fact: the
 * candidate's own reach, as before.
 */
export function rankShare(c: Candidate, test: StrengthTest, excess: number | null, set: SignalSet): number {
  // A rule that says its finding harms nobody (a scroll observation, a
  // recording, a reporting gap on an ad platform) keeps a reach of zero.
  if (!(c.impactSessions > 0)) return 0;
  switch (test.claim) {
    case 'level':
      return ((excess ?? 0) * test.trials) / unitTotal(c.unit, set, test.trials, test.per);
    case 'change':
      return ((excess ?? 0) * test.now[1]) / unitTotal(c.unit, set, test.now[1], test.per);
    case 'count-change':
      return Math.min(1, excess ?? 0) * (set.sessions > 0 ? Math.min(1, c.impactSessions / set.sessions) : 0);
    case 'presence': {
      const n = test.sessions ?? c.impactSessions;
      return set.sessions > 0 ? n / set.sessions : 0;
    }
    case 'fact': {
      const base = c.denominator != null && c.denominator > 0 ? c.denominator : set.sessions;
      return base > 0 ? c.impactSessions / base : 0;
    }
  }
}

/** A rule this site has learned to distrust (stage 8 raised its floor above
 *  the default) has to be LIKELY here to be said at all. */
const DEFAULT_FLOOR = 0.12;
export const mustBeLikely = (ruleId: string, cal: Calibration): boolean =>
  (cal.floors[ruleId] ?? DEFAULT_FLOOR) > DEFAULT_FLOOR;

export interface Judged {
  tier: Tier;
  excess: number | null;
  basis: StrengthBasis;
}

export function judge(c: Candidate, set: SignalSet): Judged {
  const test = testOf(c);
  const { tier, excess } = tierOf(test);
  return { tier, excess, basis: basisOf(c, test, tier, set) };
}

/** The window each claim type reads when tiers are on: levels over the last
 *  28 days, changes this week against the 28 days before, the rest this week. */
export function setFor(
  rule: Pick<Rule, 'claimType'>,
  set: SignalSet,
  windows?: { level?: SignalSet; change?: SignalSet },
): SignalSet {
  if (rule.claimType === 'level') return windows?.level ?? set;
  if (rule.claimType === 'change') return windows?.change ?? set;
  return set;
}
