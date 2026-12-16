// SEO wave 4 (B) — THE AI VISIBILITY CHECK, IN DEPTH: one press asks, for the
// country the owner picked, how often AI answers name the site and its rivals,
// how often the questions behind them are asked, which pages they cite, and
// the answers themselves. open-seo's Brand Lookup is the base (see
// seo-ai-lookup.mjs for what is kept and what differs).
//
// On seo-money-boundary.test.ts's PAID_FILES list, and it keeps every rule a
// paid handler keeps:
//   - nothing is bought except on the owner's press, after a confirm that
//     says "about $X" (seo-authority-prices.mjs aiLookupUsd), and that same
//     figure is what `paidPrelude` reserves against the day's ceiling;
//   - one press at a time: the claim (seo_press_claims) is taken first, so a
//     double click buys once;
//   - cost comes from each reply's own envelope (`meter`), a charged refusal
//     is still metered (`meterRefusal`);
//   - A FAILED CHECK WRITES NOTHING. If no part came back, no pull row is
//     stored, because a pull with no answers under it reads, ever after, as a
//     check that found none. A part that failed is stored as failed, never 0.
//   - the raw reply of the answers search is kept exactly as before (0217,
//     ai-mention-rule.mjs rawReplyForStorage), stored and never rendered.
// The monthly auto-buy (SEO_AUTO_AI_VISIBILITY) is not touched: it stays off.
import { postWithRetry } from './seo-client.mjs';
import { actionFailureResult } from './seo-refusals.mjs';
import { pressCooldown } from './seo-press-cooldown.mjs';
import { authorityCheckUsd } from './seo-authority-prices.mjs';
import { mentionRow, rawReplyForStorage } from './ai-mention-rule.mjs';
import {
  AI_AGGREGATED_PATH,
  AI_CROSS_PATH,
  AI_MENTIONS_PATH,
  AI_TOP_PAGES_PATH,
  aggregatedTask,
  answerExtras,
  cleanLookup,
  crossTask,
  lookupSummary,
  mentionsTask,
  readCross,
  readTopPages,
  readTotals,
  topPagesTask,
} from './seo-ai-lookup.mjs';

export const AI_PAID_ACTIONS = Object.freeze(['ai-brand-lookup']);

/**
 * 0229'S COLUMNS, ASKED FOR WITH NO ROW READ. A check that bought its figures
 * and then could not store them would be money spent on nothing, so a press
 * asks first whether the columns it writes exist, and refuses before the claim
 * and before anything is bought when they do not (migration not applied yet).
 */
export const AI_LOOKUP_READY_SQL = `select p.location_code, p.language_code, p.rivals, p.lookup, m.ai_search_volume, m.brands
  from seo_ai_mention_pulls p, seo_ai_mentions m where false`;
export const PROMPT_COUNTRY_READY_SQL = 'select country from seo_prompt_runs where false';
export const NOT_READY = Object.freeze({
  status: 'not_ready',
  reason: 'This check cannot be stored on this site yet, so nothing was bought. It is switched on with the next update.',
});

/** True when the columns exist; false on "no such column/table"; any other error is thrown. */
export async function columnsReady(pool, sql) {
  try {
    await pool.query(sql);
    return true;
  } catch (error) {
    if (error?.code === '42703' || error?.code === '42P01') return false;
    throw error;
  }
}

/** The pull and its answers in one statement: both land, or neither does. */
export const AI_LOOKUP_STORE_SQL = `
with p as (
  insert into seo_ai_mention_pulls
    (workspace_id, taken_on, query, cost_usd, raw_reply, location_code, language_code, rivals, lookup)
  values ($1, current_date, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8::jsonb)
  returning id),
m as (
  insert into seo_ai_mentions
    (workspace_id, taken_on, pull_id, platform, question, mentioned, sources, answer_excerpt, ai_search_volume, brands)
  select $1, current_date, p.id, x.platform, x.question, x.mentioned, x.sources, x.excerpt, x.volume, x.brands
    from p, json_to_recordset($9::json) as x(
      platform text, question text, mentioned boolean, sources jsonb, excerpt text, volume bigint, brands jsonb)
  returning 1)
select (select id from p) as id, (select count(*) from m)::int as written`;

/**
 * `claim`: PRESS_CLAIM_SQL and its release, handed in by seo-actions-authority.mjs
 * so there is one claim rule. `ALREADY` is what a second press is told.
 */
