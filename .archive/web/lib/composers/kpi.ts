import { getDb, type AnalyticsWindow, type CurrencyAmount, type KpiTotals } from '@convertlyft/db';
import { round4 } from '../funnel-core';
import type { ReportScope } from '../report-scope';
import {
  absentFigure,
  countComparison,
  durationComparison,
  okFigure,
  rateComparison,
  straddlesAttributionEpoch,
  thresholdReason,
  type ComparisonReason,
  type Figure,
  type FigureDelta,
} from './honesty';
import { MIN_SAMPLE } from '../../../../packages/db/src/behaviour-rules';
import { neverStampedReason, stageEverStamped } from '../../../../packages/db/src/stage-stamped';
import { LEFT_OUT_UNCOUNTED, NOT_READ_IN_TIME, asComparisonRefusal, boxOn, isTimeout as isReadTimeout, readKpiDays, readKpiTotals, type KpiPart,
  type KpiSqlTotals } from '../../../../apps/web/kpi-sql.mjs';
import { getReportTimezone, zonedWholeDays } from '../../../../packages/db/src/workspace-timezone';
import { readOrders } from '../../../../apps/web/unstitched-orders-sql.mjs';
import { RESULTS, purchaseWords } from '../../../../packages/db/src/owner-words';
import { kpiTotals as kpiTotalsOn, revenueByCurrency } from '../../../../packages/db/src/reports';
import { rateText } from '../../../../packages/db/src/rate-text';

/** CVL-388 S6-1: revenue is read raw (no rollup holds it yet), inside this time box. */
const REVENUE_TIMEOUT_MS = 5_000;
export const REVENUE_UNAVAILABLE_REASON =
  'Revenue could not be read in time for this range on a site this busy; every other figure here is complete. Ask for a shorter range.';
/** CVL-388 S6-1: a filtered or part-day window is read from every event, inside this time box. */
const RAW_TIMEOUT_MS = 8_000;
/**
 * CVL-1035 (Q95 proof, 28 Nov): the previous window's read, each statement boxed. Out of time it costs the comparisons
 * [removed when published: a note that named a real site or a private business detail]
 */
export const PREVIOUS_TIMEOUT_MS = 4_000;
/**
 * CVL-1040 (Bugs Lead, #2724 LOW-3): one deadline for the whole call. Every box ran to its own limit, so one call could
 * take about 56 s against the MCP routes' maxDuration of 60. Each box now gets the smaller of its own limit and what is
 * left of CALL_BUDGET_MS, and a box with under MIN_BOX_MS left is not opened: it is out of time, as a box that timed out
 * (that part `unread`, the previous window `previous_unread`, revenue unavailable). This window's figures statement is
 * not boxed (its timeout is the read's own refusal), but its time counts against the budget.
 */
export const CALL_BUDGET_MS = 25_000;
const MIN_BOX_MS = 1_000;

/**
 * A window too big to count from every event in time (a source or campaign filter, or a part day, on a busy site).
 * Each door turns it into a refusal (code `window_too_large`), never a 500.
 */
export class KpiWindowTooLarge extends Error {
  readonly code = 'window_too_large';
  constructor() {
    super('This window is too large to count with a source or campaign filter, or with part days, on a site this busy. Ask again for whole days without the filter (those read the stored daily figures), or for fewer days.');
  }
}

const isTimeout = (err: unknown) => (err as { code?: string })?.code === '57014' || /statement timeout/i.test(String((err as Error)?.message ?? err));

/** The database handle both doors already hold. `ConvertlyftDb` is not on the
 *  package's barrel, and adding it there to type one parameter would be a
 *  wider export than this needs. */
