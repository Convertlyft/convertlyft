import 'server-only';
import type { CompetitorSuggestionInput } from '@convertlyft/db';
import { BALANCE_MULTIPLE, budgetGate, usd, whoseDailyLimit } from './dataforseo-rank-preflight';

/**
 * CVL-96 S8b seam 2 — WHO ELSE IS ON THIS SITE'S SERPS, and what may be said
 * about them.
 *
 * Nothing here calls the vendor. It is pure so that the honesty rules — which
 * are the product — can be tested exhaustively without spending $0.012 a go.
 *
 * TWO MEASUREMENTS SHAPE THE WHOLE FILE, both taken 2026-08-16 against the free
 * sandbox and the free live account:
 *
 *  1. a `competitors_domain` item carries
 *     {se_type, domain, avg_position, sum_position, intersections,
 *      full_domain_metrics, metrics, competitor_metrics}
 *     and NO `last_updated_time` — the string does not occur anywhere in the
 *     reply, nor does `date_update`. The ticket requires every Labs-derived
 *     claim to carry `last_updated_time`, and the vendor does not supply one
 *     per item, so the date has to come from somewhere else or the claim is
 *     undated and must say so.
 *  2. `GET /dataforseo_labs/status` answers, on the LIVE account, envelope
 *     `cost: 0` — free — with `{google: {date_update: '2026-08-10'}, ...}`.
 *     That is the somewhere else, and it is the database's own statement of
 *     when it last moved.
 *
 * So a suggestion is dated by the Labs database, never by the clock, and a run
 * that could not read the status endpoint stores NULL — which `stampLabsClaim`
 * renders as "we cannot tell how old this is" and which the report refuses to
 * place beside a same-day SERP rank.
 */

export const COMPETITORS_DOMAIN_PATH = '/dataforseo_labs/google/competitors_domain/live';
export const LABS_STATUS_PATH = '/dataforseo_labs/status';

/**
 * How many competitor rows one suggestion call asks for.
 *
 * It is a PRICE, not a preference: the live price map charges `per_result` on
 * top of `per_request`, so the request's own `limit` is the only thing that
 * bounds what the call can cost. MEASURED 2026-08-16 from the account's live
 * map: `dataforseo_labs.competitors_domain.live.priority_normal` =
 * [{per_result 0.00012}, {per_request 0.012}].
 *
 * ponytail: one number for the platform. The upgrade path, the day a tenant
 * wants a wider sweep, is an owner-visible setting quoted before confirm the
 * way depth already is — not a bigger constant.
 */
export const COMPETITOR_SUGGESTION_LIMIT = 20;

// ── The Labs database's own date ───────────────────────────────────────────

interface LabsStatusResult {
  google?: { date_update?: string };
}

/**
 * The one date a Labs claim may carry, read from the free status endpoint.
 *
 * FAILS CLOSED, like `answersKeyword` and `localeMatches` beside it: an absent
 * or unreadable `google.date_update` returns null rather than today. The whole
 * hazard this guards is manual §5(d)'s freshness trap — a Labs figure rendered
 * beside a twelve-hour-old SERP rank as though the two were the same age — and
 * defaulting the missing date to now would produce exactly that, silently, on
 * the day the vendor stops publishing it.
 */
export function labsDatabaseDate(results: readonly LabsStatusResult[]): string | null {
  const date = results[0]?.google?.date_update;
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : null;
}

// ── The suggestion itself ──────────────────────────────────────────────────

/** One `competitors_domain` item, named field by field as the vendor sends it. */
export interface CompetitorsDomainItem {
  domain?: string;
  /** Their average position across the keywords both sites rank for. */
  avg_position?: number;
  /** How many keywords those are. Counted, not modelled. */
  intersections?: number;
  /**
   * The competitor's WHOLE-SITE organic metrics. `metrics` and
   * `competitor_metrics` sit beside it carrying the same sub-keys, and which
   * slice of keywords each covers is a question the field names do not answer —
   * so the one whose scope is stated by its own name is the one we read. A
   * number under a label we had to guess is the same failure as an invented one.
   */
  full_domain_metrics?: { organic?: { etv?: number } };
}

