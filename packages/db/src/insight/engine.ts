/**
 * Stages 2, 3 and 4 — QUALIFY, DIAGNOSE, QUANTIFY — plus the ranking that
 * turns them into one ordered list.
 *
 * Pure. No database, no clock, no network. Everything the engine is allowed
 * to know about its own past arrives as `Calibration` and `Prior`, which is
 * what lets the whole matrix be exercised against a fixture.
 *
 * WHY ONE LIST AND NOT ONE PER PAGE. The old engine computed a fresh list per
 * surface from the same payload, so the same page's broken contact link, slow
 * load and high exit rate were three unrelated lines on three screens. Here
 * every rule contributes to ONE ranked list, the list is grouped by what the
 * finding is about, and a surface is just a filter over it. That is the only
 * way "these four things are one page's problem" can ever be said.
 */

import type {
  Calibration,
  Candidate,
  Insight,
  LaneState,
  SignalSet,
  Surface,
  Verdict,
} from './types';
import { EFFORT_WEIGHT } from './types';
import { fireRules } from './fire';
import type { PageTypeLookup } from './type-gate';
import { clamp, countConfidence } from './math';
import { judge, mustBeLikely, rankShare, testOf, type HeldCode, type TiersMode } from './strength';

export type { HeldCode, TiersMode } from './strength';

/** How much a severity is worth in the ranking. A broken thing outranks a
 *  warning of the same size, and a win never outranks a leak — but a win with
 *  real volume still beats a trivial warning, which is the point of scoring
 *  rather than sorting by severity alone. */
export const SEVERITY_WEIGHT: Record<Candidate['severity'], number> = {
  broken: 1,
  warn: 0.7,
  info: 0.3,
  win: 0.25,
};

/** #6: what a page people read and then leave (a contact page, an article)
 *  keeps of its score. */
export const DEMOTED_WEIGHT = 0.3;

/** Below this, a finding is not said out loud. Stage 8 raises it per rule on a
 *  workspace where that rule keeps being wrong.
 *
 *  WHY A SEVERITY EXEMPTION EXISTS. `confidence` on a rate finding is
 *  `wilsonLower(n, denominator)` — a conservative estimate of the RATE, not of
 *  our certainty that the finding is real. Those are different things, and
 * [removed when published: a note that named a real site or a private business detail]
 *  ran 64 crashed sessions out of 485 (13.2%) and `wilsonLower(64, 485)` is
 *  0.105, so a `broken` finding measured over 485 sessions was dropped by a
 *  0.12 floor while an `info` scroll note ranked #2. A low prevalence is not a
 *  low confidence. A `broken` finding with a real sample is always said; the
 *  floor still governs how loudly, through the score. */
const DEFAULT_CONFIDENCE_FLOOR = 0.12;

/** A `broken` finding measured over at least this many observations is never
 *  dropped for prevalence alone — it is ranked, not silenced. */
const SEVERITY_EXEMPT_MIN_SAMPLE = 30;

/** Lane states a finding can be said out loud in. `absent` and `refused` are
 *  real answers, but their sentence is "we cannot measure this yet" and it
 *  belongs in §3 of the report, not in the ranked list. */
const SAYABLE: ReadonlySet<LaneState> = new Set<LaneState>(['ok', 'broken', 'below_floor']);

/** What the previous runs know about a still-open condition. */
export interface Prior {
  weeksOpen: number;
  verdict: Verdict;
  /** True when the owner marked it done and the condition is still firing. */
  actedButStillFiring: boolean;
}

export interface EngineInput {
  set: SignalSet;
  calibration?: Calibration;
  priors?: Record<string, Prior>;
  /** Candidates a lane reader produced, already normalised by `external.ts`.
   *  They enter at stage 2 and are ranked beside the TypeScript rules'
   *  output — one register, one ranking, one verify clock. A Python reader
   *  that computes a number the engine has no rule for is how the paid and
   *  search lanes reach this list at all. */
  external?: Candidate[];
  /** #4 `INSIGHT_TIERS`. `on` (the default) judges strength tiers; `shadow`
   *  records the tier and admits and ranks by the old floor; `off` is the old
   *  path exactly. */
  tiers?: TiersMode;
  /** With tiers on: the window a level rule reads (the last 28 days) and the
   *  one a change rule reads (this week against the 28 days before). Absent,
   *  both read `set`. Ignored unless tiers are on. */
  windows?: { level?: SignalSet; change?: SignalSet };
  /** PT13: the workspace's page types (`typeIndex`), read once per run. Only a trusted type may
   *  hide a finding (type-gate.ts); absent, none does. */
  pageTypes?: PageTypeLookup;
  /** CVL-530: the rules switched off for this run (the after-crawl check passes Monday's); absent, INSIGHT_RULES_OFF. */
  rulesOff?: readonly string[];
}