type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * CVL-181 — the KPI header, composed once for both doors.
 *
 * THE REFACTOR THAT PREVENTS A SECOND IMPLEMENTATION OF EVERY NUMBER. This
 * arithmetic lived inside `GET /api/reports/kpi`, so an MCP tool answering the
 * same question had exactly two options: import a route handler (which returns
 * a `Response` and re-authenticates), or write the formulas again. The second
 * one is how a product ends up telling a dashboard and an agent two different
 * conversion rates for one window and cannot say which is right.
 *
 * Formulas are the PRD's pinned ones and are unchanged by this move —
 * `361-kpi-composer` asserts the route's body is what the composer returns:
 *
 *   Conversion%  = sessions with >=1 Purchase-stage event / sessions in range.
 *                  A workspace that maps NOTHING to Purchase has no rate at
 *                  all -> state 'unmapped', never a 0%.
 *   Engaged time = the tracker's engaged_ms, median per session.
 *   Crash-free%  = 100% - (sessions with >=1 error event / sessions).
 *
 * NO `Request`, NO `Response`, NO AUTHORIZATION. It takes a `ReportScope` that
 * `buildReportScope` produced from either door and a `Db` the caller already
 * opened. Anything HTTP-shaped in here is a thing the MCP door would have to
 * fake, and a composer that has to be lied to is a composer that will be
 * bypassed.
 *
 * IT DOES NOT WRITE THE RECEIPT EITHER. `writeReceipt` records the operation
 * that was performed, and "GET /api/reports/kpi" and an MCP tool call are two
 * different operations over the same figures. The caller names itself.
 *
 * CVL-184 — EVERY FIGURE NOW WEARS THE HONESTY ENVELOPE. The six values used
 * to ship as bare numbers beside a separate `previous` block that nobody
 * joined, which left the consumer to decide whether a figure existed, pair it
 * with its prior, and divide. Each is now a `Figure`: `state`, a rendered
 * `display`, and either a `value` with its own `previous`/`delta`, or a
 * `reason`. The `value` key is ABSENT — not null — whenever `state !== 'ok'`.
 * See `honesty.ts` for why, and for where the two thresholds come from; this
 * file chooses no number.
 */

export interface KpiFigureSet {
  visitors: Figure<number>;
  sessions: Figure<number>;
  /** The conversion numerator, published in its own right: a model asked to
   *  check a rate needs the count it came from, and deriving it back out of a
   *  rounded rate is exactly the arithmetic this layer exists to refuse.
   *
   *  It carries `unmapped` on exactly the workspaces `conversion` does — same
   *  mapping, same absence. See the composer for why a 0 here is structural. */
  converted_sessions: Figure<number>;
  /** The rate itself, 0..1. Never a percentage — one representation only. */
  conversion: Figure<number>;
  /** Never summed across currencies. One amount per currency, always a list. */
  revenue: Figure<CurrencyAmount[]>;
  engaged_time: Figure<number>;
  health: {
    /**
     * Which figure the sixth tile shows. A SELECTOR, not a filter: both
     * figures below are always published in whatever state they are in, so a
     * consumer can still read the crash-free rate of a range whose tile shows
     * LCP. Publishing only the selected one would hide the case that matters
     * most — a session-less server error leaves `crash_free` at 1 while the
     * tile correctly refuses to show it.
     */
    tile: 'crash_free' | 'lcp' | 'none';
    /** Crash-free rate, 0..1. */
    crash_free_rate: Figure<number>;
    /** Largest Contentful Paint p75, in milliseconds. */
    lcp_p75_ms: Figure<number>;
  };
}

/** A `type`, not an `interface`, and that is load-bearing: `writeReceipt`
 *  takes `Record<string, unknown>`, and TypeScript gives an implicit index
 *  signature to a type alias and not to an interface. Declaring it as an
 *  interface makes the receipt call fail to compile, and the cast that would
 *  hide that is a cast around the one payload this product promises is real. */
export type KpiFigures = KpiFigureSet & Record<string, unknown>;

