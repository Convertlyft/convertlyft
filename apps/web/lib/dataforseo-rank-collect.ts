import {
  normaliseCompetitorDomain,
  recordCompetitorSightings,
  recordRankOutcome,
  type CompetitorSightingInput,
  type PgDriver,
  type RankIntentRow,
} from '@convertlyft/db';
import { DataForSeoError, dataForSeoGet, isRetryableCode } from './dataforseo-client';
import {
  SERP_SE_DOMAIN,
  competitorsWithin,
  isParseFailure,
  itemTypesOn,
  questionsOn,
  rankOf,
  type SerpItem,
} from './dataforseo-rank';

/**
 * CVL-96 S8b — collection: turning one finished `task_get` into the one
 * sentence it is allowed to support.
 *
 * Split from the runner because the runner's job is money and this file's job
 * is truth. Everything here answers a single question — what may we say about
 * this tenant's site on the strength of this reply — and the answer is
 * `missing` far more often than a happy path would suggest:
 *
 *   refused task            → missing   (our call failed, not their ranking)
 *   still queued            → nothing yet, poll again
 *   parse failure (§1)      → missing   (the SERP existed, nothing parsed)
 *   WRONG MARKET (§5b)      → missing   (a valid locale we did not ask for)
 *   empty result            → not_seen  (we looked, we were charged, §1)
 *   target absent within N  → not_seen  (we bought N and looked at N)
 */

const TASK_GET_PATH = '/serp/google/organic/task_get/advanced';

export interface RankSighting {
  keyword: string;
  position: number;
  url: string | null;
}

export interface RankTally {
  ranked: RankSighting[];
  /** Absent within the depth we paid for. Not "not ranking". */
  notSeen: string[];
  /** We could not measure these today. */
  unmeasured: string[];
  /**
   * Stamped as posted, holding no task id AND CARRYING NO REFUSAL: a request
   * that left and was never answered at all. These sit inside `unmeasured` —
   * that is what they are — but the reason is a decision the runner made with
   * the owner's money, so it is counted separately and said separately.
   *
   * The refusal exclusion is load-bearing. A refusal the vendor CHARGED for
   * keeps its stamp and never gets a task id, so it landed in this bucket and
   * was described to the owner as a post "the provider never answered" that
   * "we collect for free as soon as the provider can tell us" — about a reply
   * the run had parsed and priced, and a task that was never created and will
   * never appear in `tasks_ready`. It is its own state below.
   */
  unknownPosts: number;
  /**
   * Keywords the provider refused per-task inside an OK envelope AT ITS OWN
   * STATED COST OF ZERO (manual §1). Read off `refused_status_code` with the
   * stamp lifted — which only a zero price lifts — so "it charged nothing for
   * them" names the field that made it true. Read off the row, not off a
   * counter, so the SECOND attempt of a day can still say it.
   */
  refused: number;
  /** Of those, the ones the manual calls weather (40202/40209/500xx): the
   *  same keyword will be accepted later, so it is not a fact about how this
   *  site is set up and must not be reported as one. */
  refusedRetryable: number;
  /**
   * Keywords the provider refused AND BILLED US FOR — a code recorded beside
   * a stamp that stayed on, which is what a non-zero `refused_cost_usd`
   * means. They are not buyable again today (they may be tasks the vendor is
   * charging for) and they are not collectable at all (no task was created),
   * and both halves of that are the owner's to be told.
   */
  refusedCharged: number;
  /** What those refusals cost, summed from `refused_cost_usd`. It is inside
   *  the envelope total that reached `operator_runs.cost_usd`, so it is inside
   *  the day's figure — which is the only reason the sentence may say so. */
  refusedChargedUsd: number;
  /** Refused with no price stated at all. Not free — unpriced. The stamp
   *  stays on for the same reason, and the sentence says we cannot show these
   *  were free rather than saying they were. */
  refusedUnpriced: number;
  /**
   * Keywords holding a task id that no acknowledgement was ever read for —
   * recovered from the free ready-list by tag. By construction the vendor
   * created and BILLED those tasks and we never saw the envelope, so their
   * charge is on the vendor's invoice and not on `operator_runs.cost_usd`:
   * above zero, the day's figure is a floor rather than the bill.
   *
   * `task_id IS NOT NULL AND market_verified = false` IS that state — the POST
   * path writes the id only after the acknowledgement passed `echoMismatch`,
   * and the tag-recovery path has no acknowledgement at all. Reading it here
   * rather than counting recoveries per invocation is what lets a later
   * attempt of the same day keep saying so.
   */
  unbilledRecovered: number;
}

