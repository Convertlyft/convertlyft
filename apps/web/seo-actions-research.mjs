// SEO wave 3 (B) — Keyword research depth: the two presses research gained.
//
//   research-seeds        several seed words (2 to 5) in ONE press. "Category
//                         ideas" asks for all of them in one request; the other
//                         two modes ask one request per seed. The confirm shows
//                         the whole press's price (seo-research-seeds.mjs), and
//                         that same figure is what `paidPrelude` reserves. One
//                         stored pull, free to open again.
//   check-research-serp   one search's Google result page, from a research row
//                         that has no page held (open-seo's SERP panel). One
//                         queued task, top 20, desktop, at the rank check's own
//                         per-page rate; the page is read back free by its task
//                         id (seo-actions-serp.mjs `research-serp`) and stored.
//
// On `seo-money-boundary.test.ts`'s PAID_FILES list: every rule the other paid
// handlers keep, these keep —
//   - nothing is bought except on the owner's press, behind "about $X";
//   - a DOUBLE PRESS BUYS ONCE: research-seeds takes R4's press claim
//     (seo_press_claims), check-research-serp R1's claim_key (one row per
//     search, country, language, depth and day in seo_serp_checks); a press
//     refused before anything was bought gives its claim back;
//   - `paidPrelude` runs BEFORE any request to the provider;
//   - cost comes from the provider's own envelope (`meter`), never the estimate,
//     and a charged refusal is still metered (`meterRefusal`).
import { resolveKeywordDataLanguage } from './src/dashboard/seo/locations.js';
import {
  SERP_SE_DOMAIN,
  SERP_TASK_POST_PATH,
  VendorThrottleSaturated,
  postWithRetry,
  quoteSerpBatch,
} from './seo-client.mjs';
import { LANG_RE, cleanLocale } from './seo-guards.mjs';
import { actionFailureResult } from './seo-refusals.mjs';
import { PRESS_CLAIM_SQL } from './seo-actions-authority.mjs';
import { rankIntentTag } from './seo-actions-rank.mjs';
import { cleanResearchMode, researchRequest, researchRows, storeResearchPull } from './seo-research-modes.mjs';
import {
  MAX_SEEDS,
  RESEARCH_SERP_DEPTH,
  RESEARCH_SERP_DEVICE,
  parseSeeds,
  seedsEstimate,
  seedsLabel,
} from './seo-research-seeds.mjs';

/** The action names, for seo-server's PAID_ACTIONS (they take the spending right). */
export const RESEARCH_PAID_ACTIONS = Object.freeze(['research-seeds', 'check-research-serp']);

const RELEASE_CLAIM_SQL = 'delete from seo_press_claims where workspace_id = $1 and action = $2 and target = $3';
const ALREADY = {
  status: 'already_running',
  reason: 'This was pressed a moment ago and is already being bought, so nothing more was bought. Its rows appear here when they land.',
};
const NOT_MIGRATED = {
  status: 'refused',
  reason: 'This needs a database change that has not been applied to this site yet, so nothing was bought.',
};

/** 42P01 undefined table, 42703 undefined column: migration 0226 is not in yet. */
export function isNotMigrated(error) {
  return error?.code === '42P01' || error?.code === '42703';
}

/** The seeds a press names: 2 to 5, each a word or phrase. Throws a sentence. */
export function cleanSeedList(value) {
  const seeds = parseSeeds((Array.isArray(value) ? value : []).map((s) => String(s ?? '')).join('\n'));
  if (seeds.length < 2) throw new Error('Name two to five words to look up together. Nothing was bought.');
  if (seeds.length > MAX_SEEDS) throw new Error(`One look-up takes up to ${MAX_SEEDS} words. Nothing was bought.`);
  return seeds;
}

/** One search, as the result-page press names it. Throws a sentence. */
function cleanKeyword(value) {
  const keyword = String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!keyword || keyword.length > 120) throw new Error('Name the search to check. Nothing was bought.');
  return keyword;
}

/** The tenant's calendar day, UTC, like every other date this codebase stores. */
const todayUtc = () => new Date().toISOString().slice(0, 10);

