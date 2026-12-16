import {
  SEO_RANK_BATCH_RUN_TYPE,
  addRunCostWithinBudget,
  laneDue,
  type PgDriver,
} from '@convertlyft/db';
import { recordVendorCall } from '../vendor-calls.mjs';
import { mentionRows, rawReplyForStorage } from '../ai-mention-rule.mjs';
import { LLM_MENTIONS_SEARCH_PATH } from '../seo-client.mjs';
import { aiRetryState } from '../seo-ai-retry.mjs';
import { LIVE_QUESTIONS, RESPONSES_MAX_TOKENS, isSiteHost, namesSite, RESPONSES_MODEL, RESPONSES_PATH, SCRAPER_PATH, liveQuestion, liveSentence, responsesRow, scraperRow, type LiveRow } from '../ai-live-read.mjs';
import { US_ENGLISH, aiLocation, isoOfLocation } from '../seo-ai-locations.mjs';
import { dataForSeoPost } from './dataforseo-client';

// CVL-446 #16d (owner decisions 2026-10-23): the monthly read now ASKS the assistants live on the site's top 10 money
// searches (ChatGPT, and GPT-5 mini with web search), in the site's own market; the passive tracked-prompt panel is read
// only for United States / English. See ai-live-read.mjs for why and for the cited / named rule. The notes below on
// the passive pull still hold for that one read.

/**
 * S20 — THE AI VISIBILITY LANE, ONCE A MONTH, ON THE TENANT'S EXISTING SLOT.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS AT ALL
 * ────────────────────────────────────────────────────────────────────────────
 * The ticket asked for four lanes on two cadences and three of them had a
 * runner. This one had a BUTTON: `refresh-ai-visibility` in
 * `seo-actions-paid.mjs`, reachable only by an owner pressing it. So "make AI
 * visibility monthly" was never a gate to add — the vendor call had to come
 * across the seam S34 named, from the SEO service's own `.mjs` client to the
 * typed facade over the one transport (`lib/dataforseo-client.ts`), which is
 * the side the crons can reach.
 *
 * IT RIDES THE RANK RUN, exactly as the backlink profile and the link gap do.
 * No new run type, no new cron entry, no second scheduler: the weekly slot is
 * how often we may LOOK, and the calendar month below is how often there is
 * anything new to look at. Adding a fourth Railway service to ask one question
 * a month would be a deploy, a variable set and a schedule to keep in step with
 * three others, in exchange for nothing the existing slot cannot do.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * A CALENDAR MONTH, AND THE CLOCK IS OUR OWN ROW
 * ────────────────────────────────────────────────────────────────────────────
 * `laneDue` owns the arithmetic (packages/db/src/seo-cycle.ts) so the cadence
 * is written down once, in the table the ticket set it in. The LAST RUN is our
 * newest pull date, because the vendor publishes no freshness for this panel —
 * there is no "has it moved?" to ask it, and our own read date is the only
 * clock in the system.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * A FAILED PULL WRITES NOTHING, WHICH IS THE POINT
 * ────────────────────────────────────────────────────────────────────────────
 * A pull row with no mention rows under it is indistinguishable, in every later
 * read, from a panel that answered and never named the site — and those are
 * opposite facts about a customer's business. So the pull row is written after
 * the vendor has answered, in the same call, and a refusal leaves the store
 * exactly as it was. The room then goes on showing the last real reading with
 * its own date on it, which is the honest thing to show.
 */

/** Answers bought per pull. The vendor charges per result, so this is the bill. */
export const AI_VISIBILITY_LIMIT = 50;

export type AiVisibilityStatus = 'pulled' | 'not_due' | 'halted_budget' | 'failed';

export interface AiVisibilityOutcome {
  status: AiVisibilityStatus;
  /** What the envelope said it charged. The vendor's statement of the bill. */
  chargedUsd: number;
  /** Whether that charge reached `operator_runs.cost_usd`. False is a metering
   *  hole, not a free call. */
  chargeRecorded: boolean;
  /** Rows written. Zero with `pulled` means the panel answered and had nothing
   *  for this site — a reading, not a failure. */
  mentions: number;
  sentence: string;
}

