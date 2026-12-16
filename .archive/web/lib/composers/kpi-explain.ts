import type { KpiTotals } from '@convertlyft/db';
import type { ReportScope } from '../report-scope';

/**
 * CVL-187 / S16 — the methodology behind one figure on the KPI header.
 *
 * "How is conversion defined here?" is the second question every human asks,
 * and a model that guesses the answer turns a correct number into a wrong one.
 * A rate over sessions explained as "of visitors" is worse than no explanation
 * at all, because it reads as authoritative.
 *
 * THE POPULATIONS ARE NOT DESCRIBED, THEY ARE READ. `denominator`, `numerator`
 * and `row_count` name a field of `KpiTotals` — the single row `kpiTotals`
 * returns and `composeKpi` computes every figure from — and the value is taken
 * from that row for the SAME scope. There is no arithmetic here and no second
 * query shape: if the composer's denominator changes, this changes with it,
 * because both read the same field of the same result.
 *
 * WHAT IS NECESSARILY A SECOND COPY, stated rather than hidden: `definition`
 * and `withheld_when` are prose. SQL cannot be turned into an English sentence,
 * so these two are written beside the field names they describe and are the
 * one thing here that can drift from the query. `294-explain-figure` pins what
 * can be pinned — that every figure the composer emits has an entry, and that
 * the populations match the figures `cvl_kpi` returned for the same window.
 *
 * IT RETURNS NO FIGURE VALUE, DELIBERATELY. `cvl_kpi` is the tool that returns
 * figures, it writes the receipt that records them (CVL-179), and a second tool
 * answering with the same number through a different code path is exactly the
 * duplication CVL-181's composer extraction exists to prevent. This answers
 * *how*, and the caller already holds the *what*.
 */

export interface FigureExplanation {
  figure: string;
  /** Static methodology — present only under `verbose: true` (backlog 13). */
  definition?: string;
  /** null when the figure is a count rather than a ratio — saying a count has
   *  a denominator would be inventing a methodology. */
  denominator: { name: string; value: number } | null;
  numerator: { name: string; value: number } | null;
  /** The population the figure was computed over. */
  row_count: number | null;
  /** Why `row_count` is null, when it is. Never a zero standing in for it.
   *  Static, so present only under `verbose: true`. */
  row_count_note?: string | null;
  /**
   * The condition under which this figure is withheld rather than shown —
   * the criterion's "data floor", under a different key on purpose.
   *
   * `data_floor` IS ALREADY TAKEN, by a real column with a real value:
   * `packages/db/src/seo.ts:57` returns `data_floor: string` — the first
   * fully-populated day, `YYYY-MM-DD` — and `/api/reports/paths` shows it to
   * owners. Reusing the key for a prose sentence would let one workspace
   * answer `data_floor: "2026-03-04"` on one endpoint and `data_floor: "None.
   * Zero sessions is a measured zero."` on another.
   */
  withheld_when?: string;
}

/**
 * The envelope. `window`, `filters` and `attribution_since` are properties of
 * the QUERY, not of any one figure, so they are stated once — repeating them
 * per figure would invite a reader to think two figures could carry different
 * ones.
 */
export interface KpiExplanation {
  evidence: 'measured';
  window: { from: string | null; to: string; data_complete_through: string; time_zone: 'UTC' };
  filters: ReportScope['filters'];
  /** When session-level UTM attribution went live — the same key and value
   *  `cvl_kpi` publishes (backlog 108; this was `attribution_epoch`). `null`
   *  when the migration tracker has no row for it, which is a different claim
   *  from "there is no epoch". */
  attribution_since: string | null;
  figures: FigureExplanation[];
  /** Present when the methodology was left out: how to ask for it. */
  methodology?: string;
}

interface FigureMethod {
  definition: string;
  withheld_when: string;
  denominator: keyof KpiTotals | null;
  numerator: keyof KpiTotals | null;
  row_count: keyof KpiTotals | null;
  row_count_note: string | null;
}

