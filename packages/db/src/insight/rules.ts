/**
 * The rule registry — stages 2, 4, 5 and 6 declared per rule.
 *
 * A rule is a pure function from one window's Signals to zero or more
 * Candidates. It may read only what its Signals carry, and every sentence it
 * writes has to be derivable from those numbers (`.claude/rules/voice.md`).
 *
 * FOUR THINGS EVERY RULE MUST SUPPLY, and the reason each one exists:
 *
 *   confidence      so a 2-of-3 win cannot outrank a 900-session leak
 *   impactSessions  a COUNTED quantity — sessions or events actually observed,
 *                   never a modelled "you could have earned". The moment the
 *                   engine estimates lost revenue it is inventing numbers.
 *   fix             one specific thing to do. "Add more content" is not a fix.
 *   prediction      the metric that should move, the direction, and when we
 *                   will look. A finding with no prediction cannot be verified
 *                   and therefore cannot teach the engine anything — so the
 *                   only rules without one are the informational ones.
 *
 * THRESHOLDS ARE NOT LITERALS. Each rule declares `defaults`, and stage 8
 * overrides them per workspace from that site's own distribution. `thr(name)`
 * is the only way to read one.
 */

import type { Candidate, Rule } from './types';
import { titleFor } from './titles';
import { resultsOf } from './rules-shared';
import { ACQUISITION_RULES } from './rules-acquisition';
import { BEHAVIOR_RULES } from './rules-behavior';
import { HEATMAP_RULES } from './rules-heatmaps';
import { FUNNEL_RULES } from './rules-funnels';
import { PATH_RULES } from './rules-paths';
import { HEALTH_RULES } from './rules-health';
import { SEO_RULES } from './rules-seo';
import { SOURCE_RULES } from './rules-sources';

export type { Rule };
export { isBenignError } from './rules-shared';

/** The registry. Order is irrelevant — ranking happens in engine.ts.
 *
 *  The rules themselves live one file per surface family; this file is the
 *  registry and nothing else, so that `RULES` and `COVERED_SURFACES` keep the
 *  single import path every consumer already uses (`packages/db/src/index.ts`
 *  re-exports it). `InsightsCard.jsx` used to read `COVERED_SURFACES` to say
 *  "the weekly review does not cover this page yet" above a surface; the card
 *  is one consolidated page now and prints no such line, so the set is a
 *  registry invariant with no UI reader left. */
export const RULES: Rule[] = [
  ...ACQUISITION_RULES,
  ...BEHAVIOR_RULES,
  ...HEATMAP_RULES,
  ...FUNNEL_RULES,
  ...PATH_RULES,
  ...HEALTH_RULES,
  ...SEO_RULES,
  ...SOURCE_RULES,
].map(titled);

/**
 * CVL-388 What to do rework: a rule's title comes from titles.ts — the owner's words, built from the facts the finding
 * stores — so the weekly run and the post-deploy re-render write the same sentence. A rule titles.ts does not list, or
 * whose facts are missing, keeps the title it wrote.
 */
function titled(rule: Rule): Rule {
  return {
    ...rule,
    fire: (set, thr) => rule.fire(set, thr).map((c: Candidate) => {
      const title = titleFor(c.ruleId, {
        subject: c.subject, stableKey: c.stableKey, evidence: c.evidence ?? [], metricValue: c.metricValue ?? null,
        denominator: c.denominator ?? null, words: resultsOf(set),
      });
      return title ? { ...c, title } : c;
    }),
  };
}

/**
 * The surfaces the weekly review actually has rules for.
 *
 * Derived from RULES rather than hand-listed, so a surface cannot silently
 * fall out of coverage when its last rule is removed. A page with no rules
 * produced "Nothing on this page needs your attention", in win-green, above
 * whatever was actually wrong on it. Absence of a rule is not absence of a
 * problem, and the card says which one it means.
 *
 * `seo` was the standing example of that gap and is now covered by
 * `rules-seo.ts`. The remaining uncovered surfaces are the ones with no rule
 * yet, not ones judged clean.
 */
export const COVERED_SURFACES: ReadonlySet<string> = new Set(RULES.map((rule) => rule.surface));
