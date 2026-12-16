import {
  SEO_RANK_BATCH_RUN_TYPE,
  addRunCostWithinBudget,
  dailyOperatorSpend,
  listCompetitors,
  operatorCostCap,
  recordCompetitorSuggestions,
  holdPlatformSpend,
  releasePlatformSpend,
  spendBlockReason,
  type BudgetedMeterResult,
  type PgDriver,
} from '@convertlyft/db';
import { recordVendorCall } from '../vendor-calls.mjs';
import { dataForSeoAccount } from './dataforseo-account';
import { dataForSeoGet, dataForSeoPost } from './dataforseo-client';
import { LABS_STALE_AFTER_DAYS } from './dataforseo-rank';
import {
  competitorStopSentence,
  refusalCostUsd,
  scanFailureStatus,
  type CompetitorScanFailure,
} from './dataforseo-competitors-refusal';
import {
  COMPETITORS_DOMAIN_PATH,
  COMPETITOR_SUGGESTION_LIMIT,
  LABS_STATUS_PATH,
  chargedAnywayClause,
  competitorMeteringSentence,
  labsCompetitorsPrice,
  labsDatabaseDate,
  preflightCompetitorScan,
  readCompetitorSuggestions,
  type CompetitorsDomainItem,
} from './dataforseo-competitors';

/**
 * CVL-96 S8b seam 2 — BUYING the competitor suggestions, once the free calls
 * have said it is worth buying.
 *
 * The order is the manual's ceiling procedure (§3) with one addition of its
 * own, and the addition is the interesting part:
 *
 *   free status → has the database even MOVED? → free pre-flight → price map
 *   → ceiling gate → one paid POST → meter the envelope → persist → read back
 *
 * THE FIRST STEP IS FREE AND IT IS WHAT STOPS US SELLING THE SAME ROW SEVEN
 * TIMES. Labs is an in-house database that refreshes WEEKLY (manual §2), so a
 * daily competitor refresh buys an identical answer six days in seven — the
 * same mistake the manual names for backlinks, where a weekly pull "returns
 * unchanged data three weeks in four and reporting 'no new referring domains'
 * as a finding is noise dressed as insight". `/dataforseo_labs/status` states
 * the database's own update date and costs nothing (MEASURED 2026-08-16 on the
 * live account: envelope `cost: 0`), so it is asked first, and when the stored
 * rows already carry that date nothing is bought at all.
 *
 * Spend meters through CVL-86 like everything else: `operator_runs.cost_usd`
 * via `addRunCostWithinBudget`, under the tenant's own
 * `operator_daily_cost_cap_usd`. No second ceiling and no second ledger.
 *
 * AND THE METER'S ANSWER IS READ. `addRunCost` fences its UPDATE on
 * `status = 'running' AND attempt = $2`, so a run superseded, finished or
 * reclaimed mid-spend takes NO charge — the same fence seam 1 ends as
 * `metering_failure`. Discarding that answer and quoting the vendor's reply
 * back to the owner asserts a ledger entry that does not exist: the money left
 * the account, the daily stop is short by it, and the sentence says the lookup
 * cost what nothing recorded. Every charge this file makes goes through the
 * one `meter` closure below for that reason.
 *
 * WHAT THIS FILE MAY SAY ABOUT MONEY IS THIS CALL'S OWN CHARGE, AND NOT THE
 * DAY'S. The day belongs to the day: this scan runs after the rank batch has
 * already spent, so two halves each reading `dailyOperatorSpend` and each
 * narrating it delivered one summary stating the day twice, at two different
 * figures, both closing "as the providers billed it". `dayTotalSentence`
 * (`dataforseo-rank-run.ts`) states it once, from a read taken after both
 * halves have finished spending.
 */

/**
 * The four failure classes live in `dataforseo-competitors-refusal.ts` with the
 * ladder that produces them and the sentences that name them — `halted_tenant`
 * among them, because an account that stopped serving us means today's data is
 * MISSING and never "unchanged" (manual §1).
 */
export type CompetitorScanStatus =
  | 'refreshed'
  | 'unchanged'
  | 'halted_budget'
  | CompetitorScanFailure;

