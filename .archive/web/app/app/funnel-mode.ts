import type { FilterState } from './filter-bar';

/**
 * CVL-81 / T6 — the two funnel controls the server has honoured since S3/S4
 * and no screen ever sent.
 *
 * `GET /api/funnel-report` accepts `attribution=first|last` (CVL-29) and
 * `mode=ordered` + `window_days` (CVL-30). Both were shipped, tested and
 * unreachable: the dashboard built its query string from the filter bar alone.
 * This module is the query half, kept out of the view so the params can be
 * asserted at a seam instead of through a DOM (PRD "Seams": dashboard
 * components are not unit-tested, their APIs are).
 *
 * The honest constraint on the attribution control: `attribution` re-scopes
 * the SOURCE and CAMPAIGN filters (first touch reads the visitor's stored
 * first_touch snapshot instead of the converting session's UTM). With neither
 * filter set it changes no number at all — so the control is offered only
 * when it does something. A toggle that silently no-ops is exactly what the
 * PRD forbids (A1 / panel-v2 H4).
 */

export type Attribution = 'first' | 'last';

export interface FunnelMode {
  attribution: Attribution;
  ordered: boolean;
  /** Whole-journey window for ordered mode, in days. The route requires it
   *  with `mode=ordered` (1–365) and refuses to assume one. */
  windowDays: number;
}

/** The windows the control offers. Any of them is a valid `window_days`. */
export const WINDOW_DAY_CHOICES = [7, 14, 30] as const;

/** Last touch, any order — the behaviour every previous release shipped. */
export const DEFAULT_FUNNEL_MODE: FunnelMode = {
  attribution: 'last',
  ordered: false,
  windowDays: 30,
};

/** Does the attribution scope change anything for these filters? */
export function attributionApplies(filters: FilterState): boolean {
  return Boolean(filters.source ?? filters.campaign);
}

/**
 * The mode the report will actually honour. With no source/campaign filter
 * the attribution scope is inert, so it reads as last touch however the
 * control was left — the view must not print "First touch" over numbers that
 * are nothing of the sort.
 */
export function effectiveMode(mode: FunnelMode, filters: FilterState): FunnelMode {
  return attributionApplies(filters) ? mode : { ...mode, attribution: 'last' };
}

/** The mode as query-string fragment (`&attribution=…&mode=…&window_days=…`),
 *  appended to the filter bar's own fragment. `window_days` rides only with
 *  ordered mode, which is the only shape the route accepts. */
export function funnelModeQuery(mode: FunnelMode): string {
  const params = new URLSearchParams();
  params.set('attribution', mode.attribution);
  if (mode.ordered) {
    params.set('mode', 'ordered');
    params.set('window_days', String(mode.windowDays));
  }
  return `&${params.toString()}`;
}

/** What the funnel is counting, in one plain sentence under the numbers. */
export function countingNote(mode: FunnelMode, filters: FilterState): string {
  const order = mode.ordered
    ? `Counting only people who reached each step in order, and finished within ${mode.windowDays} days of their first visit.`
    : 'Counting everyone who reached each step, in any order.';
  if (!attributionApplies(filters)) {
    return `${order} Pick a source or campaign to compare first- and last-touch credit.`;
  }
  const credit =
    mode.attribution === 'first'
      ? 'Credited to the campaign that first brought each person here.'
      : 'Credited to the campaign of the visit itself.';
  return `${order} ${credit}`;
}
