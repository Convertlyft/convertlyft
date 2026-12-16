// SEO room wave 2 (R2) and wave 3 (B) — FREE reads from the SEO data provider.
//
//   serp-page       P7: the whole result page a rank check already bought, read
//                   back by its stored task id. The charge was at task_post; a
//                   task_get by id is free and retrievable for thirty days
//                   (seo-rank-poll.mjs collects positions the same way). It buys
//                   nothing. A FRESH page is a paid Check now of that one search
//                   (`run-rank-now` with a keyword), behind its "about $X" confirm.
//   research-serp   wave 3 (B): the page for a Keyword research row — a research
//                   check's page stored in seo_serp_checks once read, or a rank
//                   check's page read back the same free way. A fresh page is
//                   `check-research-serp` (seo-actions-research.mjs), paid.
//   serp-locations  P1/P3: the cities and regions of one country, for the city
//                   picker. The provider's location list is free (cost 0).
//
// They run on an owner's click (a press, or a research row opened), never on a
// page load. They refuse to run without credentials rather than answer as if
// nothing were there. None is in the paid set, and seo-money-boundary.test.ts holds that they call no paid path:
// task_get by id and the location list are the only two this file may reach.
// If the provider ever bills either, the envelope's own cost is metered.
import { SERP_TASK_GET_ADVANCED_PATH, dataForSeoGet, normaliseDepth, normaliseDomain } from './seo-client.mjs';
import { cleanDevice, cleanLocale } from './seo-guards.mjs';
import { siteFields } from './seo-serp-site.mjs'; // CVL-621

export const SERP_LOCATIONS_PATH = '/serp/google/locations';
/** How long the provider keeps a task's result to read back by id. */
export const TASK_RETENTION_DAYS = 30;
/** The sub-country kinds an owner targets: no postcodes, no airports. */
const PLACE_TYPES = new Set(['City', 'County', 'Municipality', 'DMA Region', 'Region']);
const LIST_TTL_MS = 24 * 60 * 60 * 1000;
const lists = new Map(); // iso -> { at, locations }

const NOT_CONFIGURED = {
  status: 'not_configured',
  reason: 'The search-data provider is not configured on this machine, so nothing was read.',
};

/**
 * The organic results of one bought page, inside the depth paid for, in
 * order, with this site's own row marked. Non-organic blocks are named, not
 * listed: they are what sits between a searcher and the results.
 */
export function readSerpPage(results, depth, targetDomain) {
  const page = results?.[0] ?? {};
  const limit = normaliseDepth(depth);
  const ours = normaliseDomain(targetDomain);
  const items = (Array.isArray(page.items) ? page.items : [])
    .filter((item) => item?.type === 'organic' && typeof item.rank_group === 'number' && item.rank_group <= limit)
    .sort((a, b) => a.rank_group - b.rank_group)
    .map((item) => {
      // CVL-621: the site behind the result, never Google's goto redirect (seo-serp-site.mjs).
      const site = siteFields(item);
      return {
        position: item.rank_group,
        domain: site.domain ? normaliseDomain(site.domain) : null,
        url: site.url,
        ...(site.unresolved ? { unresolved: true } : {}),
        title: typeof item.title === 'string' ? item.title : null,
        you: Boolean(ours) && Boolean(site.domain) && normaliseDomain(site.domain) === ours,
      };
    });
  return {
    items,
    itemTypes: Array.isArray(page.item_types) ? page.item_types.filter((t) => t !== 'organic') : null,
    checkUrl: typeof page.check_url === 'string' ? page.check_url : null,
    readAt: typeof page.datetime === 'string' ? page.datetime : null,
  };
}

/** The provider wants a country's ISO code; ours says UK where ISO says GB. */
export function isoForCountry(short) {
  const iso = String(short ?? '').trim().toLowerCase();
  return iso === 'uk' ? 'gb' : iso;
}

/**
 * ONE bought task, read back by its id — free for thirty days. The single
 * place this file reads a result page, for both a rank check's page and a
 * research check's. Never throws: pending, refused and unreachable are each
 * said as what they are, and none of them is an empty page.
 */
async function readHeldTask({ dfsCtx, meter }, ws, held) {
  try {
    const got = await dataForSeoGet(`${SERP_TASK_GET_ADVANCED_PATH}/${held.task_id}`, dfsCtx);
    if (got.costUsd > 0) await meter(ws, got.costUsd);
    if (got.pending.length > 0) {
      return {
        status: 'pending',
        runDate: held.run_date,
        reason: `The check of ${held.run_date} is still with the provider. Its page can be read once it lands.`,
      };
    }
    if (got.failedTasks.length > 0 || got.results.length === 0) {
      return {
        status: 'unreadable',
        runDate: held.run_date,
        reason: `The provider did not return the page of ${held.run_date}. Nothing was bought.`,
      };
    }
    return { status: 'read', depth: normaliseDepth(held.depth), page: readSerpPage(got.results, held.depth, held.target_domain) };
  } catch {
    return {
      status: 'unreadable',
      runDate: held.run_date,
      reason: 'The result page could not be read just now. Nothing was bought; try again in a minute.',
    };
  }
}

