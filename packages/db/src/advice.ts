import { wholeRateText } from './rate-text';
/**
 * RECOMMENDATIONS — the orchestrator's second kind of output (D17, §7.3).
 *
 * A RECOMMENDATION IS NOT AN EXPERIMENT, and the distinction is the whole
 * reason this file exists separately from `experiment-power.ts`. An experiment
 * is a claim we will MEASURE, and the power pre-flight governs it absolutely. A
 * recommendation is established practice applied to a measured observation; it
 * claims no effect size, so power has nothing to say about it.
 *
 * §7.3 as first written let the pre-flight gate both, and the owner's example
 * is exactly what that would have suppressed: a call-to-action sitting at 70%
 * scroll depth "is irrational, that is a NO BRAINER to bring up on average
 * [removed when published: a note that named a real site or a private business detail]
 * the orchestrator would have been mute about the most obviously useful advice
 * it had. Suppressing that is not rigour, it is a bug.
 *
 * THE OBSERVATION IS MEASURED; THE ADVICE IS JUDGMENT, and they are labelled
 * differently in the same breath (voice.md). Every number below comes from a
 * row: click depth from `heatmap_points`, reach from `scroll` events. Nothing
 * here estimates, models or rounds a number into an argument.
 *
 * IT REFUSES ON THIN DATA rather than advising from it. A "median depth" over
 * nine clicks is not a fact about the page, and a product that says otherwise
 * on a live client site is the failure `voice.md` exists to prevent.
 */

/** One page's busiest click target, and how far people actually scroll it. */
export interface FoldReading {
  readonly path: string;
  /** What a person would recognise — page copy the site published. */
  readonly element: string;
  readonly clicks: number;
  /** Median page depth of those clicks, 0–100. */
  readonly depthPct: number;
  /** Visitors with any scroll reading on this path. */
  readonly visitors: number;
  /** How many of them ever reached `depthPct`. */
  readonly reached: number;
}

export interface Recommendation {
  readonly kind: 'cta_below_fold';
  readonly path: string;
  /** What the rows say. Every numeral in it is in the reading above. */
  readonly observation: string;
  /** What established practice says about it. No numeral belongs here. */
  readonly advice: string;
}

/**
 * BELOW THE FOLD ENOUGH TO MATTER. Not 50%: half the page is where a great many
 * perfectly reasonable actions live, and a product that calls every one of them
 * a mistake is one an owner learns to ignore.
 */
const DEEP_ENOUGH = 60;

/** And only when most people never get there. A deep action that everybody
 *  reaches is not a problem, it is a long page that works. */
const SEEN_BY_MOST = 0.5;

/** Below these the numbers are not a fact about the page. The same instinct the
 *  readings obey when they withhold a median drawn from four samples. */
const MIN_CLICKS = 20;
const MIN_VISITORS = 30;

/**
 * The recommendations these readings support, and no others.
 *
 * PURE, like `watch-rules.ts` and for the same reason: what this product is
 * willing to advise can then be read and tested without a database.
 */
export function recommend(readings: readonly FoldReading[]): Recommendation[] {
  const out: Recommendation[] = [];
  for (const r of readings) {
    if (r.clicks < MIN_CLICKS || r.visitors < MIN_VISITORS) continue;
    if (r.depthPct < DEEP_ENOUGH) continue;
    const share = r.reached / r.visitors;
    if (share >= SEEN_BY_MOST) continue;
    out.push({
      kind: 'cta_below_fold',
      path: r.path,
      observation:
        `On ${r.path}, the most-clicked thing on the page — “${r.element}” — sits at ` +
        `${r.depthPct}% page depth, and ${wholeRateText(share)} of ${r.visitors} visitors ever scroll that far.`,
      // NO NUMERAL IN THE ADVICE. The observation carries the measurement; this
      // half is judgment and is labelled as judgment, so an owner can tell
      // which part of the sentence we can defend with a query.
      advice:
        'An action below the fold is only seen by people who had already decided to keep reading. ' +
        'Established practice is to put the primary action where the page opens, and leave the ' +
        'longer explanation underneath it for the people who want it.',
    });
  }
  return out;
}

/** The lines a page or an assistant shows, in one place, so the dashboard and
 *  the chat cannot phrase the same finding two ways. */
export const ADVICE_LIMIT =
  'This is judgment from established practice, not a measured effect on your site. ' +
  'To know what it is worth here, it has to become a test — and a test has to be able to conclude.';