export interface KpiReport {
  /** The window the figures were counted over, in UTC instants. `from` is the
   *  attribution start, and `requested_from` what was asked, when a filtered
   *  range reaching back before attribution was clamped (backlog 48). */
  window: Omit<ReportScope['window'], 'time_zone'> & {
    /** UTC, or the site's report zone when the window is whole days there (Ask's step credential, CVL-758). */
    time_zone: string;
    requested_from?: string | null;
  };
  previous_window: ReportScope['previousWindow'];
  filters: ReportScope['filters'];
  /** The applied_at of the migration that turned session UTM attribution on,
   *  or null on a database that predates the tracker. Published because a
   *  consumer cannot otherwise tell an undercount from a drop. */
  attribution_since: string | null;
  /** Why the window or the comparison was narrowed, said ONCE for the whole
   *  report instead of once per figure (backlog 48). Absent when nothing was. */
  window_note?: string;
  /** The minimum sample: the platform floor (MIN_SAMPLE, backlog 50) or the
   *  workspace's own higher leak_min_sample. Published so `sub_threshold` is
   *  checkable rather than a house opinion. */
  min_sample: number;
  /** CVL-340: sessions of background events only (an error, say) in the window — not visits, never in `sessions`.
   *  CVL-1035: null when that count, read on its own after the figures, ran out of time (`left_out_note` says so). */
  not_a_visit_sessions: number | null;
  /** CVL-921 S11: visits in the window left out as likely bots (never in `sessions`). Null as above. */
  likely_bot_visits: number | null;
  /** CVL-1035: present exactly when the two counts above are null. */
  left_out_note?: string;
  kpis: KpiFigures;
  /** CVL-388 S10: Home's four figures, the result word for the site's type, and visits by device. Null for a
   *  window Home never reads (a source or campaign filter, internal traffic included, part days). */
  home: KpiHome | null;
  /** CVL-388 unstitched orders: Home's Orders — the visits that reached the purchase step (`visits`) plus the orders the
   *  shop sent with no visit to tie them to (`without_visit`, draft orders made in Shopify told apart), never in a rate.
   *  Null with no purchase stage, under a source or campaign filter (an order with no visit has no source), with
   *  internal traffic included, or for an open-ended window. */
  orders: KpiOrders | null;
}

export interface KpiOrders {
  total: number;
  visits: number;
  without_visit: { orders: number; draft: number };
  note: string | null;
}

export interface KpiHomeSlot {
  key: 'visits' | 'result' | 'result_rate' | 'from_google';
  label: string;
  /** A count, or the rate 0..1 (result_rate). Null when there is none: no visits for a rate, or nothing mapped
   *  to or ever stamped on the purchase stage for the result (kpis.converted_sessions says which). */
  value: number | null;
  /** The same figure over previous_window; null when there is no comparison. */
  previous: number | null;
  /** result_rate only: the slot it is a share of. */
  of?: 'visits';
  /** CVL-1035 (Q95): from_google only, present exactly when it could not be counted in time (value null): why. */
  reason?: string;
}

export interface KpiHome {
  result_word: { headline: string; one: string; many: string; site_type: keyof typeof RESULTS };
  slots: KpiHomeSlot[];
  /** Visits by device: phones = mobile and tablet, computers = desktop, unknown = anything else or none. */
  devices: { phones: number; computers: number; unknown: number; note: string | null };
}

/** The site's type as Home words it: a Confirmed or Estimated type; none, or Needs you, is 'unknown'. */
async function siteTypeOf(db: Db, workspaceId: string): Promise<keyof typeof RESULTS> {
  const [row] = await db.rawDriver().query<{ type: string | null; status: string }>(
    'select type, status from site_types where workspace_id = $1', [workspaceId]);
  const type = row && row.status !== 'needs_you' ? row.type : null;
  return type && type in RESULTS ? (type as keyof typeof RESULTS) : 'unknown';
}

/**
 * The totals a read answers. CVL-1035 (Q95): the rollup read's boxed parts (kpi-sql.mjs) answer null when they ran out
 * of time, named in `unread`; reports.kpiTotals' every-event read never does.
 */
type Totals = Omit<KpiTotals, 'visitors' | 'lcp_samples' | 'purchase_events'> & {
  visitors: number | null;
  lcp_samples: number | null;
  purchase_events: number | null;
  unread?: KpiPart[];
};

function conversionRate(totals: Totals, mapped: boolean): number | null {
  if (!mapped || totals.sessions === 0) return null;
  return round4(totals.converted_sessions / totals.sessions);
}

function crashFreeRate(totals: Totals): number | null {
  if (totals.sessions === 0) return null;
  return round4(1 - totals.errored_sessions / totals.sessions);
}

export const count = (n: number): string => n.toLocaleString('en-US');
export const percent = (rate: number): string => `${(rate * 100).toFixed(2)}%`;
const points = (rate: number): string => rateText(rate);
const seconds = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