export interface CompetitorScanOutcome {
  status: CompetitorScanStatus;
  /** How many competitor rows this tenant now has, READ BACK from the table. */
  known: number;
  /**
   * What the ENVELOPES said they charged, summed over every call this scan
   * made. It is the vendor's statement of the bill and nothing more — on its
   * own it is not evidence that anything recorded it, which is the whole
   * distinction the field beside it exists to keep.
   */
  chargedUsd: number;
  /** Whether every one of those charges reached `operator_runs.cost_usd`.
   *  False is a metering hole, not a free call. */
  chargeRecorded: boolean;
  /**
   * This site's WHOLE search-data day, read back from `operator_runs` after
   * the last meter — the same figure and the same source as seam 1's
   * `dayCostUsd`. Null when nothing was bought, because then nothing was read.
   *
   * NOT FOR A SENTENCE HERE. Both halves of a run reading this and both
   * narrating it is the defect that made one summary state the day twice; the
   * runner states it once, from its own read, after both have returned. What
   * this field is for is evidence: a non-null value is the meter's own answer.
   */
  dayCostUsd: number | null;
  /** The Labs database's own update date, or null when it would not say. */
  labsUpdatedAt: string | null;
  sentence: string;
}

export interface CompetitorScanOptions {
  workspaceId: string;
  runDate: string;
  runId: string;
  attempt: number;
  targetDomain: string;
  locationCode: number;
  languageCode: string;
  limit?: number;
  capUsd?: number;
}

/** What the vendor puts in `result[0]` — the locale echo included, because
 *  §5(b) applies to a Labs lookup exactly as it does to a SERP: a valid
 *  location we did not ask for answers a different market and nothing errors. */
interface CompetitorsDomainResult {
  target?: string;
  location_code?: number;
  language_code?: string;
  items?: CompetitorsDomainItem[];
}

/** CVL-712: its one paid call holds its quote on the platform day (0539) from after its site check until its bill is
 *  metered, and lets go however it ends. */
export async function refreshCompetitorSuggestions(
  db: PgDriver,
  opts: CompetitorScanOptions,
): Promise<CompetitorScanOutcome> {
  const held: { hold?: string } = {};
  try {
    return await heldCompetitorScan(db, opts, held);
  } finally {
    await releasePlatformSpend(db, held.hold);
  }
}

