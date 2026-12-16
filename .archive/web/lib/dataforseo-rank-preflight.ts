import 'server-only';
import type { OperatorRunOutcome } from '@convertlyft/db';

/**
 * CVL-96 S8b — the rank batch's gate and its words.
 *
 * Split from the runner (`dataforseo-rank-batch.ts`) because these two jobs
 * have opposite shapes: everything here is pure, so the two decisions that
 * actually matter — do we spend, and what do we tell the owner — can be
 * tested exhaustively without a vendor, a database or a clock.
 *
 * Nothing in this file may originate a number. Every figure in every
 * sentence arrives as an argument, sourced from the vendor's own live price
 * map, the vendor's account balance, or our ledger of vendor envelopes.
 */

/**
 * The balance must cover the run several times over, not merely once. The
 * DataForSEO account is shared by every tenant, so a balance that exactly
 * covers today's run leaves nothing for the tenants whose cron fires after
 * ours. Three times is the operator manual's figure
 * (`.claude/skills/cvl-seo-operator/reference/dataforseo.md` §3.3).
 */
export const BALANCE_MULTIPLE = 3;

/**
 * MONEY IN WORDS, AND THE ONLY WAY THIS SEAM WRITES A FIGURE DOWN.
 *
 * THE DECIMALS FOLLOW THE MAGNITUDE, because everything this seam bills at is
 * spread over four orders. A two-keyword depth-20 batch is $0.0024, one
 * competitor lookup is $0.012 plus $0.00012 a row, a 200-keyword day is
 * $0.2544, and the account holds $48.43. A fixed width is wrong for all but one
 * of those: two decimals showed ten refused keywords billed at $0.012 as
 * "$0.01" — 17% under, in the clause whose whole job is to state that charge and
 * say it is inside the day's total. So decimals grow until what is printed IS
 * the figure rather than a rounding of it downward, and stop at eight, past
 * which `toFixed` reports float noise as money.
 *
 * ONE FUNCTION, BECAUSE IT IS ONE KIND OF QUANTITY. There were two — this and
 * seam 2's `usdQuote`, which existed only because `usd` rounded a $0.0144 call
 * to "$0.01" — and a paragraph composed by both halves of a rank run printed
 * "$0.24" and "$0.2400" for the same day. Growing the decimals is the rule
 * `usdQuote` was written for, so applying it here left `usdQuote` with no
 * remaining difference but trailing zeros, and it is gone.
 */
export function usd(value: number): string {
  let decimals = 2;
  while (decimals < 8 && Number(value.toFixed(decimals)) !== Number(value.toFixed(8))) {
    decimals += 1;
  }
  return `$${value.toFixed(decimals)}`;
}

/**
 * THE GATE ITSELF, ONCE, BECAUSE IT IS ABOUT MONEY.
 *
 * Three callers now refuse to spend on the same two conditions — the rank
 * batch, the competitor scan and the backlink pull — and each of them says a
 * different sentence about it, deliberately: an owner reading "we did not run
 * today's position check" about a competitor lookup would go hunting for
 * rankings that are sitting right there. The WORDS being three is correct; the
 * arithmetic being three would be a third copy of a decision about a ceiling,
 * and the review rule on this board is that money is never duplicated.
 *
 * So the decision and the figures it turned on live here, and each caller
 * composes its own clause from them. Nothing about the existing two sentences
 * changes — `preflightRankBatch` and `preflightCompetitorScan` are asserted
 * verbatim by tests 99, 114 and 124-125, which is what makes this extraction
 * provable rather than merely tidy.
 */
export type BudgetGateVerdict =
  | { action: 'proceed'; headroomUsd: number }
  | { action: 'abort'; reason: 'ceiling'; headroomUsd: number }
  | { action: 'abort'; reason: 'balance'; headroomUsd: number };

export function budgetGate(input: {
  /** The MOST the call can cost, from the vendor's live price map. */
  usdMax: number;
  capUsd: number;
  daySpendUsd: number;
  balanceUsd: number;
}): BudgetGateVerdict {
  const headroomUsd = input.capUsd - input.daySpendUsd;
  if (input.usdMax > headroomUsd) return { action: 'abort', reason: 'ceiling', headroomUsd };
  if (input.balanceUsd < input.usdMax * BALANCE_MULTIPLE) {
    return { action: 'abort', reason: 'balance', headroomUsd };
  }
  return { action: 'proceed', headroomUsd };
}