/**
 * The report, read off the DATABASE and nothing else.
 *
 * It takes rows rather than the runner's own memory on purpose: if a status
 * write were lost, a tally over an in-memory array would still hand back a
 * tidy set of positions that nothing persisted. Pure, so the three buckets —
 * three genuinely different facts that are never merged — can be asserted
 * without a vendor or a clock.
 */
export function tallyRankRows(rows: readonly RankIntentRow[]): RankTally {
  const tally: RankTally = {
    ranked: [],
    notSeen: [],
    unmeasured: [],
    unknownPosts: 0,
    refused: 0,
    refusedRetryable: 0,
    refusedCharged: 0,
    refusedChargedUsd: 0,
    refusedUnpriced: 0,
    unbilledRecovered: 0,
  };
  for (const row of rows) {
    const wasRefused = row.refusedStatusCode !== null;
    if (row.postAttempted && row.taskId === null && !wasRefused) tally.unknownPosts += 1;
    if (wasRefused) {
      // THE STAMP IS THE PRICE, READ BACK. `markRankIntentsRefused` lifts
      // `post_attempted_at` only where the vendor priced the refusal at zero,
      // so a refusal still carrying its stamp is one we cannot call free — and
      // `refused_cost_usd` says which kind: a number the owner is shown, or
      // NULL, which is "the provider did not say".
      if (!row.postAttempted) {
        tally.refused += 1;
        if (isRetryableCode(row.refusedStatusCode!)) tally.refusedRetryable += 1;
      } else if (row.refusedCostUsd === null) {
        tally.refusedUnpriced += 1;
      } else {
        tally.refusedCharged += 1;
        tally.refusedChargedUsd += row.refusedCostUsd;
      }
    }
    if (row.taskId !== null && !row.marketVerified) tally.unbilledRecovered += 1;
    if (row.status === 'ranked' && row.position !== null) {
      tally.ranked.push({ keyword: row.keyword, position: row.position, url: row.resultUrl });
    } else if (row.status === 'not_seen') {
      tally.notSeen.push(row.keyword);
    } else {
      tally.unmeasured.push(row.keyword);
    }
  }
  return tally;
}

/** Free calls may be retried without spending anything. */
const RETRY_ATTEMPTS = 3;
const RETRY_BASE_MS = 1_000;

/** What `task_get/advanced` puts in `result[0]`. The locale fields are not
 *  decoration: §5(b) requires them to be checked against what we asked for,
 *  because any VALID locale tuple returns a genuinely different SERP and
 *  nothing errors. */
export interface SerpTaskResult {
  /**
   * WHICH QUERY THIS SERP ANSWERS — and the only field that says so. Manual
   * §6's asserted result-key list leads with it, and the vendor returns it on
   * every result.
   *
   * `localeMatches` proves which MARKET answered; it cannot prove which
   * QUESTION. Without this, the whole row→task binding rests on the vendor
   * echoing our `tag` back — an affordance the runner already treats as
   * load-bearing enough to page when it disappears, while discarding the free
   * cross-check that catches it being WRONG rather than absent.
   */
  keyword?: string;
  location_code?: number;
  language_code?: string;
  se_domain?: string;
  check_url?: string;
  items_count?: number;
  se_results_count?: number;
  items?: SerpItem[];
}

export interface CollectContext {
  workspaceId: string;
  targetDomain: string;
  depth: number;
  locationCode: number;
  languageCode: string;
  /**
   * CVL-96 seam 2 — the promoted competitor domains, read from
   * `seo_competitors` once per collection pass rather than carried in from the
   * runner. Empty is the ordinary state: a tenant who has promoted nobody has
   * no competitor rows written, which is different from having competitors who
   * were not found.
   *
   * COMPETITOR RANK IS FREE AND THIS IS WHY: the reply these are read from was
   * bought for the tenant's own position. No second SERP is purchased, and no
   * request of any kind is made on their account.
   */
  competitors: readonly string[];
  /** CVL-998: task_get failures this pass, by vendor status code ('transport' when there was none), for its log
   *  line. A failed fetch leaves the row outstanding, so without this count it left no trace at all. */
  getFailed?: Record<string, number>;
}