/** The result-page half of the action map. See createSeoActions for `ctx`. */
export function createSerpActions(ctx) {
  const { pool, dfsCtx, configured, meter } = ctx;
  const readTask = (ws, held) => readHeldTask({ dfsCtx, meter }, ws, held);

  return {
    async 'serp-page'(ws, body) {
      const keyword = String(body.keyword ?? '').trim().toLowerCase();
      if (!keyword || keyword.length > 120) throw new Error('Name the search to show. Nothing was read.');
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const { rows } = await pool.query(
        `select task_id, to_char(run_date, 'YYYY-MM-DD') as run_date, depth, target_domain
           from seo_rank_intents
          where workspace_id = $1 and keyword = $2 and location_code = $3 and language_code = $4
            and device = $5 and task_id is not null
            and run_date > current_date - ${TASK_RETENTION_DAYS}
          order by run_date desc
          limit 1`,
        [ws, keyword, locationCode, languageCode, device],
      );
      const held = rows[0];
      if (!held) {
        return {
          status: 'not_held',
          reason:
            `We hold no result page for this search from the last ${TASK_RETENTION_DAYS} days, so ` +
            'there is nothing to show without buying a new check.',
        };
      }
      if (!configured) return NOT_CONFIGURED;
      const got = await readTask(ws, held);
      if (got.status !== 'read') return got;
      return { status: 'read', runDate: held.run_date, depth: got.depth, ...got.page };
    },

    // SEO wave 3 (B) — the result page of a KEYWORD RESEARCH row. FREE: the
    // newest page this site holds for the search in that country, whichever
    // bought it — a research check (stored here once read, then read from our
    // own table) or a rank check of the last thirty days (read back by its task
    // id). Any language and device, the newest first; the answer names them, so
    // a page from another language is never passed off as this one. A FRESH
    // page is `check-research-serp`, which is paid and gated.
    async 'research-serp'(ws, body) {
      const keyword = String(body.keyword ?? '').trim().toLowerCase();
      if (!keyword || keyword.length > 120) throw new Error('Name the search to show. Nothing was read.');
      const { locationCode, languageCode } = cleanLocale(body);
      let check = null;
      try {
        const { rows } = await pool.query(
          `select id, task_id, status, page, depth, device, language_code, target_domain,
                  to_char(run_date, 'YYYY-MM-DD') as run_date
             from seo_serp_checks
            where workspace_id = $1 and keyword = $2 and location_code = $3 and status in ('posted', 'read')
            order by run_date desc, (language_code = $4) desc, created_at desc
            limit 1`,
          [ws, keyword, locationCode, languageCode],
        );
        check = rows[0] ?? null;
      } catch (error) {
        // Before migration 0226 there are no research checks; rank pages still show.
        if (error?.code !== '42P01' && error?.code !== '42703') throw error;
      }
      const { rows: intents } = await pool.query(
        `select task_id, to_char(run_date, 'YYYY-MM-DD') as run_date, depth, target_domain, device, language_code
           from seo_rank_intents
          where workspace_id = $1 and keyword = $2 and location_code = $3 and task_id is not null
            and run_date > current_date - ${TASK_RETENTION_DAYS}
          order by run_date desc, (language_code = $4) desc, (device = 'desktop') desc
          limit 1`,
        [ws, keyword, locationCode, languageCode],
      );
      const rank = intents[0] ?? null;
      const held = check && (!rank || check.run_date >= rank.run_date) ? { ...check, source: 'research' } : rank ? { ...rank, source: 'rank' } : null;
      if (!held) {
        return {
          status: 'not_held',
          reason:
            'We hold no result page for this search in this country — no rank check of the last ' +
            `${TASK_RETENTION_DAYS} days and no check from research — so there is nothing to show without buying one.`,
        };
      }
      const about = { source: held.source, runDate: held.run_date, device: held.device, languageCode: held.language_code };
      if (held.source === 'research' && held.status === 'read' && held.page) {
        return { status: 'read', ...about, depth: normaliseDepth(held.depth), ...held.page };
      }
      if (!configured) return NOT_CONFIGURED;
      const got = await readTask(ws, held);
      if (got.status !== 'read') return { ...got, ...about };
      if (held.source === 'research') {
        // STORED ONCE READ: the next open is a read of our own table, and the
        // page outlives the provider's thirty-day hold.
        await pool.query(
          `update seo_serp_checks set status = 'read', page = $2::jsonb, read_at = now() where id = $1`,
          [held.id, JSON.stringify(got.page)],
        );
      }
      return { status: 'read', ...about, depth: got.depth, ...got.page };
    },

    async 'serp-locations'(ws, body) {
      const iso = isoForCountry(body.country);
      if (!/^[a-z]{2}$/.test(iso)) throw new Error('Pick a country first. Nothing was read.');
      const hit = lists.get(iso);
      if (hit && Date.now() - hit.at < LIST_TTL_MS) return { status: 'listed', country: iso, locations: hit.locations };
      if (!configured) return NOT_CONFIGURED;
      try {
        const got = await dataForSeoGet(`${SERP_LOCATIONS_PATH}/${iso}`, dfsCtx);
        if (got.costUsd > 0) await meter(ws, got.costUsd);
        const locations = got.results
          .filter((row) => PLACE_TYPES.has(row?.location_type) && Number.isInteger(row?.location_code))
          .map((row) => ({
            locationCode: row.location_code,
            locationName: String(row.location_name ?? ''),
            locationType: row.location_type,
          }));
        lists.set(iso, { at: Date.now(), locations });
        return { status: 'listed', country: iso, locations };
      } catch {
        return {
          status: 'unreadable',
          reason: 'The list of cities could not be read just now. The whole country still works.',
        };
      }
    },
  };
}

/** Tests only: forget every cached city list. */
export function resetLocationLists() {
  lists.clear();
}