/** Whose limit it is. The sentence must not credit an owner with a decision
 *  they never made, and three callers were spelling that out identically. */
export function whoseDailyLimit(capIsPlatformDefault?: boolean): string {
  return capIsPlatformDefault
    ? 'daily limit we apply to this site'
    : 'daily limit set for this site';
}

export interface PreflightInput {
  /** From quoteSerpBatch, built on the vendor's live price map. */
  predictedUsd: number;
  /**
   * CVL-86 S3's per-tenant ceiling — `workspaces.operator_daily_cost_cap_usd`,
   * or the platform net when the owner has not set one. It bounds the
   * TENANT'S WHOLE DAY, this batch and the operator's own LLM spend together,
   * which is the only kind of ceiling that actually bounds anything.
   *
   * The manual §3.3 states the same test against a MONTH-to-date figure. We
   * run it against the day, and name the disagreement rather than build a
   * second ceiling beside the shipped one: the budget stop that halts a run
   * mid-flight is CVL-86's, it is metered per tenant-calendar day, and a
   * monthly ceiling that the stop cannot see would be decorative.
   */
  capUsd: number;
  /** Already spent by this tenant today, summed from operator_runs.cost_usd. */
  daySpendUsd: number;
  /** True when `capUsd` is the platform net rather than a number the owner
   *  chose — the sentence must not credit them with a decision they never
   *  made. */
  capIsPlatformDefault?: boolean;
  /** From the free `GET /appendix/user_data` pre-flight. */
  balanceUsd: number;
}

export type PreflightVerdict =
  | { action: 'proceed'; predictedUsd: number; headroomUsd: number }
  | { action: 'abort'; reason: 'ceiling' | 'balance'; sentence: string };

/**
 * The manual's step 3, and the whole point of steps 1 and 2: refuse BEFORE
 * spending, on either of two conditions — the tenant's own ceiling has no
 * room left for this run, or the shared account balance would not survive it
 * three times over.
 */
export function preflightRankBatch(input: PreflightInput): PreflightVerdict {
  const gate = budgetGate({
    usdMax: input.predictedUsd,
    capUsd: input.capUsd,
    daySpendUsd: input.daySpendUsd,
    balanceUsd: input.balanceUsd,
  });
  const headroomUsd = gate.headroomUsd;
  if (gate.action === 'abort' && gate.reason === 'ceiling') {
    const whose = whoseDailyLimit(input.capIsPlatformDefault);
    return {
      action: 'abort',
      reason: 'ceiling',
      // WHAT WE DID NOT BUY, and nothing about what the day holds. A resumed
      // run aborts here with a hundred keywords already bought and waiting to
      // be collected for free — `outcomeTail` says what became of those,
      // after the database has been read.
      sentence:
        `Today's position check would cost ${usd(input.predictedUsd)} and ` +
        `${usd(Math.max(0, headroomUsd))} is left of the ${usd(input.capUsd)} ${whose}, ` +
        `so we did not buy it.`,
    };
  }
  if (gate.action === 'abort') {
    return {
      action: 'abort',
      reason: 'balance',
      sentence:
        `Today's position check would cost ${usd(input.predictedUsd)} and the search-data ` +
        `account holds ${usd(input.balanceUsd)} — less than ${BALANCE_MULTIPLE} times the ` +
        `run — so we did not buy it.`,
    };
  }
  return { action: 'proceed', predictedUsd: input.predictedUsd, headroomUsd };
}

/**
 * Why the batch stopped. `halted_budget` is CVL-86's own word for a run that
 * stopped rather than spend past the tenant's ceiling, and it is reused here
 * on purpose — a second vocabulary for the same event is how two systems end
 * up disagreeing about whether a tenant was stopped. `halted_tenant` is the
 * manual's separate case (40200/40210, or a price that moved past our quote):
 * the money is the VENDOR's, not the tenant's ceiling, and it also lands as
 * CVL-86's `halted_budget` outcome because both mean "we refused to spend".
 */
export type RankBatchStatus =
  | 'ran'
  | 'halted_budget'
  | 'halted_tenant'
  | 'contract_drift'
  | 'metering_failure'
  | 'failed';

/** How a stopped batch lands on CVL-86's run row. A ceiling refusal and a
 *  vendor payment wall are both `halted_budget` — claimable again once the
 *  owner acts. Contract drift is `aborted_script`: terminal, because a human
 *  has to look before this endpoint runs again. */