async function heldCompetitorScan(
  db: PgDriver,
  opts: CompetitorScanOptions,
  held: { hold?: string },
): Promise<CompetitorScanOutcome> {
  const limit = opts.limit ?? COMPETITOR_SUGGESTION_LIMIT;
  const known = async (): Promise<number> =>
    (await listCompetitors(db, opts.workspaceId)).length;

  // THE ONE DOOR EVERY CHARGE GOES THROUGH, and the one place the meter's own
  // answer is read. `landed` false means the attempt fence refused the UPDATE:
  // the money is gone and no row holds it. `daySpendUsd` is `dailyOperatorSpend`
  // — a SELECT over `operator_runs` — and it is the only figure below that may
  // appear in a sentence about what this site has spent.
  let chargedUsd = 0;
  let chargeRecorded = true;
  let dayCostUsd: number | null = null;
  const meter = async (deltaUsd: number): Promise<BudgetedMeterResult | null> => {
    if (!(deltaUsd > 0)) return null;
    chargedUsd += deltaUsd;
    // 0265: the envelope is one vendor_calls row — the credit charge — before
    // the legacy figure lands on the run. The lane rides the batch's run type,
    // which is what the ledger has always named these weekly pulls.
    await recordVendorCall(db, {
      workspaceId: opts.workspaceId, vendor: 'dataforseo', feature: `run:${SEO_RANK_BATCH_RUN_TYPE}`, status: 'ok',
      costUsd: deltaUsd, costSource: 'vendor', meta: { lane: 'competitors', runId: opts.runId, attempt: opts.attempt },
    });
    const result = await addRunCostWithinBudget(db, {
      runId: opts.runId,
      attempt: opts.attempt,
      workspaceId: opts.workspaceId,
      runDate: opts.runDate,
      deltaUsd,
      capUsd: opts.capUsd,
    });
    if (!result.landed) chargeRecorded = false;
    dayCostUsd = result.daySpendUsd;
    return result;
  };

  const stop = async (
    status: CompetitorScanStatus,
    sentence: string,
    labsUpdatedAt: string | null = null,
  ): Promise<CompetitorScanOutcome> => ({
    status,
    known: await known(),
    chargedUsd,
    chargeRecorded,
    dayCostUsd,
    labsUpdatedAt,
    sentence,
  });

  // 1. FREE — AS THE ENVELOPE SAYS, NOT AS THE COMMENT DOES. It was MEASURED
  //    free on 2026-08-16, and a measurement recorded in a comment is not a
  //    field the runtime read: the day DataForSEO prices this GET (it prices
  //    every other Labs path), an unmetered charge on the free side of the
  //    budget gate would blind the account-wide backstop by exactly the amount
  //    asking first was supposed to save. So the envelope's own `cost` is
  //    metered like any other, and a charge that reaches no record stops the
  //    scan before it buys anything on top of it.
  let labsUpdatedAt: string | null = null;
  let statusCostUsd = 0;
  let statusError: unknown = null;
  try {
    const status = await dataForSeoGet<{ google?: { date_update?: string } }>(LABS_STATUS_PATH);
    labsUpdatedAt = labsDatabaseDate(status.results);
    statusCostUsd = status.costUsd;
  } catch (error) {
    // THE REFUSAL'S OWN PRICE COMES OFF THE REFUSAL. This used to be a `catch`
    // with nothing bound, under a comment asserting that "`dataForSeoGet`
    // throws rather than return an envelope whose `cost` is not a finite
    // number, so there is no figure here to record" — true of two of the four
    // throw sites and false of the other two. A 200 carrying `status_code:
    // 40501, cost: 0.003` is a charge we parsed, priced and dropped, and
    // dropping it is `envelope.cost ?? 0` written as control flow: the ledger
    // reads short, CVL-86's daily stop is blind by the difference, and the
    // sentence at the end still claims to state the day "as the providers
    // billed it".
    labsUpdatedAt = null;
    statusError = error;
    statusCostUsd = refusalCostUsd(error);
  }
  const statusMeter = await meter(statusCostUsd);
  if (statusMeter && !statusMeter.landed) {
    return stop(
      'metering_failure',
      competitorMeteringSentence({
        what: 'checking how old the provider’s competitor list is',
        chargedUsd: statusCostUsd,
      }),
      labsUpdatedAt,
    );
  }
  if (statusError !== null) {
    const failure = scanFailureStatus(statusError);
    // An ORDINARY refusal here is not fatal, and that has not changed: it only
    // makes the claim WEAKER, because every row written below gets a null date
    // which renders as "we cannot tell how old this is" and is kept away from
    // today's ranks. The other three are fatal for reasons that have nothing to
    // do with the date: a halted account cannot buy the lookup below and its
    // data is missing; drift pages; and a charge we cannot read must not be
    // followed by another one we can.
    if (failure !== 'failed') {
      return stop(
        failure,
        competitorStopSentence(failure) +
          chargedAnywayClause({ chargedUsd: statusCostUsd }),
        labsUpdatedAt,
      );
    }
  }

  // 2. FREE: has anything changed since we last read it? Labs refreshes weekly
  //    (LABS_STALE_AFTER_DAYS), and buying an unchanged database again would
  //    charge the owner for a row we already hold.
  const stored = await listCompetitors(db, opts.workspaceId);
  if (
    labsUpdatedAt !== null &&
    stored.length > 0 &&
    stored.every((row) => row.labsUpdatedAt === labsUpdatedAt)
  ) {
    // TWO DATES, AND MIGRATION 0048 SEPARATED THEM ON PURPOSE.
    // `labs_updated_at` is when the vendor's database last moved;
    // `labs_read_at` is when WE asked. The sentence used to print the first
    // under the second's description — "we last read it on {the vendor's
    // date}" — which is a clause naming a field it did not read. Both are said
    // now, each under its own name, and the read date is dropped entirely when
    // no row carries one rather than being borrowed from the other.
    const readAt = stored
      .map((row) => row.labsReadAt)
      .filter((value): value is string => value !== null)
      .sort()
      .at(-1);
    const asked =
      readAt === undefined
        ? 'Our own rows do not record when we last asked.'
        : `We last asked on ${readAt.slice(0, 10)}.`;
    return stop(
      'unchanged',
      `The search database behind these competitor suggestions has not moved since ` +
        `${labsUpdatedAt}, so we did not buy the same answer again. ${asked} It updates about ` +
        `every ${LABS_STALE_AFTER_DAYS} days.`,
      labsUpdatedAt,
    );
  }

  // 3. FREE: balance and the vendor's own live price map (manual §3.1).
  let account;
  try {
    account = await dataForSeoAccount();
  } catch (error) {
    // BOUND AND CLASSIFIED LIKE THE OTHER TWO, and deliberately not exempted
    // for being "the free call". `dataForSeoAccount` does not inspect the
    // envelope's own `status_code` today, so in practice this throw carries no
    // price and no halt flag — but that is a fact about a sibling module, and
    // reading a charge out of the error rather than out of a claim about which
    // calls can charge is the whole discipline this seam kept failing. If that
    // module learns to read its envelope, the charge lands on the ledger here
    // without anyone remembering to come back.
    const charged = refusalCostUsd(error);
    const refusalMeter = await meter(charged);
    if (refusalMeter && !refusalMeter.landed) {
      return stop(
        'metering_failure',
        competitorMeteringSentence({
          what: 'checking the search-data account before spending',
          chargedUsd: charged,
        }),
        labsUpdatedAt,
      );
    }
    const failure = scanFailureStatus(error);
    return stop(
      failure,
      (failure === 'failed'
        ? 'We could not check the search-data account before spending, so we did not look up who ' +
          'else ranks for this site.'
        : competitorStopSentence(failure)) +
        chargedAnywayClause({ chargedUsd: charged }),
      labsUpdatedAt,
    );
  }

  const quote = labsCompetitorsPrice(account.price, limit);
  if (!quote) {
    // The manual's ladder: a path missing from the price map is contract
    // drift, paged across every tenant — not a reason to spend at a number we
    // pinned once and did not re-check.
    return stop(
      'contract_drift',
      'We stopped before looking up competitors: the search-data provider no longer lists a ' +
        'price for that lookup.',
      labsUpdatedAt,
    );
  }

  const cap =
    opts.capUsd !== undefined
      ? { capUsd: opts.capUsd, isPlatformDefault: false }
      : await operatorCostCap(db, opts.workspaceId);
  const verdict = preflightCompetitorScan({
    usdMax: quote.usdMax,
    capUsd: cap.capUsd,
    capIsPlatformDefault: cap.isPlatformDefault,
    daySpendUsd: await dailyOperatorSpend(db, opts.workspaceId, opts.runDate),
    balanceUsd: account.balanceUsd,
  });
  if (verdict.action === 'abort') {
    return stop('halted_budget', verdict.sentence, labsUpdatedAt);
  }

  // CVL-712: the platform day, after the site's own check: refused before the vendor when the quote would cross it.
  const platform = await holdPlatformSpend(db, opts.workspaceId, quote.usdMax);
  if (!platform.hold) return stop('halted_budget', spendBlockReason(platform.block ?? 'platform'), labsUpdatedAt);
  held.hold = platform.hold;

  // 4. THE ONE PAID CALL.
  let posted;
  try {
    posted = await dataForSeoPost<CompetitorsDomainResult>(COMPETITORS_DOMAIN_PATH, [
      {
        target: opts.targetDomain,
        location_code: opts.locationCode,
        language_code: opts.languageCode,
        limit,
      },
    ]);
  } catch (error) {
    // LEDGER FIRST, AND FROM THE REFUSAL'S OWN FIGURE — the same §3.4 order the
    // success path below follows, for the same reason: a charge read and then
    // discarded because the request failed leaves money off the column CVL-86's
    // daily stop sums. Seam 1 closed this exact shape one file over
    // (`chargedForRefusing` in dataforseo-rank-batch.ts); this is that fix, on
    // the call that spends the most.
    const charged = refusalCostUsd(error);
    const refusalMeter = await meter(charged);
    if (refusalMeter && !refusalMeter.landed) {
      return stop(
        'metering_failure',
        competitorMeteringSentence({
          what: 'looking up who else ranks for this site',
          chargedUsd: charged,
        }),
        labsUpdatedAt,
      );
    }
    // AND THE REFUSAL IS CLASSIFIED, not flattened. A 40210 said "we could not
    // look it up today, so this list is the one we already had" — which tells
    // an owner whose account has run out of credit that nothing changed.
    const failure = scanFailureStatus(error);
    return stop(
      failure,
      competitorStopSentence(failure) + chargedAnywayClause({ chargedUsd: charged }),
      labsUpdatedAt,
    );
  }

  // 5. LEDGER FIRST (manual §3.4's own order), from the envelope and never the
  //    quote above. The quote was a prediction; this is the bill — and the
  //    meter's answer decides whether the bill is on the books at all.
  const postMeter = await meter(posted.costUsd);
  if (postMeter && !postMeter.landed) {
    // The fence seam 1 ends as `metering_failure`. Nothing is written under a
    // run that no longer owns it: the suggestion rows below would be evidence
    // attributed to an attempt the database has already moved past, and the
    // owner would be handed a list and a price neither of which any row holds.
    return stop(
      'metering_failure',
      competitorMeteringSentence({
        what: 'looking up who else ranks for this site',
        chargedUsd: posted.costUsd,
      }),
      labsUpdatedAt,
    );
  }

  if (posted.failedTasks.length > 0) {
    // Manual §1's "#1 trap": a 20000 envelope with the task refused inside it.
    // The envelope's cost is real and was metered a moment ago, so the clause
    // says so — seam 1's `refusedCharged` standard, which this seam sat below.
    return stop(
      'failed',
      'The search-data provider would not run that competitor lookup for this site today, so ' +
        'this list is the one we already had.' +
        chargedAnywayClause({ chargedUsd: posted.costUsd }),
      labsUpdatedAt,
    );
  }

  const result = posted.results[0];
  // §5(b) again, and it is the same rule: any VALID target or locale we did not
  // ask for answers a real question that is not ours, and nothing errors. Fail
  // closed on absence — a reply that will not say which site it is about cannot
  // be shown to be about this one.
  const echoed =
    result !== undefined &&
    typeof result.target === 'string' &&
    result.target.toLowerCase().replace(/^www\./, '') ===
      opts.targetDomain.toLowerCase().replace(/^www\./, '') &&
    result.location_code === opts.locationCode &&
    (result.language_code ?? '').toLowerCase() === opts.languageCode.toLowerCase();
  if (!echoed) {
    return stop(
      'failed',
      'The competitor lookup came back about a different site or a different market, so we did ' +
        'not use it. This list is the one we already had.' +
        chargedAnywayClause({ chargedUsd: posted.costUsd }),
      labsUpdatedAt,
    );
  }

  // [removed when published: a note that named a real site or a private business detail]
  const own = opts.targetDomain.toLowerCase().replace(/^www\./, '');
  const suggestions = readCompetitorSuggestions(result.items ?? [], labsUpdatedAt)
    .filter((s) => s.domain.toLowerCase().replace(/^www\./, '') !== own);
  await recordCompetitorSuggestions(db, opts.workspaceId, suggestions);

  // 6. READ BACK — THE LIST, out of a SELECT. It is the table's count, not the
  //    reply's: a write that did not land must not be reported as a list the
  //    owner has.
  //
  //    AND NOT THE DAY'S MONEY. This clause used to close with
  //    "Everything we ran for this site today has cost X so far ... as the
  //    providers billed it" — true of the moment it was read, and the SECOND
  //    such clause in the delivered summary, because the batch that ran before
  //    this scan had already said the same thing about a day this scan then
  //    spent more of. One fact, one statement: `dayTotalSentence` in
  //    `dataforseo-rank-run.ts` says it once, after every half has spent.
  //    `dayCostUsd` still travels on the outcome — it is evidence the meter
  //    landed — it is simply not this half's to narrate.
  const total = await known();
  const dated =
    labsUpdatedAt === null
      ? 'The provider did not say when its database was last updated, so we cannot tell you how ' +
        'old these figures are.'
      : `These come from the provider's search database, last updated ${labsUpdatedAt}.`;
  // CVL-86's stop, crossed BY THIS CALL and said out loud. The rows stay: the
  // money is spent and throwing away what it bought would not give it back.
  // The subject is named rather than left as "That": the day's figure this
  // clause used to follow is no longer beside it to be pointed at.
  const capped = postMeter?.halted
    ? ` That lookup used up today's limit for paid search data, so nothing more is bought for it today. ` +
      `It comes back at midnight, site time.` // CVL-446 #7: never the dollar cap
    : '';
  return {
    status: 'refreshed',
    known: total,
    chargedUsd,
    chargeRecorded,
    dayCostUsd,
    labsUpdatedAt,
    sentence:
      `We now hold ${total} ${total === 1 ? 'competitor' : 'competitors'} for this site. ` +
      `${dated} Nothing is tracked until you promote it: daily for the ones you care about most, ` +
      `weekly for the rest.${capped}`,
  };
}