/** One candidate held back, with why (#5: stored per run, 0271). `code` is
 *  absent on a refusal from outside the engine (a lane reader's row), which
 *  counts as an internal guard. */
export interface Held {
  ruleId: string;
  stableKey: string;
  reason: string;
  confidence: number;
  code?: HeldCode;
  surface?: Surface;
  tier?: 'likely' | 'early' | 'chance';
  n?: number | null;
  of?: number | null;
  /** The sample's unit ("visits", "sessions"), as a strength basis states it. */
  unit?: string | null;
  /** #6: the page an `expected_exit` or `deliberate` hold is about. */
  page?: string;
  /** A `deliberate` hold for a crawl problem whose blocked files are all the site platform's own. */
  platform?: boolean;
}

export interface EngineOutput {
  insights: Insight[];
  /** Fired, then dropped by stage 2. Counted so a run that says nothing can
   *  prove it looked — an empty digest with no suppression count is
   *  indistinguishable from a job that never ran. */
  suppressed: Held[];
  /** Tiers on: a muted rule's biggest impact this run, for a rule muted with
   *  no level recorded yet. A finding at twice it is said anyway. */
  mutedLevels: Record<string, number>;
  /** Surfaces where every candidate came back `absent` — the engine had no
   *  substrate to look at. Carried out of the run so the dashboard can say
   *  "we cannot measure this yet" instead of rendering silence as an
   *  all-clear. A surface that produced ANY sayable finding is not in here. */
  absentSurfaces: Surface[];
  /** PT13: Needs-you pages an exit finding was on, which no page type judged — the "N pages not
   *  counted — sort them →" line. */
  notCounted: string[];
}

// --------------------------------------------------------- stage 2 QUALIFY ---

/** The old floor (tiers off and shadow, and a lane reader's row with tiers on). */
function floorProblem(c: Candidate, cal: Calibration): string | null {
  const floor = cal.floors[c.ruleId] ?? DEFAULT_CONFIDENCE_FLOOR;
  const exemptBySeverity =
    c.severity === 'broken' && (c.denominator ?? c.impactSessions) >= SEVERITY_EXEMPT_MIN_SAMPLE;
  return c.confidence < floor && !exemptBySeverity
    ? `confidence ${c.confidence.toFixed(2)} below this site's floor ${floor.toFixed(2)}`
    : null;
}