const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Turn one reply into rows the owner can choose from — and nothing more. The
 * code never promotes, never ranks the list by a judgement of its own, and
 * never drops a domain for being unimpressive: it hands over the vendor's
 * numbers with the vendor's date attached, and the owner picks.
 *
 * An item with no `domain` is dropped, because a suggestion nobody can name is
 * not a suggestion. Every other field may be null and stays null — a missing
 * `intersections` is unknown, and a zero would read as "you share no keywords",
 * which is a finding we would have invented out of a gap in a reply.
 */
export function readCompetitorSuggestions(
  items: readonly CompetitorsDomainItem[],
  labsUpdatedAt: string | null,
): CompetitorSuggestionInput[] {
  const out: CompetitorSuggestionInput[] = [];
  for (const item of items) {
    const domain = typeof item.domain === 'string' ? item.domain.trim() : '';
    if (!domain) continue;
    out.push({
      domain,
      intersections: number(item.intersections),
      avgPosition: number(item.avg_position),
      etv: number(item.full_domain_metrics?.organic?.etv),
      labsUpdatedAt,
    });
  }
  return out;
}

// ── What the call costs, before it is made ─────────────────────────────────

interface PriceEntry {
  cost_type: string;
  cost: number;
}

export interface LabsQuote {
  /** The MOST this call can cost: the per-request charge plus `limit` results.
   *  Fewer rows come back cheaper, and the sentence says "at most" for that
   *  reason rather than quoting a total we cannot know in advance. */
  usdMax: number;
  perRequestUsd: number;
  perResultUsd: number;
  limit: number;
  basis: string;
}

/**
 * The competitor call's price, read from the account's own live map — the same
 * discipline as the SERP quote: a table may be consulted for a prediction, and
 * the ledger is written only from the envelope the vendor returns.
 *
 * MEASURED 2026-08-16: the Labs branch of the price map has NO `google` level,
 * unlike the endpoint path — it is `price.dataforseo_labs.competitors_domain`,
 * not `...dataforseo_labs.google.competitors_domain`. Reading it at the path
 * the URL suggests returns undefined, which is why the shape is spelled out
 * here rather than derived from the endpoint string.
 *
 * Null when the path is absent. That is contract drift to be paged, per the
 * manual's ladder, and never a reason to fall back to a pinned number quietly.
 */
export function labsCompetitorsPrice(
  price: Record<string, unknown> | null,
  limit: number,
): LabsQuote | null {
  const node = (
    price as {
      dataforseo_labs?: {
        competitors_domain?: { live?: { priority_normal?: PriceEntry[] } };
      };
    } | null
  )?.dataforseo_labs?.competitors_domain?.live?.priority_normal;
  if (!Array.isArray(node)) return null;
  const at = (type: string): number | null => {
    const entry = node.find((row) => row?.cost_type === type);
    return typeof entry?.cost === 'number' && Number.isFinite(entry.cost) ? entry.cost : null;
  };
  const perRequestUsd = at('per_request');
  const perResultUsd = at('per_result');
  if (perRequestUsd === null || perResultUsd === null) return null;
  const rows = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  return {
    usdMax: perRequestUsd + perResultUsd * rows,
    perRequestUsd,
    perResultUsd,
    limit: rows,
    basis:
      `the provider's price today: ${usd(perRequestUsd)} for the lookup plus ` +
      `${usd(perResultUsd)} for each competitor it returns, up to ${rows}`,
  };
}

/**
 * THE CHARGE THAT LANDED ON NOTHING — seam 1's `meteringStopSentence` with
 * `recorded: false`, said about a competitor lookup instead of a SERP batch.
 *
 * `addRunCost` fences on `status = 'running' AND attempt = $2`, so a run
 * superseded, finished or reclaimed while the vendor was being paid takes no
 * charge at all. The money still left the account, and the two facts have to
 * be said in the same breath: what the provider said it billed, and that our
 * own record does not have it. An owner reading only the first would take the
 * day's spend figure as complete when it is short by this amount, and CVL-86's
 * daily stop is short by it too.
 *
 * `what` names the call, in the owner's language, because "a metering failure"
 * is a word about our plumbing and they are being told about their money.
 */
