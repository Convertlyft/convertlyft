/**
 * The insight engine's vocabulary.
 *
 * THE MATRIX. Every finding this engine issues walks the same eight stages,
 * in this order, and a stage may only use what the stages before it produced:
 *
 *   1 OBSERVE    raw payload -> Signal[]      (signals.ts)
 *   2 QUALIFY    Signal -> confidence, or dropped below the site's own floor
 *   3 DIAGNOSE   Signal[] sharing a subject -> one Case, root rule + evidence
 *   4 QUANTIFY   Case -> sessions at risk, and money where a value is known
 *   5 PRESCRIBE  Case -> the specific fix, in the owner's words
 *   6 PREDICT    Case -> which metric moves, which way, by how much, check when
 *   7 VERIFY     next run measures the prediction against the stored baseline
 *   8 LEARN      verdicts -> per-rule weight and per-workspace thresholds
 *
 * Stages 1-6 are pure and live in signals.ts / rules.ts / engine.ts. Stages 7
 * and 8 need the previous run's rows and live in store.ts. Keeping the split
 * on purity, not on subject, is what makes the whole matrix testable against a
 * fixture with no database.
 *
 * THE RULE THAT OUTRANKS ALL OTHERS: a finding may only say what its Signal
 * proves. Every sentence a rule produces has to be derivable from the numbers
 * on the Signal it fired from — see `.claude/rules/voice.md`. A rule that
 * needs a fact the payload does not carry does not fire; it says what it
 * cannot see and why.
 */

import type { PageTypeLookup } from './type-gate';

export type Severity = 'broken' | 'warn' | 'info' | 'win';

/** Which read lane a finding came from. One operator, three lanes — the lane
 *  decides which block of `core/lane-*.md` was in the prompt that narrates it,
 *  and which fact spine its claim has to be legal under. */
export type Lane = 'search' | 'paid' | 'conversion';

/** How the number was come by, in the operator's own vocabulary. This travels
 *  with the finding because law 3 says it must be in the same sentence as the
 *  claim, and a sentence cannot carry a label the row does not have. */
export type Evidence =
  | 'measured'
  | 'indexed'
  | 'modelled'
  | 'platform-reported'
  | 'DDA-modelled'
  | 'GA4-imported';

/** What a SEARCH-lane claim is allowed to be about, from
 *  `reference/facts-search.md`. R = confirmed ranking signal · E = eligibility,
 *  unlocks an appearance with no rank effect · C = comprehension · H = hygiene.
 *  A finding classed C or H may never be worded as a ranking lever; `guardClaim`
 *  in engine.ts enforces it rather than leaving it to a reviewer. */
export type ClaimClass = 'R' | 'E' | 'C' | 'H';

/** What the lane that produced a finding could see.
 *  `ok` — measured · `broken` — the instrument is on the known-broken register
 *  and the finding is reported as broken, never optimized around ·
 *  `below_floor` — every surviving row is under the sample floor, so the
 *  language is directional only · `absent` — no rows and nothing broken, which
 *  renders "we cannot measure this yet" · `refused` — substrate present and
 *  every row refused by a gate (the vitals agreement rule). */
export type LaneState = 'ok' | 'broken' | 'below_floor' | 'absent' | 'refused';

/** Dashboard page a finding belongs on. One rule, one surface. */
export type Surface =
  | 'home'
  | 'analytics'
  | 'friction'
  | 'health'
  | 'paths'
  | 'sessions'
  | 'replays'
  | 'heatmaps'
  | 'errors'
  | 'funnels'
  | 'channels'
  | 'seo'
  | 'digests'
  | 'settings';

/** What the finding is ABOUT. Diagnosis groups by (subjectKind, subject). */
export type SubjectKind =
  | 'site'
  | 'page'
  | 'channel'
  | 'element'
  | 'form'
  | 'funnel'
  | 'error'
  | 'install';

export type Effort = 'small' | 'medium' | 'large';

/** Multiplier applied to score. A large fix has to be worth more to outrank a
 *  small one; the spread is deliberately mild so effort never buries a leak. */
