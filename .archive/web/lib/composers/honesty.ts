/**
 * CVL-184 — the honesty envelope every figure this API publishes wears.
 *
 * THE WRONG NUMBERS A MODEL PRODUCES COME FROM ARITHMETIC WE DECLINE TO DO.
 * A figure shipped as a bare number leaves the consumer three jobs: decide
 * whether it exists, pair it with the previous window, and compute the change.
 * Every one of those is a place to be confidently wrong, and CVL-171's panel
 * review found all three live — the KPI door returned `previous` as a separate
 * block nobody joined, and `sufficient_data` and `attribution_since` had no
 * slot at all, so "measured but under threshold" and "counts that straddle the
 * attribution epoch" both rendered as plain numbers.
 *
 * `value` IS OMITTED, NOT NULL, WHENEVER `state !== 'ok'`. This is the whole
 * mechanism and it is deliberate: `null` survives `?? 0`, `|| 0` and
 * `Number(x)` and prints as a zero somebody then believes. A missing key
 * throws. The union below encodes that in the type as well as at runtime, so a
 * caller cannot read `.value` off a figure it has not narrowed.
 *
 * THE VOCABULARY IS CLOSED. Seven state enums already shipped across this
 * codebase's routes and forwarding them raw hands a consumer an open enum from
 * a vendor — which is exactly where a model guesses "probably zero". These six
 * words are the whole set, and a figure that needs a seventh is a change to
 * this file, reviewed, not a string invented at a call site.
 *
 * NOTHING HERE INVENTS A THRESHOLD. `sub_threshold` reads the workspace's own
 * `leak_min_sample` (`db.getLeakMinSample`, default 30) — the same number the
 * funnel report has always used to decide whether a stage drop is reportable.
 * `partial_before_epoch` reads `db.attributionSince()`, the applied_at of the
 * migration that turned session UTM attribution on. Both are facts already in
 * the database; neither is a number this file chose.
 */

/**
 * Why a figure is not a plain number.
 *
 * - `ok` — measured, above the floor, and comparable. The only state carrying
 *   a `value`.
 * - `unmapped` — the workspace maps no event to this figure's definition, so
 *   there is nothing to measure. Not zero.
 * - `absent` — the figure is defined but nothing in range produced it.
 * - `no_amount` — the events happened and none carried the field the figure
 *   needs. Distinct from `absent` because the fix is different.
 * - `sub_threshold` — measured, but over a denominator below the workspace's
 *   minimum sample. A rate over four sessions renders identically to a rate
 *   over four thousand, which is the whole problem.
 * - `partial_before_epoch` — the window reaches back before session UTM
 *   attribution existed while a source or campaign filter is applied, so the
 *   count is undercounted by design. Forward-only; there is no backfill.
 * - `never_stamped` — something IS mapped to the figure's definition, and no
 *   event has ever landed on it, in any window (MCP/API backlog 44). A rate of
 *   0.00% there would be a measurement of a stage nothing reaches; this says
 *   the tag or the mapping needs looking at instead.
 */
export type FigureState =
  | 'ok'
  | 'unmapped'
  | 'absent'
  | 'no_amount'
  | 'sub_threshold'
  | 'partial_before_epoch'
  | 'never_stamped'
  /** CVL-388 S6-1: the figure could not be read in its time box; every other figure is complete. */
  | 'unavailable';

/**
 * The change against the previous window, rendered.
 *
 * `direction` is for the consumer that draws an arrow; `display` is for the one
 * that writes a sentence. Neither has to divide, which is the point — the KPI
 * header's own `countDelta`/`pointDelta`/`durationDelta` were three
 * client-side implementations of this and the MCP door had none.
 */
export interface FigureDelta {
  /** `flat` when the change rounds to nothing at the precision `display`
   *  prints (backlog 45) — an arrow on "0% vs prior" is a claim of movement. */
  direction: 'up' | 'down' | 'flat';
  /** e.g. `9% vs prior`, `1.2 pt vs prior`, `4s vs prior`. */
  display: string;
}

