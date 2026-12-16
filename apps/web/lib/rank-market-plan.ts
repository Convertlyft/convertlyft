import {
  RUN_OUTCOME_OF,
  type RankBatchStatus,
} from './dataforseo-rank-preflight';
import type { OperatorRunOutcome } from '@convertlyft/db';

/**
 * How a nightly run behaves when a site is tracked in more than one market.
 *
 * All of it is pure, and that is the point: the batch itself buys SERPs, sleeps
 * on a poll loop and meters money, none of which a test should have to stand up
 * to check that two markets are kept apart. What lives here is the part that
 * decides — which markets are due, which one the workspace-level halves ride,
 * and how N outcomes become the one row `finishRun` writes.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * York are two observations of two different searches. They are never summed,
 * never averaged, and never rendered as one line. `foldMarketRuns` therefore
 * folds STATUS and MONEY, which do combine, and CONCATENATES sentences, which
 * do not — each one labelled with the market it is about.
 */

/** The three columns that name a market. */
export interface RankMarketRef {
  locationCode: number;
  languageCode: string;
  device: string;
}

/**
 * How a market is named in owner-facing text.
 *
 * IT IS THE PROVIDER'S LOCATION CODE FOR NOW, AND THAT IS A STATED LIMIT. The
 * country NAMES live in `apps/web/src/dashboard/seo/locations.js`, which the
 * dashboard reads and this file cannot: it is plain JavaScript, and
 * `tsconfig.root.json` — which typechecks `scripts/rank-cron.ts` and everything
 * it reaches — has no `allowJs`. `getLocationLabel` in that module already
 * falls back to exactly this string for a code it does not hold, so the two
 * [removed when published: a note that named a real site or a private business detail]
 * change at the point the summary is rendered, not a change here.
 */
export function marketLabel(market: RankMarketRef): string {
  return `location ${market.locationCode}, ${market.languageCode}, ${market.device}`;
}

/**
 * The markets with something to buy tonight.
 *
 * A market an owner has added and not yet chosen keywords for is not a fault
 * and not an empty result — it is a market that is not due, and running it
 * would post nothing and charge nothing while putting a stop in the ledger.
 */
export function marketsWithKeywords<T extends { keywords: readonly string[] }>(
  markets: readonly T[],
): T[] {
  return markets.filter((market) => market.keywords.length > 0);
}

/**
 * The one market the WORKSPACE-LEVEL halves ride, or null.
 *
 * THIS IS A LIMIT, NOT A JUDGEMENT ABOUT WHICH MARKET MATTERS. The competitor
 * suggestion scan writes `seo_competitors`, which is keyed
 * `(workspace_id, domain)` and holds the vendor's Labs figures — avg position,
 * ETV, the Labs database date — in columns with no market on them. Running the
 * scan for a second market would overwrite the first market's figures with
 * numbers read in a different country, and nothing would raise an error. So it
 * runs for one market until that table carries a market of its own, and the
 * pick is the first row `rankMarkets` hands over: the Market the owner
 * CONFIRMED (S30, `is_primary`) when he has named one, and otherwise the first
 * in the store's stable order (location, then language, then device) so it is
 * the same market every night rather than whichever row came back first.
 */
export function primaryMarket<T>(markets: readonly T[]): T | null {
  return markets[0] ?? null;
}

/**
 * How severe a stop is, most severe first — the order the day's status folds
 * by. It is about what has to happen next, not about how bad it sounds:
 *
 *   contract_drift    a human has to look before this endpoint runs again, so
 *                     it is terminal for the run even if another market ran.
 *   metering_failure  money may have moved and we cannot read how much.
 *   failed            transport class; the day is claimable and will retry.
 *   halted_budget /   the ceiling bounds the TENANT, so a later market is
 *   halted_tenant     stopped by an earlier market's spend. The day must stay
 *                     claimable or that market is never bought at all.
 *   ran               nothing stopped.
 */
const STATUS_SEVERITY: readonly RankBatchStatus[] = [
  'contract_drift',
  'metering_failure',
  'failed',
  'halted_budget',
  'halted_tenant',
  'ran',
];

/** What one market's batch returned, reduced to what the fold needs. */
export interface MarketRun {
  market: RankMarketRef;
  status: RankBatchStatus;
  /** The market's own owner-facing sentence, composed from its own rows. */
  sentence: string;
  /** False when a charge this market made reached no row. */
  chargeRecorded: boolean;
  /** Tasks the vendor created and billed whose acknowledgement never reached us. */
  unbilledRecovered: number;
}

export interface FoldedMarketRuns {
  /** The most severe status any market reached. */
  status: RankBatchStatus;
  outcome: OperatorRunOutcome;
  /** True when the ledger is short somewhere: a charge that reached no row, or
   *  one the provider's reply did not put a readable figure on. */
  meteringHole: boolean;
  /** True when the day's spend figure is a FLOOR rather than the whole of it,
   *  and may not wear the provider's authority. */
  floor: boolean;
  /** True only when every market that was due actually ran. The
   *  workspace-level halves buy on top of the day's spend, so they may not run
   *  when any market has already decided we stop buying today. */
  everyMarketRan: boolean;
  /** Every market's sentence, each labelled with its market, in market order.
   *  Concatenated and never merged: two markets are two findings. */
  sentence: string;
  /** The sentence of the market whose money we cannot account for, labelled.
   *  Empty when there is no hole. */
  holeSentence: string;
}

function moreSevere(a: RankBatchStatus, b: RankBatchStatus): RankBatchStatus {
  return STATUS_SEVERITY.indexOf(a) <= STATUS_SEVERITY.indexOf(b) ? a : b;
}

function hasHole(run: MarketRun): boolean {
  return !run.chargeRecorded || run.status === 'metering_failure';
}

export function foldMarketRuns(runs: readonly MarketRun[]): FoldedMarketRuns {
  // No market had anything to buy. The caller has already refused loudly for a
  // workspace that tracks nothing; reaching here with an empty list means the
  // markets were read and none was due, and reporting that as a published run
  // would put a success in the ledger for a night nobody measured.
  if (runs.length === 0) {
    return {
      status: 'failed',
      outcome: RUN_OUTCOME_OF.failed,
      meteringHole: false,
      floor: false,
      everyMarketRan: false,
      sentence: '',
      holeSentence: '',
    };
  }
  const status = runs.reduce<RankBatchStatus>(
    (worst, run) => moreSevere(worst, run.status),
    'ran',
  );
  const meteringHole = runs.some(hasHole);
  const hole = runs.find(hasHole);
  return {
    status,
    // A hole is `failed` whatever else happened: the money left the account and
    // the day's ledger is short by exactly that much, which is the one state
    // the run row must not close clean on.
    outcome: meteringHole ? 'failed' : RUN_OUTCOME_OF[status],
    meteringHole,
    floor: meteringHole || runs.some((run) => run.unbilledRecovered > 0),
    everyMarketRan: runs.every((run) => run.status === 'ran'),
    sentence: runs
      .filter((run) => run.sentence)
      .map((run) => `${marketLabel(run.market)}: ${run.sentence}`)
      .join(' '),
    holeSentence: hole ? `${marketLabel(hole.market)}: ${hole.sentence}` : '',
  };
}