function qualify(
  candidates: Candidate[],
  cal: Calibration,
  mode: TiersMode,
  setOf: (c: Candidate) => SignalSet,
  outside: ReadonlySet<Candidate> = new Set(),
): { kept: Candidate[]; dropped: Held[] } {
  const kept: Candidate[] = [];
  const dropped: Held[] = [];
  const hold = (c: Candidate, code: HeldCode, reason: string, extra: Partial<Held> = {}) =>
    dropped.push({ ruleId: c.ruleId, stableKey: c.stableKey, reason, confidence: c.confidence, code, surface: c.surface, ...extra });
  for (const c of candidates) {
    // The claim guard runs on EVERY candidate, not only the ones a lane reader
    // hands over. A TypeScript rule is exactly as capable of wording a
    // hygiene item as a ranking lever, and it reaches the owner by the same
    // road.
    const claimProblem = guardClaim(c);
    if (claimProblem) {
      hold(c, 'claim_guard', claimProblem);
      continue;
    }
    if (!SAYABLE.has(c.laneState)) {
      hold(c, 'not_measurable', `lane state ${c.laneState}: we cannot measure this yet`);
      continue;
    }
    // An impossible rate is an instrument contradiction, not a finding. It
    // happens when a numerator and a denominator come from different queries
    // — 14 form submits against 11 starts, 43 exits on a page with 40 views —
    // and reporting either as a rate publishes a number the owner can prove
    // wrong. The engine says nothing here and the operator's §3 says why.
    if (c.rate != null && c.rate > 1) {
      hold(
        c,
        'disagreed',
        `instrument contradiction: ${c.metricValue ?? '?'} of ${c.denominator ?? '?'} ` +
          `is a rate above 1 — the numerator and the denominator disagree`,
      );
      continue;
    }
    if (mode === 'on') {
      // A lane reader's row states no test, only its own confidence, so the
      // engine cannot judge its interval: the old floor still gates it.
      const outsider = outside.has(c) && !c.test ? floorProblem(c, cal) : null;
      if (outsider) {
        hold(c, 'chance', outsider);
        continue;
      }
      // #4: the tier replaces the floor. Chance is held back and counted; an
      // early signal from a rule this site has learned to distrust is too.
      const j = judge(c, setOf(c));
      const at = { tier: j.tier, n: j.basis.n, of: j.basis.of, unit: j.basis.unit };
      if (j.tier === 'chance') {
        hold(c, 'chance', `${j.basis.n}${j.basis.of != null ? ` of ${j.basis.of}` : ''}: could not be told apart from chance`, at);
        continue;
      }
      if (j.tier === 'early' && mustBeLikely(c.ruleId, cal)) {
        hold(c, 'chance', 'an early signal from a rule this site needs to be likely real', at);
        continue;
      }
      // In place, not a copy: the run keeps which window each candidate read.
      // A fact (a crawl finding, a mapping read off the site) is not a sample:
      // it carries no statistical strength, so no "Likely real" chip.
      if (testOf(c).claim === 'fact') Object.assign(c, { strengthBasis: j.basis, belowFloor: false });
      else Object.assign(c, { strength: j.tier, strengthBasis: j.basis, belowFloor: j.tier === 'early' });
      kept.push(c);
      continue;
    }
    const small = floorProblem(c, cal);
    if (small) {
      hold(c, 'small', small);
      continue;
    }
    // Shadow: admitted by the floor, but what the tier WOULD say is recorded.
    if (mode === 'shadow') c.strengthBasis = judge(c, setOf(c)).basis;
    kept.push(c);
  }
  return { kept, dropped };
}

// -------------------------------------------------------- stage 3 DIAGNOSE ---

/**
 * Group by what the finding is ABOUT, and let the heaviest member of a group
 * speak for it.
 *
 * Nothing is deleted. A folded candidate keeps its own surface and its own
 * row — it is demoted in the ranking and it gains a pointer to its root, so
 * the owner reading the Friction page still sees the dead click, and the owner
 * reading Home sees one line about that page instead of four.
 */