/** Why there is no comparison, when there is none. Always said, never implied by absence. */
export type ComparisonReason =
  /** The range is open-ended, so there is no equally-long range before it. */
  | 'no_previous_window'
  /** There is a previous window and the figure did not exist in it. */
  | 'previous_absent'
  /** Historic: the previous value was zero. Since backlog 46 a zero previous
   *  carries `previous: 0` and a delta like any other, so this is not emitted;
   *  it stays in the union for receipts written before. */
  | 'previous_zero'
  /** The previous window starts before this workspace existed, so it is not
   *  an equally-long range of the same site (backlog 48). */
  | 'previous_predates_workspace'
  /** Under a source or campaign filter, the previous window lies before
   *  attribution began, so its counts are undercounted (backlog 48). */
  | 'previous_predates_attribution'
  /** CVL-1035 (Q95): the previous window, or this figure's part of it, could not be read in time on a site this
   *  busy, so there is nothing to compare with; the figure itself is complete. */
  | 'previous_unread'
  /**
   * Both windows have the figure and the two are not one comparison.
   *
   * Revenue is the case this exists for: currencies are never summed, so
   * "revenue is up 9%" over a two-currency range has no defined meaning, and
   * picking the largest or converting at some rate would invent the number
   * this whole layer refuses to invent.
   */
  | 'not_comparable';

interface FigureBase {
  /** A sentence a consumer can paste. Present in every state, including `ok`. */
  display: string;
  /* [removed when published: a note that named a real site or a private business detail] */
  estimated?: true;
}

export type Figure<T> =
  | (FigureBase & {
      state: 'ok';
      value: T;
      previous?: T;
      delta?: FigureDelta;
      /** Present exactly when `previous` and `delta` are not. */
      comparison_reason?: ComparisonReason;
    })
  | (FigureBase & {
      state: Exclude<FigureState, 'ok'>;
      /** Why the value is absent, in the same words an owner would be given. */
      reason: string;
    });

/** A figure that has no value, with the sentence that says why. */
export function absentFigure<T>(state: Exclude<FigureState, 'ok'>, reason: string): Figure<T> {
  // `display` and `reason` are the same sentence here on purpose: a consumer
  // that only ever reads `display` gets the truth, and one that branches on
  // `state` gets it too. Two different sentences would be two answers.
  return { state, reason, display: reason };
}

/**
 * A measured figure, with its comparison worked out here rather than there.
 *
 * `render` turns the value into the string a person reads. `delta` is supplied
 * by the caller because a count, a rate and a duration compare differently —
 * percent, percentage points and seconds — and folding all three into one
 * function would be a switch on a unit this module does not know.
 */
export function okFigure<T>(
  value: T,
  render: (value: T) => string,
  comparison: { previous: T; delta: FigureDelta } | { reason: ComparisonReason },
): Figure<T> {
  // `display` is the FIGURE, never the figure plus its change. The two are
  // separate strings because a dashboard draws them in separate elements with
  // an arrow between, and a consumer that wants one sentence concatenates two
  // provided strings — which is copying, not arithmetic. Folding them here
  // would force the dashboard to parse a sentence back apart.
  const display = render(value);
  if ('reason' in comparison) return { state: 'ok', value, display, comparison_reason: comparison.reason };
  return { state: 'ok', value, display, previous: comparison.previous, delta: comparison.delta };
}

/**
 * Relative change, for counts and money. Percent of the previous value.
 *
 * A previous of zero has no relative change — `(n - 0) / 0` is infinite. It
 * still carries `previous: 0` and a delta (backlog 46: one shape whenever a
 * previous number exists): flat when the current is zero too, otherwise up,
 * with the display saying it rose from none rather than by a percentage.
 */