/* [removed when published: a note that named a real site or a private business detail] */
function moneyList(amounts: CurrencyAmount[]): string {
  return amounts.map((a) => `${a.currency} ${Math.round(a.amount).toLocaleString('en-US')}`).join(' · ');
}

export async function composeKpi(db: Db, scope: ReportScope): Promise<KpiReport> {
  const deadline = Date.now() + CALL_BUDGET_MS;
  /** CVL-1040: a box's limit, cut to what is left of the call; under MIN_BOX_MS left, the box is out of time unopened. */
  const within = (ms: number): number => {
    const left = deadline - Date.now();
    if (left < MIN_BOX_MS) throw Object.assign(new Error("canceling statement due to statement timeout (the call's deadline)"), { code: '57014' });
    return Math.min(ms, Math.floor(left));
  };
  const box = (raw: ReturnType<Db['rawDriver']>): ReturnType<typeof boxOn> => async (ms, run) => boxOn(raw)(within(ms), run);
  const read = async (
    opts: AnalyticsWindow,
    /** CVL-1035 (Q95): the previous window's read runs each statement in a box of this many ms. */
    boxMs?: number,
  ): Promise<{ totals: Totals; revenue: CurrencyAmount[] | null; home: KpiSqlTotals | null }> => {
    // CVL-388 S6-1 (QA-007): an unfiltered window of whole UTC days reads visits from `sessions` (started in the
    // window, = Home) and events from the rollups + the tail; any other window keeps the every-event read.
    const raw = db.rawDriver();
    // A real driver has transactions; a test double that stubs a query or two reads kpiTotals as before.
    const real = typeof raw.transaction === 'function';
    const fast = real
      // CVL-1035: the left-out counts read in a statement of their own, boxed, so they never cost the figures.
      ? (await readKpiTotals(boxMs ? (sql, p) => box(raw)(boxMs, (bq) => bq(sql, p)) : (sql, p) => raw.query(sql, p),
        scope.workspaceId, scope.purchaseStageId, opts, undefined, box(raw)))
        ?? (await siteDaysTotals(raw, opts))
      : null;
    let totals: Totals;
    if (fast) totals = fast;
    else if (!real) totals = await db.kpiTotals(scope.workspaceId, scope.purchaseStageId, opts);
    else {
      try {
        totals = await raw.transaction(async (tx) => {
          await tx.exec(`set local statement_timeout = '${within(RAW_TIMEOUT_MS)}ms'`);
          return kpiTotalsOn(tx, scope.workspaceId, scope.purchaseStageId, opts);
        });
      } catch (err) {
        if (isTimeout(err)) throw new KpiWindowTooLarge();
        throw err;
      }
    }
    let revenue: CurrencyAmount[] | null;
    try {
      // A driver without transactions (a test double) reads it unboxed.
      revenue = real
        ? await raw.transaction(async (tx) => {
          await tx.exec(`set local statement_timeout = '${within(REVENUE_TIMEOUT_MS)}ms'`);
          return revenueByCurrency(tx, scope.workspaceId, scope.purchaseStageId, opts);
        })
        : await db.revenueByCurrency(scope.workspaceId, scope.purchaseStageId, opts);
    } catch (err) {
      if (!isTimeout(err)) throw err;
      revenue = null; // an honest "unavailable", never a 500
    }
    return { totals, revenue, home: fast ?? (real && !opts.from && opts.to ? await allTimeHome(raw, opts.to) : null) };
  };

  /**
   * CVL-770 (pitch Q3, live 3 Nov, turn c51a6840): "Phone or computer?" named no window, Ask's cvl_kpi read all time,
   * and `home` (Home's figures, visits by device) was null: the fast read takes whole days only. An all-time read now
   * answers it over the site's whole life, from the day the workspace was made to the end of today: a rollup read for
   * any site younger than its reach (MAX_DAYS), else a raw one. Within the slow path's time limit, else the same
   * window_too_large refusal: never a silent null. (A source or campaign filter still has no home: the fast read
   * declines it.)
   */
  async function allTimeHome(raw: ReturnType<Db['rawDriver']>, to: string): Promise<KpiSqlTotals | null> {
    const since = workspaceCreatedAt ? `${workspaceCreatedAt.slice(0, 10)}T00:00:00Z` : undefined;
    try {
      return await raw.transaction(async (tx) => {
        await tx.exec(`set local statement_timeout = '${within(RAW_TIMEOUT_MS)}ms'`);
        return readKpiTotals((sql: string, p: unknown[]) => tx.query(sql, p), scope.workspaceId, scope.purchaseStageId,
          { includeInternal: false, from: since ?? null, to: `${to.slice(0, 10)}T23:59:59Z` });
      });
    } catch (err) {
      if (isTimeout(err)) throw new KpiWindowTooLarge();
      throw err;
    }
  }

  /**
   * CVL-770 (pitch dry run, 3 Nov, turns 6b342779 and 95f128ba): Ask's step credential counts the site's own days
   * (transport.ts zonedDayArgs, CVL-758), so its windows arrive as whole days in the site's report zone, never whole UTC
   * days, and the fast read declined them: `home` was null (no result word, no visits by device) and the totals were the
   * every-event read, not Home's. Such a window now reads as Home does (readKpiDays in the zone), under the slow path's
   * [removed when published: a note that named a real site or a private business detail]
   * [removed when published: a note that named a real site or a private business detail]
   */
  async function siteDaysTotals(raw: ReturnType<Db['rawDriver']>, opts: AnalyticsWindow): Promise<KpiSqlTotals | null> {
    const days = siteDays(opts);
    if (!days) return null;
    try {
      return await raw.transaction(async (tx) => {
        await tx.exec(`set local statement_timeout = '${within(RAW_TIMEOUT_MS)}ms'`);
        return readKpiDays((sql: string, p: unknown[]) => tx.query(sql, p), scope.workspaceId, scope.purchaseStageId, days[0], days[1], reportZone);
      });
    } catch (err) {
      if (isTimeout(err)) throw new KpiWindowTooLarge();
      throw err;
    }
  }
  /** The site's days an unfiltered window covers, when it is whole days in its report zone (whole UTC days read fast). */
  function siteDays(o: AnalyticsWindow): [string, string] | null {
    if (reportZone === 'UTC' || o.includeInternal || o.source || o.campaign || !o.from || !o.to) return null;
    return zonedWholeDays(o.from, o.to, reportZone);
  }

  // Facts out of the database, none chosen here. The floor is the platform's
  // one minimum sample, raised (never lowered) by the workspace's own setting.
  const minSample = Math.max(MIN_SAMPLE, await db.getLeakMinSample(scope.workspaceId));
  const attributionSince = await db.attributionSince();
  const workspaceCreatedAt = await db.workspaceCreatedAt(scope.workspaceId);
  // The site's report zone (K2), for a window of its whole days (above). A test double with no transactions reads UTC.
  const rawDb0 = db.rawDriver();
  const reportZone = typeof rawDb0.transaction === 'function' ? await getReportTimezone(rawDb0, scope.workspaceId) : 'UTC';

  /**
   * BACKLOG 48 — CLAMP, DO NOT REFUSE NINE TIMES. A source or campaign filter
   * over a range reaching back before attribution began used to withhold every
   * figure with the same paragraph, nine times over. The range is now counted
   * from the attribution start instead — every session there carries its
   * source — and the report says so once, in `window_note`. A previous window
   * that lies before attribution, or before this workspace existed, is no
   * comparison at all, and every figure says which.
   */
  const straddles = straddlesAttributionEpoch(scope.window, scope.filters, attributionSince, workspaceCreatedAt);
  const clampedFrom = straddles && attributionSince ? attributionSince : null;
  const opts: AnalyticsWindow = clampedFrom ? { ...scope.opts, from: clampedFrom } : scope.opts;
  const priorBlocked: ComparisonReason | null =
    scope.previousOpts === null || scope.previousWindow === null
      ? 'no_previous_window'
      : clampedFrom
        ? 'previous_predates_attribution'
        : workspaceCreatedAt !== null && Date.parse(scope.previousWindow.from) < Date.parse(workspaceCreatedAt)
          ? 'previous_predates_workspace'
          : null;

  const read$ = await read(opts);
  const { totals, revenue } = read$;
  // CVL-582 S17c GATE 8: the range is fine but its comparison window reaches an archived month: said as that, not
  // "this range reaches" (ARCHIVE.comparison). CVL-1035 (Q95): out of time, it is no comparison (previous_unread).
  let previousUnread = false;
  const prior = priorBlocked === null && scope.previousOpts
    ? await read(scope.previousOpts, PREVIOUS_TIMEOUT_MS).catch((err: unknown) => {
      if (!isReadTimeout(err) && !(err instanceof KpiWindowTooLarge)) return asComparisonRefusal(err);
      previousUnread = true;
      return null;
    })
    : null;
  const noPrior: { reason: ComparisonReason } = { reason: previousUnread ? 'previous_unread' : priorBlocked ?? 'no_previous_window' };
  /** CVL-1035 (Q95): a part the previous window's read ran out of time on has nothing to compare with. */
  const prevUnread = (part?: KpiPart) => part !== undefined && (prior?.totals.unread?.includes(part) ?? false);
  const unread = (part: KpiPart) => totals.unread?.includes(part) ?? false;

  /** CVL-572: the site's type, once: the sentences below say its own result, as Home does. */
  const siteType = await siteTypeOf(db, scope.workspaceId);
  const neverStampedWhy = neverStampedReason(siteType);
  const words = purchaseWords(siteType);
  /** BACKLOG 44 — mapped but never stamped is not a 0% conversion rate. */
  const neverStamped =
    scope.purchaseMapped && scope.purchaseStageId !== null
      ? !(await stageEverStamped(db.rawDriver(), scope.workspaceId, scope.purchaseStageId))
      : false;

  /**
   * A count. COUNTS CARRY NO FLOOR: a count IS its own sample, and refusing to
   * print one below a threshold would be refusing to say how little there was.
   * The floor gates rates and percentiles, where a small denominator makes a
   * figure look like a measurement it is not.
   */
  const countFigure = (value: number, prev: number | null, part?: KpiPart): Figure<number> =>
    okFigure(value, count, prior === null ? noPrior : prevUnread(part) ? { reason: 'previous_unread' } : countComparison(value, prev));

  // [removed when published: a note that named a real site or a private business detail]
  // CVL-1035 (Q95): its own boxed part; out of time, unavailable with its reason, the visits still counted.
  const visitors: Figure<number> = totals.visitors === null
    ? absentFigure('unavailable', NOT_READ_IN_TIME.visitors)
    : totals.visitors_estimated
      ? (({ display, ...f }) => ({ ...f, display: `about ${display}`, estimated: true as const }))(countFigure(totals.visitors, prior?.totals.visitors ?? null, 'visitors'))
      : countFigure(totals.visitors, prior?.totals.visitors ?? null, 'visitors');
  const sessions = countFigure(totals.sessions, prior?.totals.sessions ?? null);
  /**
   * THE NUMERATOR INHERITS THE MAPPING, NOT JUST THE RATE. With nothing mapped
   * to Purchase — or nothing ever stamped on it — the SQL's 0 is structural,
   * and a receipt carrying `{state: 'ok', value: 0}` would let cvl_check_claim
   * certify "Converted sessions were 0." about a count of nothing.
   */
  const convertedSessions: Figure<number> = !scope.purchaseMapped
    ? absentFigure('unmapped', 'Send purchase or conversion events to see this.')
    : neverStamped
      ? absentFigure('never_stamped', neverStampedWhy)
      : countFigure(totals.converted_sessions, prior?.totals.converted_sessions ?? null);

  const rate = conversionRate(totals, scope.purchaseMapped);
  const priorRate = prior ? conversionRate(prior.totals, scope.purchaseMapped) : null;
  /**
   * CVL-320 — THE PRECEDENCE: facts that hold whatever the window is first
   * (`unmapped`, `never_stamped`), then what describes the measured population
   * (`absent`, `sub_threshold`), then `ok`. `partial_before_epoch` no longer
   * arises here: such a window is clamped above instead of refused.
   */
  const conversion: Figure<number> = !scope.purchaseMapped
    ? absentFigure('unmapped', 'Send purchase or conversion events to see this.')
    : neverStamped
      ? absentFigure('never_stamped', neverStampedWhy)
      : rate === null
        ? absentFigure('absent', 'No sessions in this range yet.')
        : totals.sessions < minSample
          ? absentFigure('sub_threshold', thresholdReason(totals.sessions, minSample, 'sessions'))
          : okFigure(rate, percent, prior === null ? noPrior : rateComparison(rate, priorRate));

  const revenueFigure: Figure<CurrencyAmount[]> = revenue === null
    ? absentFigure('unavailable', REVENUE_UNAVAILABLE_REASON)
    // `no_amount` says "we SAW purchases and none carried an amount" — the only
    // one of these states that hands the owner something to go and fix.
    : revenue.length === 0 && (totals.purchase_events ?? 0) > 0
      ? absentFigure(
          'no_amount',
          // CVL-572 place 6: a SaaS site's purchase is a sign-up (#1803), which carries no amount by nature.
          words.noAmount,
        )
      : revenue.length === 0
        ? absentFigure('absent', 'No purchases with a recorded amount in this range.')
        : okFigure(revenue, moneyList, prior === null || prior.revenue === null ? noPrior : revenueComparison(revenue, prior.revenue));

  const engagedTime: Figure<number> =
    // NO FLOOR HERE, AND THAT IS A LIMIT NOT AN OVERSIGHT. `kpiTotals` reads a
    // median without the count of readings behind it, so there is no
    // denominator to compare to the floor. Named so the next reader does not
    // conclude the case was missed.
    unread('engaged')
      ? absentFigure('unavailable', NOT_READ_IN_TIME.engaged)
      : totals.engaged_ms_median === null
      ? absentFigure('absent', "Engagement arrives with your visitors' first full page view.")
      : okFigure(
          totals.engaged_ms_median,
          seconds,
          prior === null ? noPrior : prevUnread('engaged') ? { reason: 'previous_unread' } : durationComparison(totals.engaged_ms_median, prior.totals.engaged_ms_median ?? null),
        );

  // The sixth tile adapts: crash-free whenever the range holds an errored
  // SESSION, otherwise the drawn "Slowest page loads" (LCP p75), otherwise
  // nothing — a fabricated 100% or 0.0s would be worse than an honest gap.
  //
  // The selector reads the same population the rate is drawn from. Selecting
  // on a raw exception count instead let a session-less server-path error
  // print "Crash-free 100.0%" for a range that provably contained an error.
  // CVL-1035 (Q95): page speed out of time is shown as that, not hidden as 'none'.
  const tile: 'crash_free' | 'lcp' | 'none' =
    totals.errored_sessions > 0 ? 'crash_free' : unread('events') || (totals.lcp_samples ?? 0) > 0 ? 'lcp' : 'none';

  const crashFree = crashFreeRate(totals);
  const crashFreeFigure: Figure<number> =
    crashFree === null
      ? absentFigure('absent', 'Speed and error signals appear once real visitors load a page.')
      : totals.sessions < minSample
        ? absentFigure('sub_threshold', thresholdReason(totals.sessions, minSample, 'sessions'))
        : okFigure(crashFree, points, prior === null ? noPrior : rateComparison(crashFree, crashFreeRate(prior.totals)));

  const lcpFigure: Figure<number> = unread('events')
    ? absentFigure('unavailable', NOT_READ_IN_TIME.events)
    : totals.lcp_p75_ms === null
      ? absentFigure('absent', 'Speed and error signals appear once real visitors load a page.')
      : // The denominator here is READINGS, not sessions: a p75 is a position in
        // a sorted list, and the list is the LCP samples.
        (totals.lcp_samples ?? 0) < minSample
        ? absentFigure('sub_threshold', thresholdReason(totals.lcp_samples ?? 0, minSample, 'page loads'))
        : okFigure(
            totals.lcp_p75_ms,
            (ms) => `${(ms / 1000).toFixed(1)}s`,
            prior === null ? noPrior : prevUnread('events') ? { reason: 'previous_unread' } : countComparison(totals.lcp_p75_ms, prior.totals.lcp_p75_ms ?? null),
          );

  const home = await homeOf();
  async function homeOf(): Promise<KpiHome | null> {
    const cur = read$.home;
    if (!cur) return null;
    const word = RESULTS[siteType];
    const prev = prior?.home ?? null;
    const counted = scope.purchaseMapped && !neverStamped;
    const ratio = (n: number, d: number) => (d === 0 ? null : round4(n / d));
    const unknown = cur.unknown_devices;
    return {
      result_word: { headline: word.headline, one: word.one, many: word.many, site_type: siteType },
      slots: [
        { key: 'visits', label: 'Visits', value: cur.sessions, previous: prev?.sessions ?? null },
        { key: 'result', label: word.headline, value: counted ? cur.converted_sessions : null, previous: counted && prev ? prev.converted_sessions : null },
        {
          key: 'result_rate', label: `${word.one[0]!.toUpperCase()}${word.one.slice(1)} rate`,
          value: counted ? ratio(cur.converted_sessions, cur.sessions) : null,
          previous: counted && prev ? ratio(prev.converted_sessions, prev.sessions) : null,
          of: 'visits',
        },
        // CVL-1035 (Q95): its own boxed part; out of time, null with its reason (and no previous to set beside nothing).
        cur.from_google === null
          ? { key: 'from_google', label: 'From Google', value: null, previous: null, reason: NOT_READ_IN_TIME.from_google }
          : { key: 'from_google', label: 'From Google', value: cur.from_google, previous: prev?.from_google ?? null },
      ],
      devices: {
        phones: cur.phones,
        computers: cur.computers,
        unknown,
        note: unknown > 0
          ? `${count(unknown)} ${unknown === 1 ? 'visit' : 'visits'} had no device recorded, or came from a TV or console.`
          : null,
      },
    };
  }

  const rawDb = db.rawDriver();
  const orders: KpiOrders | null =
    typeof rawDb.transaction !== 'function' || scope.filters.source || scope.filters.campaign || scope.opts.includeInternal || !scope.window.from
      ? null
      : await readOrders((sql: string, p: unknown[]) => rawDb.query(sql, p), scope.workspaceId, scope.purchaseStageId, scope.window.from, scope.window.to, words);

  const windowNote = clampedFrom
    ? `Counted from ${clampedFrom.slice(0, 10)}, when we started recording which campaign a visit came from: under a source or campaign filter, earlier days would be undercounted, so they are left out and there is no previous window to compare with.`
    : priorBlocked === 'previous_predates_workspace'
      ? 'The equally-long range before this one starts before this workspace existed, so no figure carries a comparison.'
      : undefined;

  return {
    window: clampedFrom
      ? { ...scope.window, from: clampedFrom, requested_from: scope.window.from, time_zone: 'UTC' }
      // [removed when published: a note that named a real site or a private business detail]
      : { ...scope.window, time_zone: siteDays(opts) ? reportZone : 'UTC' },
    previous_window: priorBlocked === null ? scope.previousWindow : null,
    filters: scope.filters,
    attribution_since: attributionSince,
    ...(windowNote ? { window_note: windowNote } : {}),
    min_sample: minSample,
    not_a_visit_sessions: totals.not_a_visit_sessions,
    likely_bot_visits: totals.likely_bot_visits,
    ...(totals.not_a_visit_sessions === null || totals.likely_bot_visits === null ? { left_out_note: LEFT_OUT_UNCOUNTED } : {}),
    kpis: {
      visitors,
      sessions,
      converted_sessions: convertedSessions,
      conversion,
      revenue: revenueFigure,
      engaged_time: engagedTime,
      health: { tile, crash_free_rate: crashFreeFigure, lcp_p75_ms: lcpFigure },
    },
    home,
    orders,
  };
}

/**
 * Revenue compares only when both windows carry exactly one currency and it is
 * the same one.
 *
 * Currencies are never summed here, so "revenue is up 9%" over a two-currency
 * range is a sentence with no defined meaning — and picking the largest, or
 * converting at some rate, would be inventing the number this whole layer
 * exists to refuse. `not_comparable` says so instead.
 */
function revenueComparison(
  current: CurrencyAmount[],
  previous: CurrencyAmount[],
): { previous: CurrencyAmount[]; delta: FigureDelta } | { reason: ComparisonReason } {
  if (previous.length === 0) return { reason: 'previous_absent' };
  if (current.length !== 1 || previous.length !== 1) return { reason: 'not_comparable' };
  if (current[0]!.currency !== previous[0]!.currency) return { reason: 'not_comparable' };
  const compared = countComparison(current[0]!.amount, previous[0]!.amount);
  if ('reason' in compared) return compared;
  return { previous, delta: compared.delta };
}