/**
 * One entry per figure `composeKpi` emits, keyed by the name it appears under
 * in the `cvl_kpi` payload (`health`'s two figures by their own leaf names).
 * `294` fails when the composer emits a figure this map has no entry for, so a
 * new figure cannot ship unexplained.
 */
export const KPI_FIGURES: Record<string, FigureMethod> = {
  visitors: {
    definition:
      'Distinct visitor ids with at least one visit that started inside the window, after the source and campaign filters (matched on the visit’s entry campaign tags). Likely bots are left out, as on Home.',
    withheld_when:
      'A count is its own sample, so no minimum applies: a window with no events reports 0 visitors and that zero is measured, not withheld. Under a source or campaign filter reaching back past attribution, the window is counted from the attribution start instead (window.requested_from keeps what was asked), because earlier days would be undercounted.',
    denominator: null,
    numerator: null,
    row_count: 'visitors',
    row_count_note: null,
  },
  sessions: {
    definition:
      'Visits that started inside the window, after the source and campaign filters: sessions with a page view or other foreground activity, likely bots left out, the same visits Home counts. This is the population every rate on this header is drawn from.',
    withheld_when:
      'A count is its own sample, so no minimum applies and zero sessions is a measured zero. Under a source or campaign filter reaching back past attribution, the window starts at attribution instead.',
    denominator: null,
    numerator: null,
    row_count: 'sessions',
    row_count_note: null,
  },
  converted_sessions: {
    definition:
      'Visits (as counted for sessions) that reached the funnel Purchase stage. This is the conversion numerator, published in its own right so a caller checking a rate does not have to recover the count from a rounded percentage.',
    withheld_when:
      'A count is its own sample, so no minimum applies: a window with no converted sessions reports 0 and that zero is measured. The RATE built from it is withheld below the minimum sample; the count is not. Withheld as `unmapped` when nothing maps to the Purchase stage, and as `never_stamped` when something does and no event has ever landed on it.',
    denominator: null,
    numerator: null,
    row_count: 'converted_sessions',
    row_count_note: null,
  },
  conversion: {
    definition:
      "Visits that reached the workspace's Purchase funnel stage, divided by the visits in the window.",
    withheld_when:
      'Withheld under four states, and the `value` key is left out entirely rather than nulled under any of them: `unmapped` when the workspace maps no event key to a Purchase stage, `never_stamped` when one is mapped and no event has ever landed on it, `absent` when the window holds zero sessions, and `sub_threshold` when sessions are below the minimum sample (min_sample on the response: 30, or the workspace’s own higher setting). None of the four is ever rendered as 0%.',
    denominator: 'sessions',
    numerator: 'converted_sessions',
    row_count: 'sessions',
    row_count_note: null,
  },
  revenue: {
    definition:
      'Purchase-stage event amounts summed per currency, largest first. Never summed across currencies — this phase applies no FX conversion.',
    withheld_when:
      'Only events carrying BOTH a numeric amount and a currency count. Purchases without one leave state `no_amount`, which is a different answer from revenue of 0, and no purchases at all leave `absent`. No minimum sample applies to a sum.',
    denominator: null,
    numerator: null,
    row_count: null,
    // CVL-300: the sentence used to end "…: the demo workspace has six
    // purchase events and zero revenue rows." Those two counts are real about
    // a DIFFERENT workspace, this string is a constant, and `cvl_explain` is
    // quoted to an owner — so every caller was handed somebody else's data
    // inside an explanation of their own. The reasoning is the useful part and
    // it survives; the illustration was the whole defect.
    row_count_note:
      'The figure comes from a SECOND query (revenueByCurrency), whose rows must carry both a numeric revenue and a non-null currency — a strictly narrower population than the purchase_events count the KPI query returns. Reporting that count here would name events that produced no revenue at all.',
  },
  engaged_time: {
    definition:
      "The median across sessions of each session's greatest reported engaged_ms, matching how the tracker maintains that column at ingest.",
    withheld_when:
      'Withheld as `absent` only when no session in the window reported engaged_ms at all. NO minimum sample is applied, and unlike the other rates that is a limit rather than a choice: the KPI query returns this median without the count of readings behind it, so there is no denominator to compare to min_sample. Using the session count as a proxy would apply a floor to a sample it does not describe.',
    denominator: null,
    numerator: null,
    row_count: null,
    row_count_note:
      'The median runs over sessions that reported engaged_ms, and that count is not one of the numbers the KPI query returns. Reporting the session total here would name a population this figure was not computed over.',
  },
  crash_free_rate: {
    definition:
      '1 minus (visits with an uncaught error / visits in the window).',
    withheld_when:
      'Withheld as `absent` when the window holds zero sessions, and as `sub_threshold` when sessions are below the minimum sample — the same denominator and the same floor as conversion, because it is the same population. The population is sessions, so a server-path error belonging to no session is invisible to this rate: it is why the header picks which health figure to SHOW on errored sessions rather than on an error count.',
    denominator: 'sessions',
    numerator: 'errored_sessions',
    row_count: 'sessions',
    row_count_note: null,
  },
  lcp_p75_ms: {
    definition:
      'The 75th percentile of LCP samples in the window, using the same sample predicate and cast as the Performance section, so the two can never disagree.',
    withheld_when:
      'Withheld as `absent` at zero samples and as `sub_threshold` below the minimum sample. The denominator here is READINGS, not sessions: a p75 is a position in a sorted list of LCP samples, so a busy day carrying two readings is refused while its session count is large. Earlier, the percentile shipped over however many samples existed, and a p75 over three samples is a real number about almost nothing.',
    denominator: null,
    numerator: null,
    row_count: 'lcp_samples',
    row_count_note: null,
  },
};