export const RUN_OUTCOME_OF: Record<RankBatchStatus, OperatorRunOutcome> = {
  ran: 'published',
  halted_budget: 'halted_budget',
  halted_tenant: 'halted_budget',
  contract_drift: 'aborted_script',
  metering_failure: 'failed',
  failed: 'failed',
};

/**
 * WHAT THE DAY'S KEYWORDS ACTUALLY CAME TO, appended to every stop reason by
 * the report — after the database has been read, and never before.
 *
 * It used to be baked into each reason as a flat "Today's positions are
 * missing, not unchanged", which is true of a run that stopped before buying
 * anything and false of every resumed one. A mid-batch halt leaves the day
 * over its ceiling with a hundred keywords already bought; the next attempt's
 * pre-flight refuses to buy the last twenty — correctly — and collection then
 * lands all hundred positions, free, because they were already paid for. The
 * returned object carried a hundred positions and a sentence denying them.
 *
 * A stop is a decision about what we would not BUY. What the day HOLDS is a
 * separate fact, and only the database knows it.
 */
export function outcomeTail(input: {
  ranked: number;
  notSeen: number;
  unmeasured: number;
  depth: number;
}): string {
  const measured = input.ranked + input.notSeen;
  if (measured === 0) return "Today's positions are missing, not unchanged.";
  const seen = [
    input.ranked > 0 ? `${input.ranked} showing in the top ${input.depth}` : null,
    input.notSeen > 0 ? `${input.notSeen} not seen in the top ${input.depth}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  const head =
    `We did collect the ${measured} ${measured === 1 ? 'keyword' : 'keywords'} already ` +
    `paid for: ${seen}.`;
  return input.unmeasured > 0
    ? `${head} The other ${input.unmeasured} are missing, not unchanged.`
    : `${head} Nothing is missing.`;
}

/**
 * Why the batch stopped, composed here in plain language — never the
 * vendor's own error text, which is operator diagnostics.
 *
 * None of these says what became of the day's keywords: that is
 * `outcomeTail`'s sentence, and it is appended by the report, which is the
 * only place the answer is known.
 */
export function stopSentence(status: RankBatchStatus, detail?: string): string {
  switch (status) {
    case 'metering_failure':
      // No figure reached this path — the envelope carried no readable cost
      // at all, so there is genuinely nothing to record. When a figure DID
      // arrive, `meteringStopSentence` is the one that may speak.
      return detail
        ? `We stopped today's position check: ${detail}, and we do not record a spend we cannot ` +
            `read.`
        : "We stopped today's position check: the provider's reply did not say what the call " +
            `cost, and we do not record a spend we cannot read.`;
    case 'contract_drift':
      return detail
        ? `We stopped today's position check: ${detail}.`
        : "We stopped today's position check: the search-data provider's interface no longer " +
            `answers the way we depend on.`;
    case 'halted_tenant':
      return detail
        ? `We stopped today's position check because ${detail}. We will not spend more than we ` +
            `quoted without asking.`
        : "We stopped today's position check because the search-data account would not accept it.";
    default:
      return detail ?? "We could not complete today's position check.";
  }
}

/**
 * A metering failure where the envelope's own total WAS readable — which is
 * the ordinary case, because the manual §3.4 assertion compares two figures
 * and the one it distrusts is still a figure. The ledger is written first
 * (the money left the account), so the sentence may no longer say "we do not
 * record a spend we cannot read": we read it, we recorded it, and what we
 * could not do is check it.
 */
export function meteringStopSentence(input: {
  /** Owner-safe reason, composed by the check that failed. */
  reason: string;
  /** What the envelope said it charged. From the envelope, never a table. */
  chargedUsd: number;
  /** Whether that charge reached this site's spend for the day. */
  recorded: boolean;
}): string {
  const head = `We stopped today's position check: ${input.reason}.`;
  // An envelope claiming zero has no charge to speak about; the reason
  // already says the reply disagreed with itself.
  if (input.chargedUsd <= 0) return head;
  return input.recorded
    ? `${head} We have counted the ${usd(input.chargedUsd)} it did charge against this site's ` +
        `daily limit, but nothing in the reply confirms it, so we stopped rather than buy more.`
    : `${head} The ${usd(input.chargedUsd)} it charged reached no record of ours, so this site's ` +
        `spend for today reads lower than it really is.`;
}