/** The vendor's status code of a failed call, or 'transport' when none came back. */
export function failureCode(error: unknown): string {
  return error instanceof DataForSeoError && error.statusCode ? String(error.statusCode) : 'transport';
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const retryable = error instanceof DataForSeoError && error.retryable;
      if (!retryable || attempt >= RETRY_ATTEMPTS - 1) throw error;
      await sleep(RETRY_BASE_MS * 2 ** attempt);
    }
  }
}

/**
 * MANUAL §5(b), the failure that produces a wrong answer instead of an error.
 * A valid `location_code`/`language_code` we did not ask for is accepted
 * silently and answers a real SERP from a different market. Nothing throws,
 * nothing looks broken, and the position lands in the tenant's history as
 * though it were theirs. So the reply is checked against the tuple stored on
 * the intent row, and a mismatch is DISCARDED rather than stored.
 *
 * MEASURED 2026-08-15 (sandbox): `task_get`'s own `tasks[].data` echo carries
 * only {api, function, se, se_type} — the request echo that includes `device`
 * exists on `task_post`, and is checked there. The RESULT carries
 * location_code, language_code, se_domain and check_url, which is what this
 * checks and what `check_url` then preserves as human-verifiable proof.
 *
 * `se_domain` is checked here and nowhere else that matters: it is the fourth
 * field §5(b) names, the request pins it (`SERP_SE_DOMAIN`), and a position
 * read off google.ae is not this tenant's rank however well the other three
 * agree.
 *
 * AND AN ABSENT `se_domain` IS NOT AGREEMENT. This read
 * `(serp.se_domain ?? SERP_SE_DOMAIN)`, so a reply that stopped naming the
 * Google it read was taken to have named ours — the one field of the four that
 * defaulted an absence into an affirmative claim about the tenant's rank. Its
 * two neighbours, `answersKeyword` and `echoMismatch`, already fail closed on
 * exactly this shape, and manual §6 asserts the key's PRESENCE for the same
 * reason. Seam 2 is what made it urgent rather than tidy: every competitor
 * position is extracted from this same reply, so one unnamed `se_domain` files
 * a whole page of positions — the tenant's and every rival's — into a market
 * nothing checked.
 */
export function localeMatches(serp: SerpTaskResult, ctx: CollectContext): boolean {
  return (
    serp.location_code === ctx.locationCode &&
    (serp.language_code ?? '').toLowerCase() === ctx.languageCode.toLowerCase() &&
    typeof serp.se_domain === 'string' &&
    serp.se_domain.toLowerCase() === SERP_SE_DOMAIN
  );
}

/**
 * Is this SERP about the keyword the row bought? Fail closed, like
 * `localeMatches`: a reply that names no keyword cannot be shown to be about
 * anything, and manual §6 asserts the key's presence for exactly that reason.
 *
 * What it catches is one mislabelled acknowledgement inside a 100-task batch:
 * `collectTask` fetches task-X for the row tagged Y, both were bought in the
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Case and surrounding space only — the vendor normalises neither reliably,
 * and neither changes which query was asked.
 */
export function answersKeyword(serp: SerpTaskResult, keyword: string): boolean {
  return (serp.keyword ?? '').trim().toLowerCase() === keyword.trim().toLowerCase();
}

/**
 * CVL-96 seam 2 — WHERE THE TRACKED COMPETITORS WERE ON THE PAGE WE BOUGHT.
 *
 * `competitorsWithin` does the looking, and it is used rather than reimplemented
 * for the reason it exists: it bounds on `rank_group` (the organic ordinal, so
 * a local pack above the fold cannot invent a drop), it drops non-organic
 * blocks, and it stops at the depth we PAID for. Everything past that depth is
 * something we did not buy, which is why the second branch below is `not_seen`
 * and there is no third one meaning "not ranking".
 *
 * A tracked domain equal to the tenant's own is skipped. `competitorsWithin`
 * [removed when published: a note that named a real site or a private business detail]
 * list would otherwise be told every day that they were not seen on their own
 * SERP — a false claim manufactured out of a typing mistake.
 *
 * `targetDomain` IS THE ROW'S, NOT THE RUN'S, and it is a parameter rather
 * than `ctx.targetDomain` for the same reason `rankOf` takes
 * `row.targetDomain ?? ctx.targetDomain` one call later: `seo_rank_targets`
 * holds one domain per workspace and overwrites it, so an owner who changed
 * the tracked domain between two attempts of the same day has rows bought for
 * the old domain being collected under a context naming the new one. Reading
 * the sweep against the run's option there excludes a site this page was never
 * about and does NOT exclude the one it was — so the owner's own former site,
 * kept on the list as a rival, is reported as a competitor position read off a
 * page it was the target of. Migration 0046 put the domain on the row to close
 * exactly this divergence; both callers have to use it or it is only half shut.
 */