/** The research half of the action map. See createSeoActions for what `ctx` carries. */
export function createResearchActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;

  return {
    async 'research-seeds'(ws, body) {
      const seeds = cleanSeedList(body.seeds);
      const mode = cleanResearchMode(body.mode);
      const target = await primaryRankMarket(ws);
      const locationCode = Number(body.location_code ?? target?.location_code ?? 2840);
      const languageCode = String(body.language_code ?? target?.language_code ?? 'en');
      if (!Number.isInteger(locationCode) || locationCode <= 0 || !LANG_RE.test(languageCode)) {
        throw new Error('bad locale');
      }
      // The keyword-data API serves a country's own languages only and charges
      // for the refusal: snap to the country's language, as research-keywords does.
      const dataLanguage = resolveKeywordDataLanguage(locationCode, languageCode);
      const limit = Math.min(Math.max(1, Number(body.limit) || 100), 1000);
      const claim = [ws, 'research-seeds', [mode, locationCode, dataLanguage, limit, ...seeds].join('|')];
      if ((await pool.query(PRESS_CLAIM_SQL, claim)).rows.length === 0) return ALREADY;
      const usdMax = seedsEstimate(mode, seeds.length, limit);
      const prelude = await paidPrelude(ws, usdMax);
      if (prelude) await pool.query(RELEASE_CLAIM_SQL, claim);
      if (prelude) return prelude;
      // "Category ideas" takes the whole list in one request; the others, one seed each.
      const asks = mode === 'ideas'
        ? [{ seeds, ask: researchRequest('ideas', { seed: seeds[0], locationCode, languageCode: dataLanguage, limit }) }]
        : seeds.map((seed) => ({ seeds: [seed], ask: researchRequest(mode, { seed, locationCode, languageCode: dataLanguage, limit }) }));
      if (mode === 'ideas') asks[0].ask.task.keywords = seeds;
      let costUsd = 0;
      const landed = [];
      const rows = new Map();
      let stopped = null;
      for (const { seeds: asked, ask } of asks) {
        try {
          const posted = await postWithRetry(ask.path, [ask.task], dfsCtx);
          await meter(ws, posted.costUsd);
          costUsd += posted.costUsd;
          if (posted.failedTasks.length > 0) continue;
          landed.push(...asked);
          // The first seed to return a search keeps it: one row per search.
          for (const row of researchRows(posted.results)) if (!rows.has(row.keyword)) rows.set(row.keyword, row);
        } catch (error) {
          await meterRefusal(ws, error);
          stopped = error;
          break;
        }
      }
      if (landed.length === 0) {
        await pool.query(RELEASE_CLAIM_SQL, claim);
        if (stopped) return actionFailureResult(ws, stopped, 'the keyword research');
        return {
          status: 'unreadable',
          reason: 'The provider returned nothing for these words, so nothing was stored. What it charged was recorded.',
          costUsd,
        };
      }
      const results = [...rows.values()];
      const seed = seedsLabel(landed);
      const id = await storeResearchPull(pool, {
        ws, seed, locationCode, languageCode: dataLanguage, results, costUsd, mode,
      });
      bust(ws);
      const missed = seeds.filter((s) => !landed.includes(s));
      return {
        status: 'researched',
        id,
        mode,
        seed,
        seeds: landed,
        missed,
        count: results.length,
        costUsd,
      };
    },

    async 'check-research-serp'(ws, body) {
      const keyword = cleanKeyword(body.keyword);
      const { locationCode, languageCode } = cleanLocale(body);
      const device = RESEARCH_SERP_DEVICE;
      const depth = RESEARCH_SERP_DEPTH;
      const runDate = todayUtc();
      const tag = rankIntentTag({ workspaceId: ws, keyword, locationCode, languageCode, device, depth, runDate });
      const target = await primaryRankMarket(ws);
      // THE CLAIM BEFORE THE MONEY (0222's pattern): one row per search, place,
      // depth and day. A second press today finds it and buys nothing.
      let claimed;
      try {
        claimed = await pool.query(
          `insert into seo_serp_checks
             (workspace_id, claim_key, keyword, location_code, language_code, device, depth, run_date, target_domain)
           values ($1, $2, $3, $4, $5, $6, $7, $8::date, $9)
           on conflict (claim_key) do nothing returning id`,
          [ws, `research:${tag}`, keyword, locationCode, languageCode, device, depth, runDate, target?.target_domain ?? null],
        );
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
      const id = claimed.rows[0]?.id;
      if (!id) {
        return {
          status: 'refused',
          reason:
            'This search was already checked from research today, so nothing was bought again. ' +
            'Its page shows here once it has landed; reading it is free.',
        };
      }
      const release = () => pool.query('delete from seo_serp_checks where id = $1 and task_id is null', [id]);
      // The rank check's own arithmetic and rate: one search, two pages of ten.
      const quote = quoteSerpBatch({ keywords: 1, depth, runsPerMonth: 1, usdPerPage: null });
      const prelude = await paidPrelude(ws, quote.usdPerRun);
      if (prelude) await release();
      if (prelude) return prelude;
      try {
        const res = await postWithRetry(
          SERP_TASK_POST_PATH,
          [{ keyword, location_code: locationCode, language_code: languageCode, device, se_domain: SERP_SE_DOMAIN, depth, tag }],
          dfsCtx,
        );
        await meter(ws, res.costUsd);
        const task = res.createdTasks[0];
        if (!task?.id) {
          await pool.query(`update seo_serp_checks set status = 'failed', cost_usd = $2 where id = $1`, [id, res.costUsd]);
          return {
            status: 'unreadable',
            reason: 'The provider did not take this check, so there is no page to show. What it charged was recorded.',
            costUsd: res.costUsd,
          };
        }
        await pool.query(
          `update seo_serp_checks set status = 'posted', task_id = $2, cost_usd = $3 where id = $1`,
          [id, task.id, res.costUsd],
        );
        bust(ws);
        return {
          status: 'started',
          costUsd: res.costUsd,
          note:
            'The check is running at the provider. The page usually lands within a few minutes; ' +
            'press Show the page to read it. Reading it costs nothing.',
        };
      } catch (error) {
        // The throttle refused before anything left this process: nothing was sent.
        if (error instanceof VendorThrottleSaturated) {
          await release();
          return { status: 'refused', reason: `${error.message} Nothing was bought and nothing was charged.` };
        }
        await meterRefusal(ws, error);
        // A refusal priced at zero created nothing, so the claim goes back. A
        // transport failure may have landed at the provider: the claim stays,
        // so a second press today cannot buy it twice.
        const createdNothing = error?.fromEnvelope === true && Number(error?.envelope?.costUsd ?? 0) === 0;
        if (createdNothing) await release();
        else await pool.query(`update seo_serp_checks set status = 'failed' where id = $1 and task_id is null`, [id]);
        return actionFailureResult(ws, error, 'the result-page check');
      }
    },
  };
}