export function competitorMeteringSentence(input: { what: string; chargedUsd: number }): string {
  const head = `We stopped ${input.what}: this run was superseded while it was in progress.`;
  // An envelope claiming zero has no charge to speak about.
  if (input.chargedUsd <= 0) return head;
  return (
    `${head} The ${usd(input.chargedUsd)} the provider charged reached no record of ours, ` +
    `so this site's spend for today reads lower than it really is.`
  );
}

/**
 * A CHARGE FOR SOMETHING WE COULD NOT USE, SAID IN THE SAME BREATH.
 *
 * Three paths in this seam pay the vendor and then throw the answer away: a
 * refusing envelope that priced itself, a task refused inside a `20000`
 * envelope, and a reply about the wrong site. On every one of them the money is
 * real and already on the ledger, and the sentence used to mention none of it —
 * so the owner's next look at their spend held a figure with no story attached
 * to it. Seam 1 sets the standard (`refusedCharged` / `refusedChargedUsd`, told
 * to the owner in those words); this is the same clause for this seam.
 *
 * WHAT THIS CALL COST, AND NOT WHAT THE DAY COST. It used to close with the
 * day's running total too, which made it the second clause in one paragraph
 * claiming to state the whole day. The day's total is the day's, said once by
 * `dayTotalSentence` after everything has spent; this clause says only that
 * this charge is inside it.
 */
export function chargedAnywayClause(input: { chargedUsd: number }): string {
  if (!(input.chargedUsd > 0)) return '';
  return (
    ` The provider charged ${usd(input.chargedUsd)} for it anyway, and that is counted in ` +
    `this site’s spend for today.`
  );
}

export type CompetitorScanVerdict =
  | { action: 'proceed'; usdMax: number }
  | { action: 'abort'; sentence: string };

/**
 * The manual §3.3 gate, applied to this call rather than to a SERP batch.
 *
 * It is a separate function from `preflightRankBatch` and a separate SENTENCE
 * for one reason: an owner reading "we did not run today's position check"
 * about a competitor lookup would go looking for missing rankings that are
 * sitting right there. Same two conditions, same ceiling, same balance
 * multiple — CVL-86's per-tenant cap covers the tenant's whole day, this call
 * included, so nothing new is capped here.
 */
export function preflightCompetitorScan(input: {
  usdMax: number;
  capUsd: number;
  daySpendUsd: number;
  capIsPlatformDefault?: boolean;
  balanceUsd: number;
}): CompetitorScanVerdict {
  // The arithmetic is `budgetGate`'s, once, because it is about money; the
  // sentences below stay this seam's own, because an owner reading the rank
  // batch's wording here would go looking for missing rankings.
  const gate = budgetGate({
    usdMax: input.usdMax,
    capUsd: input.capUsd,
    daySpendUsd: input.daySpendUsd,
    balanceUsd: input.balanceUsd,
  });
  const headroomUsd = gate.headroomUsd;
  if (gate.action === 'abort' && gate.reason === 'ceiling') {
    const whose = whoseDailyLimit(input.capIsPlatformDefault);
    return {
      action: 'abort',
      sentence:
        `Looking up who else ranks for this site's keywords would cost up to ` +
        `${usd(input.usdMax)} and ${usd(Math.max(0, headroomUsd))} is left of the ` +
        `${usd(input.capUsd)} ${whose}, so we did not buy it.`,
    };
  }
  if (gate.action === 'abort') {
    return {
      action: 'abort',
      sentence:
        `Looking up who else ranks for this site's keywords would cost up to ` +
        `${usd(input.usdMax)} and the search-data account holds ` +
        `${usd(input.balanceUsd)} — less than ${BALANCE_MULTIPLE} times that — so we did not ` +
        `buy it.`,
    };
  }
  return { action: 'proceed', usdMax: input.usdMax };
}