/**
 * What a completed run says. The three buckets are three different facts and
 * they are never merged: showing in the top N, absent within the N we PAID
 * for, and not measurable today. The last one is ours, not the site's.
 *
 * IT DOES NOT STATE THE DAY'S TOTAL, and it used to. The batch is one half of
 * a run that can spend twice — the competitor scan spends AFTER it, on the one
 * day in seven that scan is due — so a `dailyOperatorSpend` read taken here is
 * invalidated by this run's own later spending. The day's total is a property
 * of the DAY, stated once by `dayTotalSentence` in the runner, from a read
 * taken after both halves have finished spending. What this function still
 * carries is the half of the story only it knows: that an unbilled recovery
 * makes whatever that figure turns out to be a FLOOR.
 */
export function batchSentence(input: {
  ranked: number;
  notSeen: number;
  unmeasured: number;
  total: number;
  depth: number;
  /**
   * Keywords this run recovered from an earlier attempt by matching the tag
   * in the free ready-list. Each one is, by construction, a task the vendor
   * created and BILLED whose acknowledgement never reached us — so its charge
   * is not on `operator_runs.cost_usd` and the day's figure is a floor rather
   * than the bill. Printing that figure under "as the providers billed it" on
   * such a day is a real number under a false label, which this module treats
   * as identical to an invented one.
   *
   * "By construction" is load-bearing and had to be MADE true twice. The
   * metering failures used to abort before writing their chunk's task ids, so
   * a later attempt reclaimed tasks whose charge WAS on the ledger and said
   * the provider had never told us about it. The first fix wrote the ids
   * before the §3.4 assertion's abort and claimed the enumeration was then
   * complete — it was not: the ATTEMPT FENCE also returned early, and it
   * lands `metering_failure` → `failed`, which IS claimable, so the next
   * attempt did exactly that. Both now attach before returning. What is left
   * is the echo mismatch, which is `aborted_script` — terminal, never
   * re-attempted, so its ids are never reclaimed by tag.
   */
  unbilledRecovered: number;
  /**
   * Keywords the provider itself REFUSED inside an otherwise-OK envelope
   * (manual §1's "#1 trap"), at its own stated cost of zero. They are inside
   * `unmeasured`, but the reason is not ours and not the site's, and it
   * charged nothing for saying so. Above 2% of a batch the manual calls it a
   * WARN; to an owner it is simply a fact about their tracked list that no
   * other sentence here would carry.
   *
   * ZERO-COST ONLY. `tallyRankRows` counts a row here only when the pre-POST
   * stamp came off, and only a refusal the vendor priced at zero lifts it — so
   * "it charged nothing for them" below names the field that made it true
   * rather than assuming it.
   */
  refused: number;
  /**
   * Of those, the ones refused with a code the manual calls WEATHER — 40202
   * (2,000 req/min), 40209 (the 30-concurrent cap this module's own batching
   * predicts hitting), 500xx. The whole count used to be reported as "not
   * something it can check for this site as set up today", which is a claim
   * about the tenant's configuration; on a retryable code it is not merely
   * unsourced but wrong, because the same keyword will be accepted on the next
   * run. Two clauses, because they are two different facts.
   */
  refusedRetryable: number;
  /**
   * Keywords the provider refused AND BILLED FOR: a recorded code beside a
   * pre-POST stamp that stayed on. This is the state the never-repost fix
   * itself creates, and it had no sentence — so it fell through to the
   * unknown-post clause below and was described as a check "the provider never
   * answered" which "we collect for free as soon as the provider can tell us".
   * Both false, and false against fields the run had read: the provider
   * answered, with a code and a price, and no task exists to collect.
   */
  refusedCharged: number;
  /** What those refusals cost, summed from `refused_cost_usd` on the rows.
   *  It is inside the envelope total that was metered onto
   *  `operator_runs.cost_usd`, which is what lets the clause say the charge is
   *  inside the day's figure instead of quoting it twice. */
  refusedChargedUsd: number;
  /** Refused with no price stated. Not free — UNPRICED, and the clause says
   *  we cannot show it was free rather than saying it was. */
  refusedUnpriced: number;
  /**
   * Keywords an earlier attempt posted and got no answer we could match to
   * them. They are inside `unmeasured` — that is what they are — but "we could
   * not measure this" is not the whole truth about them, and the missing half
   * is a decision we made with the owner's money. It gets its own sentence.
   */
  unknownPosts: number;
}): string {
  const parts: string[] = [];
  if (input.ranked > 0) {
    parts.push(`${input.ranked} of ${input.total} keywords are showing in the top ${input.depth}.`);
  }
  if (input.notSeen > 0) {
    parts.push(`${input.notSeen} not seen in the top ${input.depth} — we did not look further.`);
  }
  if (input.unmeasured > 0) {
    parts.push(
      `${input.unmeasured} we could not measure today, so those are missing rather than unchanged.`,
    );
  }
  // THE TWO REFUSAL CLAUSES ARE SPLIT ON THE VENDOR'S OWN CODE. One is a fact
  // about how this site is tracked; the other is a fact about the provider's
  // afternoon. Saying the first about the second tells an owner their keyword
  // list is wrong when it is not.
  const terminalRefused = input.refused - input.refusedRetryable;
  if (terminalRefused > 0) {
    const n = terminalRefused;
    parts.push(
      `${n} of those the provider would not accept — it charged nothing for ` +
        `${n === 1 ? 'it' : 'them'}, so ${n === 1 ? 'that keyword is' : 'those keywords are'} ` +
        `not something it can check for this site as set up today.`,
    );
  }
  if (input.refusedRetryable > 0) {
    const n = input.refusedRetryable;
    parts.push(
      `${n} of those the provider could not take right now — it charged nothing for ` +
        `${n === 1 ? 'it' : 'them'}, and we will ask again on the next check.`,
    );
  }
  // THE PROVIDER CHARGED FOR SAYING NO. Its own clause, because the state is
  // terminal rather than a wait: no task was created, so nothing will ever
  // appear in the ready-list for these and there is nothing to collect later.
  if (input.refusedCharged > 0) {
    const n = input.refusedCharged;
    parts.push(
      `${n} of those the provider charged for and then refused: ` +
        `${usd(input.refusedChargedUsd)} for ${n === 1 ? 'a keyword' : 'keywords'} it did not ` +
        `check. That charge is inside today's figure below, and we will not send ` +
        `${n === 1 ? 'it' : 'them'} again today.`,
    );
  }
  if (input.refusedUnpriced > 0) {
    const n = input.refusedUnpriced;
    parts.push(
      `${n} of those the provider refused without saying what it charged, so we cannot show ` +
        `${n === 1 ? 'it was' : 'they were'} free. We will not send ${n === 1 ? 'it' : 'them'} ` +
        `again today, in case we have already paid for ${n === 1 ? 'it' : 'them'}.`,
    );
  }
  if (input.unknownPosts > 0) {
    const n = input.unknownPosts;
    // SUBJECT SLOT, then object slots. "so them may already be paid for" is
    // the sentence an owner stops trusting the number beside.
    const they = n === 1 ? 'it' : 'they';
    const them = n === 1 ? 'it' : 'them';
    // WHAT WE CAN SHOW, WHICH IS NOT THE PROVIDER'S SILENCE. This said "the
    // provider never answered" and promised collection "as soon as the
    // provider can tell us" — a claim about the vendor's behaviour and a
    // promise about a task, neither of which the bucket's own membership test
    // establishes. A refusal we could not attribute to a keyword lands here
    // too, and there the provider did answer. What every row in this bucket
    // has in common is narrower, and it is the thing the code read: a request
    // went out, and nothing came back that we could match to it.
    parts.push(
      `${n} of those we did not buy again: an earlier check was sent and no answer we could ` +
        `match to ${them} came back, so ${they} may already be paid for. We would rather leave ` +
        `${them} unmeasured for a day than charge you twice, and we collect ${them} for free if ` +
        `the provider can still tell us.`,
    );
  }
  // THE CAVEAT WITHOUT THE FIGURE. What is a floor and why is this function's
  // to say; what the floor IS belongs to the day, and `dayTotalSentence` says
  // it once, after the last thing that could raise it has spent.
  if (input.unbilledRecovered > 0) {
    const n = input.unbilledRecovered;
    parts.push(
      `We cannot give you today's full spend for this site. ${n} ` +
        `${n === 1 ? 'keyword came' : 'keywords came'} back from an earlier attempt whose reply ` +
        `never reached us, so the provider charged for ${n === 1 ? 'it' : 'them'} and never told ` +
        `us how much.`,
    );
  }
  return parts.join(' ');
}