export function countComparison(
  current: number,
  previous: number | null | undefined,
): { previous: number; delta: FigureDelta } | { reason: ComparisonReason } {
  if (previous === null || previous === undefined) return { reason: 'previous_absent' };
  if (previous === 0) {
    return current === 0
      ? { previous, delta: { direction: 'flat', display: 'level with prior' } }
      : { previous, delta: { direction: current > 0 ? 'up' : 'down', display: 'from none in the prior window' } };
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  return {
    previous,
    delta:
      pct === 0
        ? { direction: 'flat', display: 'level with prior' }
        : { direction: pct > 0 ? 'up' : 'down', display: `${Math.abs(pct)}% vs prior` },
  };
}

/**
 * Rate change, in percentage POINTS — never as a percent of a percent.
 *
 * 2% to 3% is one point, not fifty percent. Both sentences are defensible in
 * isolation and only one of them is what a reader assumes, which is why this
 * has always been a separate function from the count one.
 */
export function rateComparison(
  current: number,
  previous: number | null | undefined,
): { previous: number; delta: FigureDelta } | { reason: ComparisonReason } {
  if (previous === null || previous === undefined) return { reason: 'previous_absent' };
  const points = Math.round((current - previous) * 1000) / 10;
  return {
    previous,
    delta:
      points === 0
        ? { direction: 'flat', display: 'level with prior' }
        : { direction: points > 0 ? 'up' : 'down', display: `${Math.abs(points).toFixed(1)} pt vs prior` },
  };
}

/**
 * Duration change, in seconds to one decimal. The direction follows the sign
 * of the change itself (backlog 45): a 0.5s drop used to round to "0s" and was
 * then published as up.
 */
export function durationComparison(
  currentMs: number,
  previousMs: number | null | undefined,
): { previous: number; delta: FigureDelta } | { reason: ComparisonReason } {
  if (previousMs === null || previousMs === undefined) return { reason: 'previous_absent' };
  const tenths = Math.round((currentMs - previousMs) / 100);
  if (tenths === 0) return { previous: previousMs, delta: { direction: 'flat', display: 'level with prior' } };
  return {
    previous: previousMs,
    delta: { direction: tenths > 0 ? 'up' : 'down', display: `${(Math.abs(tenths) / 10).toFixed(1)}s vs prior` },
  };
}

/**
 * Does this window, under these filters, straddle the attribution epoch?
 *
 * ONLY UNDER A FILTER. Session UTM attribution is forward-only and was turned
 * on by a migration; before it, sessions exist and their *source* does not. So
 * an unfiltered count of sessions before the epoch is complete and honest,
 * while the same count restricted to `source=google` is undercounted by
 * however much traffic predates the switch. Marking the unfiltered case would
 * be crying wolf on every figure in every historic window.
 */
export function straddlesAttributionEpoch(
  window: { from: string | null },
  filters: { source: string | null; campaign: string | null },
  attributionSince: string | null,
  workspaceCreatedAt: string | null,
): boolean {
  if (attributionSince === null) return false;
  if (filters.source === null && filters.campaign === null) return false;
  // A WORKSPACE YOUNGER THAN THE EPOCH HAS NO UN-ATTRIBUTED HISTORY. Every
  // session it has ever had was recorded after the switch, so a filtered count
  // over any range of its data is complete however far back the range reaches.
  // Without this the rule fires on every young workspace for an undercount
  // that cannot exist — which is the same crying-wolf failure the filter check
  // above avoids, one level down.
  if (workspaceCreatedAt !== null && Date.parse(workspaceCreatedAt) >= Date.parse(attributionSince)) return false;
  // An open-ended range starts at the beginning of the workspace, which is
  // then necessarily before the epoch.
  if (window.from === null) return true;
  return Date.parse(window.from) < Date.parse(attributionSince);
}

/** The sentence for a figure the epoch undercounts. Names the date, not just the condition. */
export function epochReason(attributionSince: string): string {
  return `This range reaches back before ${attributionSince.slice(0, 10)}, when we started recording which campaign a visit came from. Filtered counts before that date are undercounted, so we are not showing one.`;
}

/** The sentence for a figure measured over too small a denominator. */
export function thresholdReason(denominator: number, threshold: number, unit: string): string {
  return `Measured over ${denominator} ${unit}, and we do not report this below ${threshold}. A rate over a handful reads exactly like a rate over thousands, and it is not one.`;
}