export const EFFORT_WEIGHT: Record<Effort, number> = {
  small: 1.0,
  medium: 0.75,
  large: 0.5,
};

/** Stage 1's output: one measured thing, with what it is a share OF.
 *
 *  `denominator` is the field that fixes the old engine's worst habit — 38
 *  dead clicks on a page with 251 views and 40 on a page with 5,000 are not
 *  the same finding, and an absolute threshold cannot tell them apart. */
export interface Signal {
  /** Namespaced: 'friction.dead_click', 'form.abandon', 'channel.no_conversion'. */
  key: string;
  subjectKind: SubjectKind;
  /** '/contact', 'paid', 'checkout-form', or '' for a whole-site signal. */
  subject: string;
  n: number;
  denominator: number | null;
  /** n / denominator, or null when nothing meaningful normalises it. */
  rate: number | null;
  /** Same measurement in the previous window, when one exists. */
  priorN?: number | null;
  priorRate?: number | null;
  /** The comparison window's denominator, when it had one. */
  priorDenominator?: number | null;
  /** Anything a rule needs to write its sentence. Never used for ranking. */
  meta?: Record<string, unknown>;
}

export interface SignalSet {
  windowFrom: string;
  windowTo: string;
  days: number;
  /** Length of the window the prior figures cover: equal to `days` when the
   *  comparison is week against week, 28 when it is the 28 days before. */
  priorDays?: number;
  sessions: number;
  /** Page views across the window, so a page-view finding is ranked against
   *  the site in its own unit. */
  pageviews?: number;
  conversions: number;
  /** Sessions the site converted per session, over the whole window. */
  conversionRate: number | null;
  /** Money per conversion when the owner has told us one; null otherwise, and
   *  a null here means impact is reported in sessions and never in currency. */
  valuePerConversion: number | null;
  currency: string | null;
  signals: Signal[];
  /** PT13: the workspace's page types by path key, read once per weekly run. Absent means none:
   *  then no finding is hidden by a page's type (type-gate.ts). */
  pageTypes?: PageTypeLookup;
  /** The site's type (site_types.type: shop, service, …), read once per weekly run, so a finding names
   *  the site's own result ("a way to buy", "a way to contact you"). Absent or null: the unknown words. */
  siteType?: string | null;
}

/** Stage 6: the falsifiable half of a finding. */
export interface Prediction {
  /** A metric name that a LATER SignalSet will also carry, so the verify stage
   *  can look it up rather than parse a sentence. */
  metric: string;
  direction: 'down' | 'up';
  /** Rough expected move. Honest about being rough — the verdict bands below
   *  are wide on purpose. */
  deltaPct: number;
  /** Days to wait before the claim can be checked. */
  afterDays: number;
}

/** A row of the "More details" table under a finding. */
export interface EvidenceRow {
  name: string;
  value: string | number;
}

