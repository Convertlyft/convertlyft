// SEO wave 2, R4 — the two Authority presses that are new: P6 buys one list
// behind the backlink counts, P8 asks the assistants one question. Their own
// module, on `seo-money-boundary.test.ts`'s PAID_FILES list, for the same
// reason as seo-actions-rank.mjs and seo-actions-discover.mjs: a handler that
// spends money must sit inside that guard's reach.
//
// THE RULES IT KEEPS, same as every paid handler:
//   - nothing is bought except on the owner's press: the screen asks first,
//     with the "about $X" figure from seo-authority-prices.mjs, and that same
//     figure is what `paidPrelude` reserves against the day's ceiling;
//   - `paidPrelude` runs BEFORE any request to the data source, free or paid;
//   - cost comes from the data source's own envelope (`meter`), never from
//     the estimate; a charged refusal is still metered (`meterRefusal`);
//   - a failed read writes no row: "not bought" and "bought, empty" stay apart.
import { randomUUID } from 'node:crypto';
import { dataForSeoGet, normaliseDomain, postWithRetry } from './seo-client.mjs';
import { DOMAIN_RE } from './seo-guards.mjs';
import { actionFailureResult, noTargets } from './seo-refusals.mjs';
import { authorityCheckUsd } from './seo-authority-prices.mjs';
import { BACKLINK_LIST_KINDS, backlinkListRequest, readBacklinkList } from './seo-authority-lists.mjs';
import {
  PROMPT_MAX_CHARS,
  PROMPT_MODELS,
  answerPath,
  answerRequest,
  catalogNames,
  modelsPath,
  pickModelName,
  readAnswer,
} from './seo-prompt-explorer.mjs';
import { cleanCountry, searchesFrom } from './seo-ai-locations.mjs';
import { AI_PAID_ACTIONS, NOT_READY, PROMPT_COUNTRY_READY_SQL, columnsReady, createAiActions } from './seo-actions-ai.mjs';
import { pressCooldown } from './seo-press-cooldown.mjs';

/**
 * ONE PRESS AT A TIME (scale review, 2026-10-06: a double click bought twice).
 * Takes the claim for (workspace, action, target), or takes over one older
 * than the window. A row back means this press may go on; none means another
 * press of the same thing is in flight or just finished.
 */
export const PRESS_CLAIM_WINDOW = '2 minutes';
export const PRESS_CLAIM_SQL = `
insert into seo_press_claims (workspace_id, action, target) values ($1, $2, $3)
on conflict (workspace_id, action, target) do update set claimed_at = now()
  where seo_press_claims.claimed_at < now() - interval '${PRESS_CLAIM_WINDOW}'
returning true as claimed`;
const RELEASE_SQL = 'delete from seo_press_claims where workspace_id = $1 and action = $2 and target = $3';
const ALREADY = {
  status: 'already_running',
  reason: 'This was pressed a moment ago and is already being bought, so nothing more was bought. Its answer appears here when it lands.',
};

/** The action names, for seo-server's PAID_ACTIONS (they take the spending right). */
export const AUTHORITY_PAID_ACTIONS = Object.freeze(['buy-backlink-list', 'ask-assistants', ...AI_PAID_ACTIONS]);

/**
 * Wave 4 (unit A): whose lists a press buys. No target is the tracked site, as
 * before; a target is a rival or any domain the owner typed, as a bare
 * hostname. Checked before anything is reserved. Throws a sentence.
 */
export function listTarget(body) {
  if (body?.target === undefined || body?.target === null || body?.target === '') return null;
  const target = normaliseDomain(body.target);
  if (!DOMAIN_RE.test(target)) throw new Error('That does not look like a domain. Use the bare address, like rival.com, so nothing was bought.');
  return target;
}

/** What a press may ask, checked before anything is reserved. Throws a sentence. */
function cleanPrompt(body) {
  const prompt = String(body?.prompt ?? '').trim();
  if (!prompt) throw new Error('Type a question first, so nothing was asked.');
  if (prompt.length > PROMPT_MAX_CHARS) throw new Error(`Keep the question under ${PROMPT_MAX_CHARS} characters, so nothing was asked.`);
  const webSearch = body?.webSearch !== false;
  // Wave 4 (B): a country only guides a web search. An assistant that cannot
  // search from it is left out, not asked without it (open-seo's rule), and
  // the screen says so before the press.
  const country = webSearch ? cleanCountry(body?.country) : null;
  const models = [...new Set(Array.isArray(body?.models) ? body.models : [])]
    .filter((m) => PROMPT_MODELS.includes(m) && (!country || searchesFrom(m, country)));
  if (models.length === 0) throw new Error('Pick at least one assistant that can search from there, so nothing was asked.');
  const look = normaliseDomain(body?.lookFor ?? '');
  return { prompt, models, webSearch, country, lookFor: DOMAIN_RE.test(look) ? look : null };
}

