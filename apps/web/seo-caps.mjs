/**
 * THE PLAN CAPS ON INPUTS, IN PLAIN JAVASCRIPT (S20 / S33).
 *
 * The rule lives in `packages/db/src/seo-cycle.ts` and `plans.ts`. This is the
 * same rule where the SEO service can reach it: `seo-actions.mjs` is plain ESM
 * that Node runs directly and cannot import a `.ts` file — the same boundary
 * `internals/evidence.js` and `page-brief.js` document.
 *
 * `apps/web/tests/seo-caps-parity.test.ts` PINS THE TWO TO THE SAME ANSWER
 * over a table of inputs, so a change to one that the other does not follow
 * turns red rather than drifting quietly. Without that test this file is the
 * second opinion the whole design is written against.
 *
 * WHY THE ENFORCEMENT HAS TO BE HERE AND NOT ON THE FORM. A check that lives
 * only in the screen collecting the keywords is not a cap, it is a suggestion
 * every other caller ignores — and `set-rank-targets` is reachable by anything
 * holding a session. A review caught the first version of this enforcing in
 * `setRankTargets`, which has no production caller at all.
 *
 * EVERY CAP IS NULL TODAY, so nothing here refuses anybody: `PLANS` states no
 * number for keywords, Markets, rivals or weekly drafts, and a missing number
 * must never be read as either "unlimited" or "zero".
 */

/** The four inputs a plan can bound, and the words the sentence uses. */
const CAP_NOUN = {
  keywords: ['search', 'searches'],
  markets: ['country', 'countries'],
  rivals: ['rival', 'rivals'],
  weeklyDrafts: ['fix a week', 'fixes a week'],
};

/**
 * The caps for a tier. `null` on every one of the four, on every tier, because
 * no decided document states a number — see the long note in `plans.ts`.
 *
 * @param {string|null} plan the tier on file, or null when nobody has said
 */
export function seoCaps(plan) {
  void plan;
  return { keywords: null, markets: null, rivals: null, weeklyDrafts: null };
}

/**
 * Whether `wouldBe` of something breaches its cap, and the sentence if it does.
 *
 * `null` IS THE ANSWER IN TWO DIFFERENT CASES and both are fine: the cap has
 * room, or nobody has set one. Neither is a refusal, and the second must never
 * become one — every cap is null today, so a surface that refused on a missing
 * number would lock every owner out of every input at once.
 *
 * @returns {{kind: string, cap: number, used: number, line: string}|null}
 */
export function capRefusal(kind, wouldBe, cap) {
  if (cap == null || wouldBe <= cap) return null;
  const [one, many] = CAP_NOUN[kind] ?? ['item', 'items'];
  return {
    kind,
    cap,
    used: wouldBe,
    line: `Your plan covers ${cap.toLocaleString()} ${cap === 1 ? one : many}. You asked for ${wouldBe.toLocaleString()}.`,
  };
}