/** What a rule returns. The engine adds score, rank, impact and history. */
export interface Candidate {
  ruleId: string;
  stableKey: string;
  subjectKind: SubjectKind;
  subject: string;
  surface: Surface;
  severity: Severity;
  title: string;
  body: string;
  fix?: string;
  effort: Effort;
  evidence: EvidenceRow[];
  metricName: string | null;
  metricValue: number | null;
  denominator: number | null;
  rate: number | null;
  confidence: number;
  /** Sessions this condition puts at risk in the window. Drives ranking. */
  impactSessions: number;
  impactNote?: string;
  prediction?: Prediction;
  /** Set by DIAGNOSE when this candidate was folded under another one. */
  foldedInto?: string;
  /** ---- the operator contract. Present on every candidate the engine ranks,
   *  whether a TypeScript rule or a lane reader produced it. ---- */
  lane: Lane;
  /** Not to be confused with `evidence` above, which is the details table.
   *  This is the label law 3 requires in the same sentence as the claim. */
  evidenceClass: Evidence;
  /** Search lane only; `undefined` elsewhere. */
  claimClass?: ClaimClass;
  laneState: LaneState;
  /** True when the sample is under this lane's own floor: directional language
   *  only, and it can never outrank a measured finding. */
  belowFloor?: boolean;
  /** The myth this finding must not become. Free text, checked by a test that
   *  greps the rendered sentence — a rule with no guard cannot be added. */
  refusalGuard?: string;
  /** #4 (0271): the numbers this finding's strength is judged on. */
  test?: StrengthTest;
  /** What its denominator counts, for the chip ('visits', 'page views'). */
  unit?: string;
  /** IR-3: what is at stake, counted in `unit`, where that is not `impactSessions` (a crawl finding's pages, the
   *  recordings that show a problem): the contract's at_stake reads it; ranking still reads impactSessions. */
  stakeCount?: number;
  /** CVL-846 S20: what the stake counts, where that is not `unit` (slow-money-page's sales, an error's times). The
   *  to-do then says the stake in the rule's own words (`impactNote`, which starts with this word), and the rate keeps
   *  `unit`. Every rule's stake word is held to what its number counts in insight-stake-words.test.ts. */
  stakeUnit?: string;
  /** R-S11-02: a like-for-like comparison the rule measured itself (the whole site's rate of the same thing, in
   *  `unit`, with its N), for a rule whose `test` has no baseline. The contract's comparison reads it. */
  siteRate?: { value: number; n: number };
  /** Set by the engine when tiers are on. Never 'chance': a chance-level
   *  candidate is held back and counted instead. */
  strength?: 'likely' | 'early';
  strengthBasis?: StrengthBasis;
  /** Days the window it was measured over covers (7, or 28 for a level), so
   *  the verify stage compares like with like. Set by the engine. */
  windowDays?: number;
  /** #3: a RANKING-ONLY impact for a finding whose measured impact is 0 (a
   *  crawl problem on pages with no measured visit). Never persisted or shown:
   *  `impactSessions` stays the real figure, and the owner sees no number. */
  rankFloor?: number;
  /** #6: a page people read and then leave (a contact page, an article). The
   *  engine scores it ×0.3; the rule's own sentence says why. */
  demoted?: boolean;
  /** #3/#6: not a finding to list but a reason to count. `fire` moves a
   *  candidate carrying this to the run's held-back list under `code`, with
   *  the page it is about, so the footer can say how many and [Show them]. */
  hold?: { code: 'expected_exit' | 'deliberate' | 'rolled_up'; reason: string; page: string; platform?: boolean };
}

/**
 * One rule.
 *
 * `defaults` is the ONLY place a threshold may be written down, and `fire`
 * reads it through `thr` so stage 8 can override it per workspace. A literal
 * comparison against a bare number inside `fire` is a bug: it is a threshold
 * that can never be learned, which is exactly what the previous engine was
 * made of.
 */
export interface Rule {
  id: string;
  surface: Surface;
  /** Which lane's fact spine and prompt block this rule answers to. */
  lane: Lane;
  /** The evidence class every candidate this rule emits carries. */
  evidenceClass: Evidence;
  /** Search lane only. A rule with class C or H may not word itself as a
   *  ranking lever, and `guardClaim` fails the run if it does. */
  claimClass?: ClaimClass;
  /** The myth-register line this rule is one careless sentence away from. */
  refusalGuard: string;
  /** #4: the kind of claim this rule makes. Decides how its strength is
   *  judged and which window it reads (28-day level, week-vs-28-day change). */
  claimType: ClaimType;
  effort: Effort;
  defaults: Record<string, number>;
  fire(set: SignalSet, thr: (name: string) => number): Candidate[];
}

export interface Insight extends Candidate {
  impactValue: number | null;
  score: number;
  rank: number;
}

/** Stage 8's state for one (workspace, rule). */
export interface RuleStats {
  ruleId: string;
  fired: number;
  acted: number;
  ignored: number;
  improved: number;
  noChange: number;
  worse: number;
  precision: number | null;
  weight: number;
  thresholds: Record<string, number>;
  muted: boolean;
  mutedReason: string | null;
  /** The biggest impact this rule's findings had when it went quiet; a
   *  finding at twice that level is said anyway (#5). */
  mutedLevel?: number | null;
}