export function createAuthorityActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;
  /** Give a claim back when the press was refused before anything was bought. */
  const release = async (refusal, claim) => {
    if (refusal) await pool.query(RELEASE_SQL, claim);
    return refusal;
  };

  return {
    // Wave 4 (B) — the AI visibility check in depth, under the same claim rule.
    ...createAiActions(ctx, { claimSql: PRESS_CLAIM_SQL, releaseSql: RELEASE_SQL, already: ALREADY }),

    // P6 — one list behind the counts, bought once, read free ever after.
    // Wave 4 (A): for the tracked site, or for `body.target` (a rival or any
    // domain typed in). Same price, same claim guard, same stored shape.
    async 'buy-backlink-list'(ws, body) {
      const kind = String(body?.kind ?? '');
      if (!BACKLINK_LIST_KINDS.includes(kind)) throw new Error('list must be domains, backlinks, pages or history');
      const asked = listTarget(body);
      const own = asked ? null : await primaryRankMarket(ws);
      if (!asked && !own) return noTargets();
      const domain = asked ?? normaliseDomain(own.target_domain);
      const cooled = await pressCooldown(pool, 'buy-backlink-list', [ws, kind, domain]);
      if (cooled) return cooled;
      const claim = [ws, 'buy-backlink-list', `${kind}|${domain}`];
      if ((await pool.query(PRESS_CLAIM_SQL, claim)).rows.length === 0) return ALREADY;
      // A refusal buys nothing, so it gives the claim back for the next press.
      const prelude = await paidPrelude(ws, authorityCheckUsd('buy-backlink-list', { kind })).then((r) => release(r, claim));
      if (prelude) return prelude;
      try {
        const request = backlinkListRequest(kind, domain);
        const posted = await postWithRetry(request.path, request.payload, dfsCtx);
        await meter(ws, posted.costUsd);
        if (posted.failedTasks.length > 0) {
          return {
            status: 'unreadable',
            reason: 'Our data source refused this list, so nothing was stored. What it charged was recorded.',
            costUsd: posted.costUsd,
          };
        }
        const list = readBacklinkList(kind, posted.results);
        await pool.query(
          `insert into seo_backlink_lists (workspace_id, kind, taken_on, target, total_count, rows, cost_usd)
           values ($1, $2, current_date, $3, $4, $5::jsonb, $6)
           on conflict (workspace_id, target, kind, taken_on) do update set
             total_count = excluded.total_count, rows = excluded.rows,
             cost_usd = seo_backlink_lists.cost_usd + excluded.cost_usd, read_at = now()`,
          [ws, kind, domain, list.total, JSON.stringify(list.rows), posted.costUsd],
        );
        bust(ws);
        return { status: 'refreshed', kind, target: domain, rows: list.rows.length, total: list.total, costUsd: posted.costUsd };
      } catch (error) {
        await meterRefusal(ws, error);
        await pool.query(RELEASE_SQL, claim);
        return actionFailureResult(ws, error, 'the list');
      }
    },

    // P8 — one question to the assistants picked. Each answer is its own paid
    // task; one assistant failing does not throw the others' answers away.
    async 'ask-assistants'(ws, body) {
      const ask = cleanPrompt(body);
      const lookFor = ask.lookFor ?? (await primaryRankMarket(ws))?.target_domain ?? null;
      // The same question to the same assistants is one target.
      const asked = `${[...ask.models].sort().join(',')}|${ask.webSearch}|${ask.country ?? ''}|${ask.prompt.toLowerCase().replace(/\s+/g, ' ')}`;
      // A country is stored in 0229's column; until it exists, a question with
      // one is refused before anything is bought, and one without is unchanged.
      if (ask.country && !(await columnsReady(pool, PROMPT_COUNTRY_READY_SQL))) return NOT_READY;
      const claim = [ws, 'ask-assistants', asked];
      if ((await pool.query(PRESS_CLAIM_SQL, claim)).rows.length === 0) return ALREADY;
      const prelude = await paidPrelude(ws, authorityCheckUsd('ask-assistants', ask)).then((r) => release(r, claim));
      if (prelude) return prelude;
      const runId = randomUUID();
      let spent = 0;
      let answered = 0;
      for (const slug of ask.models) {
        let row = { status: 'failed', modelName: null, answer: null, citations: [], webSearch: false, mentioned: null, costUsd: 0 };
        try {
          // FREE: the catalog of model names. An unconfirmed name is never sent.
          const catalog = await dataForSeoGet(modelsPath(slug), dfsCtx).catch(() => null);
          const modelName = pickModelName(slug, catalogNames(catalog?.results));
          if (!modelName) {
            row = { ...row, status: 'skipped' };
          } else {
            const posted = await postWithRetry(answerPath(slug), answerRequest(slug, modelName, ask.prompt, ask.webSearch, ask.country), dfsCtx);
            await meter(ws, posted.costUsd);
            spent += posted.costUsd;
            const read = readAnswer(posted.results, lookFor);
            const ok = posted.failedTasks.length === 0 && read.answer !== '';
            row = { ...read, status: ok ? 'answered' : 'failed', modelName: read.modelName ?? modelName, costUsd: posted.costUsd };
            if (ok) answered += 1;
          }
        } catch (error) {
          await meterRefusal(ws, error);
          if (error?.haltTenant || error?.contractDrift) return actionFailureResult(ws, error, 'the answers');
        }
        await pool.query(
          `insert into seo_prompt_runs
             (workspace_id, run_id, taken_on, prompt, look_for, model, model_name, web_search,
              status, answer, citations, mentioned, cost_usd${ask.country ? ', country' : ''})
           values ($1, $2, current_date, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12${ask.country ? ', $13' : ''})`,
          [ws, runId, ask.prompt, lookFor, slug, row.modelName, row.webSearch, row.status,
            row.answer, JSON.stringify(row.citations), row.mentioned, row.costUsd, ...(ask.country ? [ask.country] : [])],
        );
      }
      bust(ws);
      return { status: 'refreshed', runId, answered, asked: ask.models.length, costUsd: spent };
    },
  };
}
