/**
 * Firing the rules — the step before stage 2. Split out of `engine.ts`
 * (2026-10-12) when Task 8 (#4/#5) gave it a window per claim type and a muted
 * rule that can still speak at twice the level it was muted at.
 */

import type { Calibration, Candidate, Rule, SignalSet } from './types';
import { RULES } from './rules';
import { setFor, type TiersMode } from './strength';
import type { Held } from './engine';
import { applyExpectedExits } from './expected-exit';
import type { PageTypeLookup } from './type-gate';
import { pagePathKey } from '../page-types/path-key';

/**
 * Stamp the operator contract onto a candidate from the rule that produced it.
 *
 * The rule declares its lane, its evidence class, its claim class and the myth
 * it must not become, once. Every candidate it emits inherits them, so a new
 * rule cannot forget to label itself — the type system asks the rule, not the
 * twenty candidate literals inside it. A candidate that already set a field
 * keeps it: one rule may legitimately emit a measured row and a modelled one.
 */
function stamp(c: Candidate, rule: Rule): Candidate {
  return {
    ...c,
    lane: c.lane ?? rule.lane,
    evidenceClass: c.evidenceClass ?? rule.evidenceClass,
    claimClass: c.claimClass ?? rule.claimClass,
    refusalGuard: c.refusalGuard ?? rule.refusalGuard,
    laneState: c.laneState ?? 'ok',
  };
}

/** Thresholds for one rule: the learned overrides first, its own defaults
 *  behind them. A rule can never read a number from anywhere else. */
function thresholdsFor(ruleId: string, defaults: Record<string, number>, cal: Calibration) {
  const learned = cal.stats[ruleId]?.thresholds ?? {};
  return (name: string): number => {
    const v = learned[name];
    // A rule asking for a threshold it never declared is a bug in the rule,
    // not a number to invent — Infinity makes it fire on nothing and shows up.
    return typeof v === 'number' && Number.isFinite(v) ? v : (defaults[name] ?? Number.POSITIVE_INFINITY);
  };
}

export interface Fired {
  fired: Candidate[];
  held: Held[];
  /** The window each candidate was measured over. */
  setOf: Map<Candidate, SignalSet>;
  mutedLevels: Record<string, number>;
  /** PT13: Needs-you pages (store path keys, sorted, distinct) an exit finding still standing after
   *  the mute was on, left out of type judgement. */
  notCounted: string[];
}

/** A switched-off rule's held reason, stored on the run (suppressed_detail); the after-crawl check reads it back. */
export const RULES_OFF_REASON = 'switched off (INSIGHT_RULES_OFF)';

/** How much louder than its muted level a finding must be to be said anyway. */
const UNMUTE_FACTOR = 2;

export function fireRules(
  set: SignalSet,
  cal: Calibration,
  mode: TiersMode,
  windows?: { level?: SignalSet; change?: SignalSet },
  /** PT13: the workspace's page types, read once for the run; every window's rules see them. */
  pageTypes?: PageTypeLookup,
  /** CVL-530: the rules switched off for this run; absent, INSIGHT_RULES_OFF. */
  rulesOff?: readonly string[],
): Fired {
  const fired: Candidate[] = [];
  const held: Held[] = [];
  const setOf = new Map<Candidate, SignalSet>();
  const mutedLevels: Record<string, number> = {};
  const notCounted = new Set<string>();

  // CVL-388 S14 ("Back: rule flags off"): INSIGHT_RULES_OFF names rules switched off for this run, held as muted.
  const off = new Set(rulesOff ?? (process.env.INSIGHT_RULES_OFF ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  for (const rule of RULES) {
    if (off.has(rule.id)) {
      held.push({
        ruleId: rule.id,
        stableKey: `${rule.id}:*`,
        reason: RULES_OFF_REASON,
        confidence: 0,
        code: 'muted',
        surface: rule.surface,
      });
      continue;
    }
    const stats = cal.stats[rule.id];
    if (stats?.muted && mode !== 'on') {
      held.push({
        ruleId: rule.id,
        stableKey: `${rule.id}:*`,
        reason: stats.mutedReason ?? 'muted by the learning stage',
        confidence: 0,
        code: 'muted',
        surface: rule.surface,
      });
      continue;
    }
    const windowSet = mode === 'on' ? setFor(rule, set, windows) : set;
    const ruleSet = pageTypes ? { ...windowSet, pageTypes } : windowSet;
    let produced: Candidate[] = [];
    try {
      produced = rule.fire(ruleSet, thresholdsFor(rule.id, rule.defaults, cal)).map((c) => stamp(c, rule));
    } catch (err) {
      // A rule that throws must cost its own findings and nothing else. The
      // alternative — one bad payload shape blanking the whole card — is how
      // an owner learns the page is unreliable. #5: its open findings stay
      // open, marked "not rechecked this week" (persist.ts).
      held.push({
        ruleId: rule.id,
        stableKey: `${rule.id}:*`,
        reason: `rule threw: ${(err as Error).message}`,
        confidence: 0,
        code: 'failed',
        surface: rule.surface,
      });
      continue;
    }
    // #3/#6: a candidate that is a reason to count rather than a finding to
    // list (an expected exit, a crawled page that looks deliberate) is held
    // with its page, before muting: hiding it is not the owner's mute.
    const unsorted = new Set<string>();
    produced = applyExpectedExits(rule.id, produced, ruleSet, ruleSet.pageTypes, unsorted).filter((c) => {
      if (!c.hold) return true;
      held.push({
        ruleId: c.ruleId,
        stableKey: c.stableKey,
        reason: c.hold.reason,
        confidence: c.confidence,
        code: c.hold.code,
        surface: c.surface,
        page: c.hold.page,
        ...(c.hold.platform ? { platform: true } : {}),
      });
      return false;
    });
    if (stats?.muted) {
      // #5, tiers on: a muted rule is still measured, so each finding it holds
      // back is counted (and can be unmuted), and one at twice the level it
      // was muted at is said anyway. The first muted run records that level.
      const level = stats.mutedLevel ?? null;
      if (level == null && produced.length > 0) {
        mutedLevels[rule.id] = Math.max(...produced.map((c) => c.impactSessions));
      }
      produced = produced.filter((c) => {
        const loud = level != null && level > 0 && c.impactSessions >= UNMUTE_FACTOR * level;
        if (loud) {
          c.evidence = [...c.evidence, { name: 'Muted, and back', value: `at least twice the level it was muted at (${level})` }];
          return true;
        }
        held.push({
          ruleId: c.ruleId,
          stableKey: c.stableKey,
          reason: stats.mutedReason ?? 'muted by the learning stage',
          confidence: c.confidence,
          code: 'muted',
          surface: c.surface,
        });
        return false;
      });
    }
    // PT13: a Needs-you page counts only while its finding still stands — not one the mute held.
    for (const c of produced) if (c.subjectKind === 'page' && unsorted.has(c.subject)) notCounted.add(pagePathKey(c.subject));
    for (const c of produced) setOf.set(c, ruleSet);
    fired.push(...produced);
  }
  return { fired, held, setOf, mutedLevels, notCounted: [...notCounted].sort() };
}