/** What the engine is allowed to know about its own past when it runs. */
export interface Calibration {
  stats: Record<string, RuleStats>;
  /** This site's own noise floor per signal key, learned in stage 8: the rate
   *  below which the signal is indistinguishable from its usual background. */
  floors: Record<string, number>;
}

export const EMPTY_CALIBRATION: Calibration = { stats: {}, floors: {} };

/** Bump when a rule's wording, threshold shape or prediction changes. A run
 *  computed under a different version is not comparable to one before it, and
 *  the verify stage refuses to score across the boundary.
 *
 *  '3' (2026-08-23) is ONE bump covering one catalogue change: the ad-blocking
 *  finding rewritten to prescribe instead of explain, `paths.exit-spike` given
 *  an absolute floor so a site-wide bleed is not silent, `cro.page-leak` and
 *  `cro.page-win` added, `funnel.anomaly` added, the crash count put in its own
 *  title, and the scroll finding moved to the page that draws the scroll map.
 *  `store.ts` invalidates baselines across this boundary, so the six pending
 *  predictions still carrying baseline '1' will judge `inconclusive`. That is
 *  the mechanism working, not a fault to be worked around. */
export const RULES_VERSION = '3';

export type Verdict = 'pending' | 'improved' | 'no_change' | 'worse' | 'inconclusive';

// ------------------------------------------------------- strength (#4, 0271) ---

/** What kind of claim a rule makes, which decides how its strength is judged.
 *  `fact` — a stored reading, not a sample (a mapping, a crawl defect).
 *  `presence` — something happened to N distinct sessions.
 *  `level` — a rate sits above or below a baseline, over the last 28 days.
 *  `change` — this week against the 28 days before it. */
export type ClaimType = 'fact' | 'presence' | 'level' | 'change';

/** How sure we are a finding is real, in the owner's two words plus the one
 *  that is never shown as a finding (`chance` is counted, not listed). */
export type Tier = 'likely' | 'early' | 'chance';

/** The numbers a candidate's strength is judged on. A rule that fills this in
 *  is judged on it; one that does not is judged on its claim type alone. */
export type StrengthTest =
  | { claim: 'fact' }
  | { claim: 'presence'; sessions: number | null }
  | {
      claim: 'level';
      successes: number;
      trials: number;
      baseline: number;
      /** S11 (pp1006 QA-079): 'site' when the baseline is this site's own rate, with baseN its denominator;
       *  otherwise the baseline is a bar the rule holds the subject to. */
      basis?: 'site' | 'source';
      baseN?: number;
      /** CVL-388 S14: basis 'source' — who the baseline is, said as the owner reads it ("the other pages Paid ads visits land on"). */
      baseLabel?: string;
      /** pp1006 QA-083: what one success is, plural ('contact clicks', 'sales'), so a shortfall can be said. */
      result?: string;
      side: 'above' | 'below';
      /** How many subjects the rule compared — widens the 95% range. */
      k?: number;
      /** Never weaker than this tier (a small paid sample is early, not hidden). */
      minTier?: 'early';
      /** Which site total the ranking divides by, when the chip's unit does not
       *  say (strength.ts `unitTotal`). */
      per?: 'page views' | 'sessions';
    }
  | {
      claim: 'change';
      /** [successes, trials] this week and in the comparison window. */
      now: [number, number];
      prior: [number, number];
      side: 'up' | 'down';
      k?: number;
      per?: 'page views' | 'sessions';
    }
  | {
      claim: 'count-change';
      now: number;
      nowDays: number;
      prior: number;
      priorDays: number;
      side: 'up' | 'down';
      k?: number;
    };

/** What the chip says under a finding: the tier and the real denominator,
 *  "18 of 22 visits" or "3 sessions". Stored with the row (0271). */
export interface StrengthBasis {
  tier: Tier;
  n: number;
  of: number | null;
  unit: string;
  window: string;
}