function diagnose(candidates: Candidate[]): Candidate[] {
  const groups = new Map<string, Candidate[]>();
  for (const c of candidates) {
    if (!c.subject) continue; // whole-site findings group with nothing
    const key = `${c.subjectKind}|${c.subject}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((a, b) => rawWeight(b) - rawWeight(a));
    const root = ordered[0];
    if (!root) continue;
    for (const other of ordered.slice(1)) other.foldedInto = root.stableKey;
    root.evidence = [
      ...root.evidence,
      {
        name: 'Also on this ' + root.subjectKind,
        value: ordered
          .slice(1)
          .map((o) => `${o.title} (${o.metricName ?? 'n'} ${o.metricValue ?? '—'})`)
          .join(' · '),
      },
    ];
  }
  return candidates;
}

/** Pre-ranking weight, used only to pick a group's root. */
const rawWeight = (c: Candidate): number =>
  c.impactSessions * c.confidence * SEVERITY_WEIGHT[c.severity];

// ------------------------------------------------------- stage 4 QUANTIFY ---

/**
 * Impact is always a COUNTED quantity of sessions or events. Money appears
 * only when the owner has given us a value per conversion; without one the
 * field stays null and the sentence stays in people, because a currency
 * figure the owner did not supply is an invented number.
 */
function quantify(c: Candidate, set: SignalSet): number | null {
  if (set.valuePerConversion == null || set.conversionRate == null) return null;
  if (c.severity === 'info' || c.impactSessions <= 0) return null;
  return Math.round(c.impactSessions * set.conversionRate * set.valuePerConversion);
}

/** Wording a class-C or class-H search finding may never use. `facts-search.md`
 *  is explicit that comprehension and hygiene items are not ranking levers, and
 *  the commonest way this lane lies is to say one of these anyway. */
const RANK_LEVER = /\b(rank(?:ing|s)?|position|SERP|outrank|visibility in search)\b/i;

/**
 * The claim guard. A finding classed C or H that words itself as a ranking
 * lever is a myth-register violation with a payload row attached, which is the
 * hardest kind to catch by reading. It is refused here rather than reviewed.
 */
export function guardClaim(c: Candidate): string | null {
  if (c.lane !== 'search') return null;
  if (c.claimClass !== 'C' && c.claimClass !== 'H') return null;
  const said = `${c.title} ${c.body} ${c.fix ?? ''}`;
  const hit = RANK_LEVER.exec(said);
  return hit
    ? `class ${c.claimClass} to-do worded as a ranking lever ("${hit[0]}"): ${c.refusalGuard ?? c.ruleId}`
    : null;
}

// ----------------------------------------------------------------- ranking ---

function score(raw: Candidate, set: SignalSet, cal: Calibration, mode: TiersMode, prior?: Prior): number {
  // #3: a ranking floor stands in for a measured 0 here, and only here.
  const c = !(raw.impactSessions > 0) && raw.rankFloor ? { ...raw, impactSessions: raw.rankFloor } : raw;
  // #4, TIERS ON: reach is the CONSERVATIVE EXCESS past the claim's baseline
  // times the volume it covers, over the site's total in the same unit
  // (strength.ts). A 22-view page no longer outranks a 5,000-view one, and the
  // tier has already said how sure we are, so there is no certainty term.
  if (mode === 'on') {
    const share = rankShare(c, testOf(c), judge(c, set).excess, set);
    return clamp(share, 0, 1) * 100 * weightOf(c, cal, prior);
  }
  // REACH IS A SHARE OF THE POPULATION THE FINDING WAS MEASURED OVER, not of
  // the site's session count. Dividing by sessions unconditionally mixed
  // units: the scroll finding's impact is a count of page VIEWS and was being
  // scored against a SESSION denominator, so its reach moved with the site's
  // pages-per-session rather than with anything about the finding. A
  // candidate that carries its own denominator is scored against it; only a
  // whole-site finding with no denominator of its own falls back to sessions.
  const base = c.denominator != null && c.denominator > 0 ? c.denominator : set.sessions;
  const share = base > 0 ? c.impactSessions / base : 0;
  // CERTAINTY IS NOT THE RATE. `confidence` on a rate finding is the Wilson
  // lower bound — a conservative estimate of the RATE — and using it as the
  // score's certainty term punishes a finding twice for being uncommon: the
  // 64-crashes-in-485-sessions row already scores 13% reach, and multiplying
  // that by a 0.105 "confidence" pushed a broken condition below two
  // four-click rage findings. How sure we are that a thing happened is a
  // function of HOW MANY TIMES WE SAW IT, which is what countConfidence
  // answers. The reported rate keeps the Wilson bound; only the ranking uses
  // the larger of the two.
  const certainty = Math.max(c.confidence, countConfidence(c.impactSessions));
  return clamp(share, 0, 1) * 100 * certainty * weightOf(c, cal, prior);
}

/** Everything in a score that is not reach or certainty. An early signal pays
 *  the same 0.3 a row under its lane's floor always has. */
function weightOf(c: Candidate, cal: Calibration, prior?: Prior): number {
  const ruleWeight = cal.stats[c.ruleId]?.weight ?? 1;
  // A condition that has been open for weeks is worth more attention than the
  // same condition seen for the first time — it is not going to fix itself.
  const persistence = prior ? 1 + Math.min(0.5, 0.1 * prior.weeksOpen) : 1;
  // Folded findings stay in the list and stop competing with their own root.
  const folded = c.foldedInto ? 0.35 : 1;
  // A row under its lane's own sample floor is directional language. It stays
  // in the list — dropping it would hide a real observation — but it cannot
  // outrank something the sample actually carries.
  const floorPenalty = c.belowFloor ? 0.3 : 1;
  // A lane whose instrument is on the known-broken register is reported as
  // broken and never optimized around, so it does not compete for the top of
  // the fix list either.
  const brokenLane = c.laneState === 'broken' ? 0.5 : 1;
  // #6: a page people read and then leave ranks lower, and says so.
  const demoted = c.demoted ? DEMOTED_WEIGHT : 1;
  return (
    SEVERITY_WEIGHT[c.severity] *
    clamp(ruleWeight, 0.25, 2) *
    EFFORT_WEIGHT[c.effort] *
    persistence *
    folded *
    floorPenalty *
    brokenLane *
    demoted
  );
}

// -------------------------------------------------------------------- run ---

export function runEngine({ set, calibration, priors, external, tiers, windows, pageTypes, rulesOff }: EngineInput): EngineOutput {
  const cal: Calibration = calibration ?? { stats: {}, floors: {} };
  const mode: TiersMode = tiers ?? 'on';
  const { fired, held: suppressed, setOf, mutedLevels, notCounted } = fireRules(set, cal, mode, windows, pageTypes, rulesOff);
  const setFor = (c: Candidate): SignalSet => setOf.get(c) ?? set;

  // An external candidate may not claim a stable key an internal rule already
  // produced in this run. The bridge refuses a colliding RULE id, but the
  // stable key is the join key for history, tickets and verdicts — two
  // findings sharing one is two rules writing to one row's history, and the
  // de-dupe below would silently keep whichever happened to weigh more.
  const internalKeys = new Set(fired.map((c) => c.stableKey));
  for (const c of external ?? []) {
    if (internalKeys.has(c.stableKey)) {
      suppressed.push({
        ruleId: c.ruleId,
        stableKey: c.stableKey,
        reason:
          `stable key "${c.stableKey}" is already this run's, from an internal rule — ` +
          `two to-dos on one key is two rules writing one row's history`,
        confidence: c.confidence,
        code: 'collision',
      });
      continue;
    }
    fired.push(c);
  }

  const { kept, dropped } = qualify(fired, cal, mode, setFor, new Set(external ?? []));
  suppressed.push(...dropped);

  // De-dupe on stable key: two rules may legitimately describe the same
  // condition (a dead CTA is also a dead click), and the owner must see it
  // once. The more severe, better-evidenced one wins.
  const byKey = new Map<string, Candidate>();
  for (const c of kept) {
    const seen = byKey.get(c.stableKey);
    if (!seen || rawWeight(c) > rawWeight(seen)) byKey.set(c.stableKey, c);
  }

  const diagnosed = diagnose([...byKey.values()]);

  const insights: Insight[] = diagnosed
    .map((c) => ({
      ...c,
      impactValue: quantify(c, setFor(c)),
      score: score(c, setFor(c), cal, mode, priors?.[c.stableKey]),
      windowDays: setFor(c).days,
      rank: 0,
    }))
    .sort((a, b) => b.score - a.score)
    .map((c, i) => ({ ...c, rank: i + 1 }));

  // A surface is ABSENT when it fired only unsayable candidates — every one of
  // them `absent` or `refused` — and nothing sayable survived. A surface that
  // produced any finding at all, or that has rules which simply did not fire,
  // is NOT absent: "no rule fired" means the conditions were not met, which is
  // a real all-clear. Only "the rule fired and said it had nothing to look at"
  // counts.
  const sayableSurfaces = new Set(insights.map((i) => i.surface));
  const absentSurfaces = [
    ...new Set(
      fired
        .filter((c) => c.laneState === 'absent' && !sayableSurfaces.has(c.surface))
        .map((c) => c.surface),
    ),
  ];

  return { insights, suppressed, absentSurfaces, mutedLevels, notCounted };
}

/** A surface's slice of the one list, still in global rank order. */
export function forSurface(insights: Insight[], surface: Surface): Insight[] {
  return insights.filter((i) => i.surface === surface);
}

/** Home shows the top of the whole list rather than its own rules' output —
 *  the owner's first screen should hold the worst thing on the site, wherever
 *  it lives. Folded findings are left out here; their root carries them. */
export function forHome(insights: Insight[], limit = 5): Insight[] {
  return insights.filter((i) => !i.foldedInto).slice(0, limit);
}