export interface AiVisibilityOptions {
  workspaceId: string;
  runDate: string;
  runId: string;
  attempt: number;
  targetDomain: string;
  capUsd?: number;
}

export interface AiMentionPull {
  id: string;
  takenOn: string;
  query: string;
}

/** Our newest pull, which is the only clock this lane has. */
export async function latestAiMentionPull(
  db: PgDriver,
  workspaceId: string,
): Promise<AiMentionPull | null> {
  const rows = await db.query<{ id: string; taken_on: string; query: string }>(
    `SELECT id, to_char(taken_on, 'YYYY-MM-DD') AS taken_on, query
       FROM seo_ai_mention_pulls
      WHERE workspace_id = $1
      ORDER BY taken_on DESC, read_at DESC
      LIMIT 1`,
    [workspaceId],
  );
  const row = rows[0];
  return row ? { id: row.id, takenOn: row.taken_on, query: row.query } : null;
}

/** The instant `laneDue` compares against: a run date is a calendar day, and
 *  the cadence arithmetic works in timestamps. */
function atMidnight(runDate: string): string {
  return `${runDate}T00:00:00.000Z`;
}

export async function refreshAiVisibility(
  db: PgDriver,
  opts: AiVisibilityOptions,
): Promise<AiVisibilityOutcome> {
  let chargedUsd = 0;
  let chargeRecorded = true;
  let halted = false;

  // THE ONE DOOR EVERY CHARGE GOES THROUGH, as in the backlink pull beside it:
  // the meter lands the delta on the running attempt and judges the day's
  // total in the same call, so a runner cannot meter and forget to stop.
  const meter = async (deltaUsd: number): Promise<void> => {
    if (!(deltaUsd > 0)) return;
    chargedUsd += deltaUsd;
    // 0265: the envelope is one vendor_calls row — the credit charge — before
    // the legacy figure lands on the run. The lane rides the batch's run type,
    // which is what the ledger has always named these weekly pulls.
    await recordVendorCall(db, {
      workspaceId: opts.workspaceId, vendor: 'dataforseo', feature: `run:${SEO_RANK_BATCH_RUN_TYPE}`, status: 'ok',
      costUsd: deltaUsd, costSource: 'vendor', meta: { lane: 'ai_visibility', runId: opts.runId, attempt: opts.attempt },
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
    if (result.halted) halted = true;
  };

  const stop = (status: AiVisibilityStatus, sentence: string, mentions = 0): AiVisibilityOutcome => ({
    status,
    chargedUsd,
    chargeRecorded,
    mentions,
    sentence,
  });

  const query = opts.targetDomain.trim().toLowerCase();
  if (query === '') {
    return stop('not_due', 'We have no domain to ask about yet, so we did not ask.');
  }

  // 1. FREE, AND OURS: is a pull due at all?
  const last = await latestAiMentionPull(db, opts.workspaceId);
  if (!laneDue('ai_visibility', last ? atMidnight(last.takenOn) : null, atMidnight(opts.runDate))) {
    // NO FINDING HERE. "We did not buy today" says what we hold and when it was
    // taken; it does not say nothing changed, because nobody looked.
    return stop(
      'not_due',
      `We last asked the assistant panel about this site on ${last!.takenOn}, and we ask about ` +
        `once a month. So we did not ask again today.`,
    );
  }

  // CVL-446 #16c: a read that failed this month tries once more within 7 days, then waits for next month. Free.
  const tried = await db.query<{ attempted_on: string }>(
    `SELECT to_char(attempted_on, 'YYYY-MM-DD') AS attempted_on FROM seo_ai_visibility_attempts
      WHERE workspace_id = $1 AND attempted_on >= date_trunc('month', $2::date) AND attempted_on <= $2::date`,
    [opts.workspaceId, opts.runDate],
  );
  const cooling = aiRetryState(tried.map((r) => r.attempted_on), last?.takenOn ?? null, opts.runDate);
  if (cooling?.waiting) return stop('not_due', cooling.sentence);
  /** A failed read is recorded (0461), so the next run knows to cool down; a lost record only means one more try. */
  const failed = async (sentence: string): Promise<AiVisibilityOutcome> => {
    await db.query(`INSERT INTO seo_ai_visibility_attempts (workspace_id, attempted_on) VALUES ($1, $2::date)`, [opts.workspaceId, opts.runDate])
      .catch((e: Error) => console.error('[ai-visibility] attempt not recorded:', e.message));
    return stop('failed', sentence);
  };

  // 2. WHERE AND WHAT (free). CVL-446 #16d (owner decisions 2026-10-23): the top LIVE_QUESTIONS tracked money
  //    searches by volume, asked live in the site's own market; the passive index only for United States / English,
  //    where it holds ChatGPT answers. Every charge counts inside today's limit for paid search data (meter).
  const [market] = await db.query<{ location_code: number; language_code: string }>(
    `SELECT location_code, language_code FROM seo_rank_targets WHERE workspace_id = $1
      ORDER BY is_primary DESC, location_code, language_code, device LIMIT 1`, [opts.workspaceId]);
  const location = market?.location_code ?? US_ENGLISH.location;
  const language = market?.language_code ?? US_ENGLISH.language;
  const place = aiLocation(location)?.name ?? null;
  const money = (await db.query<{ keyword: string }>(
    `SELECT keyword FROM seo_keyword_page_map WHERE workspace_id = $1 AND location_code = $2
        AND coalesce(money_override, money) IS TRUE AND NOT brand -- the owner's mark wins; a brand search would name the site by itself
      ORDER BY volume DESC NULLS LAST, keyword LIMIT ${LIVE_QUESTIONS}`, [opts.workspaceId, location])).map((r) => r.keyword);
  const passive = location === US_ENGLISH.location && language === US_ENGLISH.language;
  if (money.length === 0 && !passive) {
    return stop('not_due', 'No searches are marked as bringing business for this site yet, so we did not ask the assistants. Mark them in Keywords and the next monthly read asks them.');
  }

  /** One paid call: metered whatever it answers; null when it was refused, unfinished or stopped by the limit. */
  let unread = 0;
  let inARow = 0; // unreadable answers in a row: three means the provider is down, so the rest are not asked
  let passiveReply: unknown = null;
  const ask = async <T>(path: string, task: Record<string, unknown>, keep = false): Promise<T | null> => {
    if (halted || !chargeRecorded || inARow >= 3) return null;
    try {
      const posted = await dataForSeoPost<T>(path, [task], { timeoutMs: 120_000 });
      await meter(posted.costUsd);
      if (posted.failedTasks.length > 0 || posted.pendingTasks.length > 0) { unread += 1; inARow += 1; return null; } // #16b
      if (keep) passiveReply = rawReplyForStorage(posted); // U10: what the provider sent, so an empty check can be explained
      // An OK reply with no result is an unread answer too (review of #1500: it fell out of every count).
      // The passive panel answering that it holds nothing is a reading (U10: a check with no answers is still a check).
      if (posted.results[0] == null) { if (keep) return { items: [] } as T; unread += 1; inARow += 1; return null; }
      return posted.results[0] as T;
    } catch (error) {
      await meter(refusalCostUsd(error));
      unread += 1;
      inARow += 1;
      return null;
    }
  };

  // 3. THE READS. The passive panel first (US / English only), then each money search on both engines.
  let passiveRows: ReturnType<typeof mentionRows> = [];
  let passiveRead = false;
  if (passive) {
    const result = await ask<{ items?: unknown[] }>(LLM_MENTIONS_SEARCH_PATH, {
      target: [{ domain: query }], location_code: location, language_code: language, limit: AI_VISIBILITY_LIMIT,
    }, true);
    // The panel's answers are judged by the same rule as the live ones (the site's own domain, never a look-alike).
    if (result) {
      passiveRows = mentionRows(query, [result]).map((r) => ({ ...r, mentioned: r.sources.some((s) => isSiteHost(s.domain ?? s.url, query)) || namesSite(r.excerpt, query) }));
      passiveRead = true;
    }
  }
  const live: LiveRow[] = [];
  /** An answer that came back with nothing in it is unread too (counted once: `ask` counts the refusals). */
  const keep = (answer: unknown, parsed: LiveRow | null) => {
    if (parsed) { live.push(parsed); inARow = 0; } else if (answer !== null) { unread += 1; inARow += 1; }
  };
  const going = () => !halted && chargeRecorded && inARow < 3;
  let liveCalls = 0;
  for (const keyword of money) {
    const question = liveQuestion(keyword, place);
    if (!going()) break;
    liveCalls += 1;
    const said = await ask(SCRAPER_PATH, { keyword: question, location_code: location, language_code: language });
    keep(said, scraperRow(keyword, said, query));
    if (!going()) break;
    liveCalls += 1;
    // CVL-463 (#29, the review of #1500): the web search runs from the market's country, not only asks about it.
    const country = isoOfLocation(location);
    const wrote = await ask(RESPONSES_PATH, {
      user_prompt: question, model_name: RESPONSES_MODEL, web_search: true, max_output_tokens: RESPONSES_MAX_TOKENS,
      ...(country ? { web_search_country_iso_code: country } : {}),
    });
    keep(wrote, responsesRow(keyword, wrote, query));
  }
  const notAsked = money.length * 2 - liveCalls;
  if (!chargeRecorded) {
    return failed(
      'We asked the assistants and were charged, but the charge did not reach this run. ' +
        'Nothing was stored, because a reading we cannot account for is not one to report.',
    );
  }
  // No live answer at all: a failed read (the #1490 cooldown), never "the assistants never name this site" — even
  // when the passive panel answered (review of #1500: a pull row would lock the month with nothing asked live).
  if (money.length > 0 ? live.length === 0 : !passiveRead) {
    return halted
      ? stop('halted_budget', 'Today’s limit for paid search data was reached before the assistants answered, so nothing was stored. The next run tries again.')
      : failed('We could not read the assistants’ answers today. That is a failed read on our side, and it says nothing about this site. Nothing was stored.');
  }

  // 4. THE WRITE, after the answers. One pull row; one mentions row per answer (platform = engine).
  const pull = await db.query<{ id: string }>(
    `INSERT INTO seo_ai_mention_pulls (workspace_id, taken_on, query, cost_usd, raw_reply, location_code, language_code)
     VALUES ($1, $2::date, $3, $4, $5::jsonb, $6, $7) RETURNING id`,
    [opts.workspaceId, opts.runDate, query, chargedUsd, JSON.stringify({
      ...(passiveReply && typeof passiveReply === 'object' ? passiveReply : {}),
      live: { asked: money.length, answered: live.length, unread, notAsked, location, language },
    }), location, language],
  );
  const pullId = pull[0]!.id;
  for (const row of [...passiveRows, ...live]) {
    await db.query(
      `INSERT INTO seo_ai_mentions
         (workspace_id, taken_on, pull_id, platform, question, mentioned, sources, answer_excerpt)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7::jsonb, $8)`,
      [opts.workspaceId, opts.runDate, pullId, row.platform, row.question, row.mentioned, JSON.stringify(row.sources), row.excerpt],
    );
  }

  const parts = [
    money.length > 0 ? liveSentence(live, money.length, place) : null,
    passive && passiveRead ? `The provider's tracked prompt panel held ${passiveRows.length} answer${passiveRows.length === 1 ? '' : 's'} for this site; it named the site in ${passiveRows.filter((r) => r.mentioned).length}.` : null,
    unread > 0 ? `${unread} answer${unread === 1 ? '' : 's'} could not be read.` : null,
    notAsked > 0 ? `${notAsked} ${notAsked === 1 ? 'was' : 'were'} not asked${halted ? ': today’s limit for paid search data was reached' : ': the provider stopped answering'}; next month asks them again.` : null,
  ].filter(Boolean);
  return stop(halted ? 'halted_budget' : 'pulled', parts.join(' '), passiveRows.length + live.length);
}

/** What a refusal says it charged, or zero when it carries no envelope. A
 *  refusal we cannot show to be free is not treated as free. */
function refusalCostUsd(error: unknown): number {
  const envelope = (error as { envelope?: { costUsd?: number | null } } | null)?.envelope;
  const cost = envelope?.costUsd;
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0;
}