function population(totals: KpiTotals, field: keyof KpiTotals | null): { name: string; value: number } | null {
  if (field === null) return null;
  const value = totals[field];
  // Every field named by this map is a count. A nullable field (the median,
  // the p75) is a FIGURE, and a figure is not a population — `cvl_kpi` is the
  // tool that returns those.
  return typeof value === 'number' ? { name: field, value } : null;
}

function one(figure: string, method: FigureMethod, totals: KpiTotals, verbose: boolean, named: boolean): FigureExplanation {
  const rowCount = population(totals, method.row_count);
  return {
    figure,
    denominator: population(totals, method.denominator),
    numerator: population(totals, method.numerator),
    row_count: rowCount ? rowCount.value : null,
    // BACKLOG 13 — the prose is the same on every call for every workspace, so
    // it travels only when asked for. The populations above are the answer.
    // Blind eval 2026-10-13: a figure asked for BY NAME is that question, so its
    // one-line definition comes with it; the rest of the prose stays verbose-only.
    ...(verbose
      ? { definition: method.definition, row_count_note: method.row_count_note, withheld_when: method.withheld_when }
      : named
        ? { definition: method.definition }
        : {}),
  };
}

/**
 * `figure` NARROWS the answer, it does not gate it.
 *
 * An earlier shape made it required, so a caller who did not already know the
 * figure names could not ask what they were — which is the same wall this tool
 * exists to remove. Asking for the whole header is a legitimate first question
 * and the reply is seven short entries; asking for one is the same reply,
 * filtered. One shape either way, so a client never parses two.
 */
export function explainKpi(
  totals: KpiTotals,
  scope: ReportScope,
  attributionSince: string | null,
  figure?: string,
  verbose = false,
): KpiExplanation {
  const wanted = figure === undefined ? Object.keys(KPI_FIGURES) : [figure];
  return {
    evidence: 'measured',
    window: {
      from: scope.window.from,
      to: scope.window.to,
      data_complete_through: scope.window.data_complete_through,
      time_zone: 'UTC',
    },
    filters: scope.filters,
    attribution_since: attributionSince,
    figures: wanted.map((name) => {
      const method = KPI_FIGURES[name];
      if (!method) throw new Error(`unknown figure: ${name}`);
      return one(name, method, totals, verbose, figure !== undefined);
    }),
    ...(verbose ? {} : { methodology: 'Each figure’s definition, when it is withheld, and why a row count is missing: pass verbose: true.' }),
  };
}