export function competitorSightings(
  items: readonly SerpItem[],
  ctx: CollectContext,
  targetDomain: string,
): CompetitorSightingInput[] {
  const target = normaliseCompetitorDomain(targetDomain);
  const found = new Map(
    competitorsWithin(items, targetDomain, ctx.depth).map((sighting) => [
      sighting.domain,
      sighting,
    ]),
  );
  // SEO room rebuild (S5a): the map pack on the same bought page, by business
  // domain. Its own lane: a local position is never read as an organic one.
  const local = new Map<string, number>();
  for (const item of items as ReadonlyArray<SerpItem & { domain?: string; rank_group?: number }>) {
    if (item.type !== 'local_pack' || !item.domain || typeof item.rank_group !== 'number') continue;
    const domain = normaliseCompetitorDomain(item.domain);
    if (!domain || domain === target || local.has(domain)) continue;
    local.set(domain, item.rank_group);
  }
  const out: CompetitorSightingInput[] = [];
  const tracked = new Set<string>();
  for (const raw of ctx.competitors) {
    const domain = normaliseCompetitorDomain(raw);
    if (!domain || domain === target) continue;
    tracked.add(domain);
    const hit = found.get(domain);
    out.push(
      hit
        ? { domain, status: 'ranked', position: hit.position, url: hit.url, localPosition: local.get(domain) ?? null, title: hit.title, snippet: hit.snippet }
        : { domain, status: 'not_seen', position: null, url: null, localPosition: local.get(domain) ?? null },
    );
  }
  // EVERY OTHER DOMAIN on the page we already paid for (S5a), dated like the
  // rest. `untracked` is not a claim about rivals the owner chose; it is what
  // the competitor scoring reads, so no second SERP is ever bought for it.
  for (const [domain, hit] of found) {
    if (tracked.has(domain)) continue;
    out.push({ domain, status: 'untracked', position: hit.position, url: hit.url, localPosition: local.get(domain) ?? null, title: hit.title, snippet: hit.snippet });
  }
  for (const [domain, localPosition] of local) {
    if (tracked.has(domain) || found.has(domain)) continue;
    out.push({ domain, status: 'untracked', position: null, url: null, localPosition });
  }
  return out;
}

/**
 * Fetch one finished task and land exactly what it is allowed to say.
 * Returns true when the row is settled and may leave the outstanding set;
 * false means "not finished, ask again" — never "no ranking".
 */