export function createAiActions(ctx, { claimSql, releaseSql, already }) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;

  return {
    async 'ai-brand-lookup'(ws, body) {
      const market = await primaryRankMarket(ws);
      const ask = cleanLookup(body, market?.target_domain);
      const place = { location: ask.location, language: ask.language };
      if (!(await columnsReady(pool, AI_LOOKUP_READY_SQL))) return NOT_READY;
      const cooled = await pressCooldown(pool, 'ai-brand-lookup', [ws, ask.query, ask.location, ask.language]);
      if (cooled) return cooled;
      const claim = [ws, 'ai-brand-lookup', `${ask.query}|${ask.location}|${ask.language}|${[...ask.rivals].sort().join(',')}`];
      if ((await pool.query(claimSql, claim)).rows.length === 0) return already;
      // A refusal buys nothing, so it gives the claim back for the next press.
      const prelude = await paidPrelude(ws, authorityCheckUsd('ai-brand-lookup', ask)).then(async (r) => {
        if (r) await pool.query(releaseSql, claim);
        return r;
      });
      if (prelude) return prelude;
      let spent = 0;
      let readAny = false;
      let halted = null;
      /** One paid call: metered from its envelope, or its refusal metered. Null when it failed. */
      const call = async (path, task) => {
        if (halted) return null;
        try {
          const posted = await postWithRetry(path, task, dfsCtx);
          await meter(ws, posted.costUsd);
          spent += posted.costUsd;
          if (posted.failedTasks.length > 0) return null;
          readAny = true;
          return posted;
        } catch (error) {
          await meterRefusal(ws, error);
          if (error?.haltTenant || error?.contractDrift) halted = error;
          return null;
        }
      };

      const raw = { results: [], emptyTasks: [] };
      const perSource = [];
      const rows = [];
      for (const platform of ask.platforms) {
        const answers = await call(AI_MENTIONS_PATH, mentionsTask(ask.query, platform, place));
        const totals = await call(AI_AGGREGATED_PATH, aggregatedTask(ask.query, platform, place));
        const pages = await call(AI_TOP_PAGES_PATH, topPagesTask(ask.query, platform, place));
        const items = answers ? answers.results.flatMap((r) => (Array.isArray(r?.items) ? r.items : [])) : [];
        if (answers) {
          raw.results.push(...answers.results);
          raw.emptyTasks.push(...answers.emptyTasks);
        }
        for (const item of items) {
          // Asked of this one source, so an item that does not name its own is this source's.
          const row = mentionRow(ask.query, { ...item, platform: item?.platform ?? platform });
          const extra = answerExtras(item);
          rows.push({ ...row, volume: extra.aiSearchVolume, brands: extra.brands });
        }
        perSource.push({
          platform,
          failed: !answers && !totals && !pages,
          items,
          totals: totals ? readTotals(totals.results, platform) : null,
          pages: pages ? readTopPages(pages.results, platform) : [],
          parts: { answers: Boolean(answers), totals: Boolean(totals), pages: Boolean(pages) },
        });
      }
      const crossReads = [];
      if (ask.rivals.length > 0) {
        for (const platform of ask.platforms) {
          const posted = await call(AI_CROSS_PATH, crossTask(ask.query, ask.rivals, platform, place));
          if (posted) crossReads.push(readCross(posted.results));
        }
      }
      if (halted || !readAny) await pool.query(releaseSql, claim); // nothing stored, so a retry may go
      if (halted) return actionFailureResult(ws, halted, 'the AI visibility check');
      if (!readAny) {
        // Nothing came back: no row, so it can never read as "checked, none found".
        return {
          status: 'unreadable',
          reason: 'We could not read the AI answers just now, so nothing was stored. Anything charged was recorded.',
          costUsd: spent,
        };
      }
      const summary = lookupSummary({ query: ask.query, place, rivals: ask.rivals, perSource, crossReads });
      summary.sources = summary.sources.map((s, i) => ({ ...s, parts: perSource[i].parts }));
      const { rows: stored } = await pool.query(AI_LOOKUP_STORE_SQL, [
        ws, ask.query, spent, JSON.stringify(rawReplyForStorage(raw)), ask.location, ask.language,
        JSON.stringify(ask.rivals), JSON.stringify(summary),
        JSON.stringify(rows.map((r) => ({
          platform: r.platform, question: r.question, mentioned: r.mentioned, sources: r.sources,
          excerpt: r.excerpt, volume: r.volume, brands: r.brands,
        }))),
      ]);
      bust(ws);
      return { status: 'refreshed', query: ask.query, id: stored[0]?.id ?? null, mentions: stored[0]?.written ?? 0, costUsd: spent };
    },
  };
}