export async function collectTask(
  db: PgDriver,
  ctx: CollectContext,
  row: RankIntentRow,
  taskId: string,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  let got;
  try {
    got = await withRetry(
      () => dataForSeoGet<SerpTaskResult>(`${TASK_GET_PATH}/${taskId}`),
      sleep,
    );
  } catch (error) {
    if (ctx.getFailed) ctx.getFailed[failureCode(error)] = (ctx.getFailed[failureCode(error)] ?? 0) + 1;
    return false; // Leave it outstanding: the stored id is good for 30 days.
  }
  if (got.pending.length > 0) return false; // Still in the queue.

  const settle = async (
    outcome: Parameters<typeof recordRankOutcome>[3],
  ): Promise<boolean> => {
    await recordRankOutcome(db, ctx.workspaceId, row.tag, outcome);
    return true;
  };

  // A refused task tells us nothing about the tenant's site — only about our
  // own call.
  if (got.failedTasks.length > 0) return settle({ status: 'missing' });

  const serp = got.results[0];
  if (!serp) {
    // The vendor completed the task and returned no rows. We looked, and we
    // were charged for looking (manual §1's `empty` state) — which is an
    // observation, not a failure. A reply that is neither `empty` nor a
    // result is ours to distrust.
    //
    // AND `not_seen` IS AN AFFIRMATIVE CLAIM about the tenant's site, so it
    // needs the market AND THE QUERY to have been checked somewhere. There is
    // no result here to check either against — an empty reply carries no
    // locale and no `keyword` — so the only evidence available is the POST
    // acknowledgement, which a row recovered by tag never had. On a row
    // carrying none, we know neither which market answered nor which question
    // it answered, and "not seen" would be a statement about their site
    // sourced from nothing.
    //
    // `marketVerified` is that acknowledgement, and it now covers both:
    // `echoMismatch` holds the echo against the row's keyword as well as its
    // locale, device and depth, and pages when the two disagree. Before it
    // did, the binding on this branch was the bare `tag` echo — present, and
    // never checked to be right — so one mislabelled acknowledgement inside a
    // batch filed one keyword's empty SERP as another keyword's absence.
    return got.emptyTasks.length > 0 && row.marketVerified
      ? settle({ status: 'not_seen', checkUrl: null })
      : settle({ status: 'missing' });
  }
  if (!localeMatches(serp, ctx)) return settle({ status: 'missing' });
  // Right market, wrong question. Discarded on the same rule and for the same
  // reason as §5(b)'s locale drift: it is a real SERP, and it is not an answer
  // about this row's keyword.
  if (!answersKeyword(serp, row.keyword)) return settle({ status: 'missing' });
  if (
    isParseFailure({
      itemsCount: serp.items_count ?? 0,
      seResultsCount: serp.se_results_count ?? 0,
    })
  ) {
    // The manual's fifth case: the SERP existed and nothing parsed. Ours.
    return settle({ status: 'missing' });
  }

  const checkUrl = serp.check_url ?? null;
  // GRADED AGAINST THE DOMAIN THE ROW WAS BOUGHT FOR, not the one the tenant
  // tracks now. `seo_rank_targets` holds one domain per workspace and
  // overwrites it, and `ctx.targetDomain` is that column as this run read it —
  // so an owner who changes the tracked domain between two attempts of the
  // SAME day had the first attempt's already-paid SERPs scored against a site
  // nobody looked for, and stored as "not seen in the top 20". The row carries
  // its own domain (migration 0046); the option is the fallback for rows
  // written before it did, and those are the only ones it grades.
  const gradedAgainst = row.targetDomain ?? ctx.targetDomain;
  const observation = rankOf(serp.items ?? [], gradedAgainst, ctx.depth);
  // What ELSE the owner is competing with on this page. Free — the SERP is
  // already bought and parsed — and read at the same point as the position, so
  // it carries the same guarantees: our market, our keyword, a page that
  // parsed. `itemTypesOn` has existed and been tested since CVL-96 with no
  // caller and nowhere to write to; migration 0108 is that place.
  const itemTypes = itemTypesOn(serp.items ?? []);
  // THE QUESTIONS ON THAT SAME PAGE (S24, migration 0176). The identical
  // argument 0108 made for the block types: this reply is bought, parsed and
  // already past every guard above, and a Page brief for a keyword with no
  // page has nothing of the owner's to work from. These were written by the
  // people searching, not by us.
  const questions = questionsOn(serp.items ?? []);
  // SEAM 2, AND ONLY HERE. Every guard above has already passed — the market
  // was ours (§5(b)), the reply answers this row's keyword, and the SERP
  // parsed (§1's fifth case). A competitor position read off a reply that
  // failed any of those is exactly as wrong as the tenant's own would be, so
  // it is written at the one point where all three are known good, and nowhere
  // else. Dated by the ROW's own run_date, because a carried-over reply may be
  // days old and stamping it with today's date invents a movement.
  await recordCompetitorSightings(
    db,
    ctx.workspaceId,
    { tag: row.tag, runDate: row.runDate, depth: row.depth },
    // Swept against the SAME domain the tenant's own position was graded
    // against, and never the run's option: one page, one target.
    competitorSightings(serp.items ?? [], ctx, gradedAgainst),
  );
  return observation.kind === 'ranked'
    ? settle({
        status: 'ranked',
        position: observation.position,
        url: observation.url,
        checkUrl,
        itemTypes,
        questions,
      })
    : settle({ status: 'not_seen', checkUrl, itemTypes, questions });
}
