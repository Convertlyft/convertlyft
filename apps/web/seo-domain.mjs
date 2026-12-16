// SEO wave 2, P5 — DOMAIN OVERVIEW: what any domain ranks for in Google.
// Wave 4, D — the same lookup with a SCOPE (whole domain, one host, pages
// under a path) and a DEPTH (100, 500 or 1,000 searches).
//
// ONE PAID HANDLER, TWO FREE READS.
//   - `domain-overview` (POST /seo/action) buys ONE ranked-keywords request
//     for the domain, in the country the owner picked, at the scope and depth
//     the owner picked, only when the owner presses Buy behind the "about $X"
//     confirm. The figure is `domainLookupEstimate(depth)`
//     (src/dashboard/seo/domain-overview.js), the same 0.011 + 0.00011 × limit
//     that `suggest-keywords` already gates the same request on; the confirm
//     prints it and `paidPrelude` checks it against today's ceiling BEFORE
//     anything is sent. A scope is the provider's own filter on the same
//     request, so it costs no more; a filtered reply carries fewer rows, so
//     the estimate stays the most it can cost.
//   - GET /seo/domain lists this workspace's newest 20 lookups WITHOUT their
//     rows (a 1,000-row lookup is ~200 KB; twenty of them would pass the 2 MB
//     ceiling), and GET /seo/domain?id= reads one lookup with its rows.
//     Re-opening, sorting, filtering and paging are reads of what was bought,
//     never a new request (open-seo re-buys on every one; we do not).
//
// THE TABLE MAY NOT BE THERE YET (0222), OR NOT HAVE ITS SCOPE COLUMNS (0231).
// Without 0222 the read answers `{ migrated: false }` and the handler refuses
// with `not_migrated` before the budget gate. Without 0231 the whole-domain,
// 100-search lookup works exactly as before, and a scoped or deeper press is
// refused with `not_migrated` before the gate: nothing is bought that could
// not be stored with its scope.
//
// WHAT IS STORED is the reply as the room reads it: the provider's own
// `metrics` block (searches the domain ranks for, estimated traffic, position
// spread) and up to `depth` rows (search, position, volume, estimated traffic,
// CPC, difficulty, intent, page). Everything in it is the provider's model;
// the room says "estimated" beside it.
import { RANKED_KEYWORDS_PATH, normaliseDomain, postWithRetry } from './seo-client.mjs';
import { cleanDomain, cleanLocale, numOrNull, strOrNull } from './seo-guards.mjs';
import { actionFailureResult } from './seo-refusals.mjs';
import { resolveKeywordDataLanguage } from './src/dashboard/seo/locations.js';
import { measuredFor } from './seo-domain-measured.mjs';
import { DOMAIN_DEPTHS, DOMAIN_LOOKUP_LIMIT, cleanScope, domainReserveUsd } from './src/dashboard/seo/domain-overview.js';

/** The scope columns, or their pre-0231 values. */
const scopeCols = (scoped) => (scoped ? 'scope, path, depth' : `'domain'::text as scope, ''::text as path, 100 as depth`);

/** One lookup's fields, without or with its rows. (No backticks: a template literal.) */
const lookupJson = (withRows) => `json_build_object(
        'id', id, 'target', target, 'scope', scope, 'path', path, 'depth', depth,
        'locationCode', location_code, 'languageCode', language_code, 'takenOn', taken_on, 'readAt', read_at,
        'costUsd', cost_usd, 'totalCount', total_count, 'metrics', metrics,
        ${withRows ? `'keywords', keywords` : `'rows', jsonb_array_length(keywords)`})`;

/** The newest 20 lookups, newest first, without their rows. */
export const domainListSql = (scoped) => `
select json_build_object(
  'migrated', true,
  'scoped', ${scoped ? 'true' : 'false'},
  'lookups', (
    select coalesce(json_agg(${lookupJson(false)} order by read_at desc), '[]'::json)
    from (select id, target, ${scopeCols(scoped)}, location_code, language_code, taken_on, read_at,
                 cost_usd, total_count, metrics, keywords
            from seo_domain_overviews where workspace_id = $1 and status = 'done'
           order by read_at desc limit 20) d)
) blob
`;

/** One stored lookup of this workspace, with its rows. */
export const domainOneSql = (scoped) => `
select json_build_object('migrated', true, 'lookup', (
  select ${lookupJson(true)}
    from (select id, target, ${scopeCols(scoped)}, location_code, language_code, taken_on, read_at,
                 cost_usd, total_count, metrics, keywords
            from seo_domain_overviews where workspace_id = $1 and id = $2::uuid and status = 'done') d)) blob
`;

/** How long a press holds its claim: a second press for the same domain and
 *  country inside it buys nothing and is pointed at the first. */
export const CLAIM_MINUTES = 10;

/**
 * The claim's key: R1's workspace, domain, country, language and window,
 * extended (wave 4) with scope, path and depth. The whole-domain, 100-search
 * press keeps R1's exact key, so a claim made before this change still holds.
 */
export function claimKey(ws, target, locationCode, language, now = Date.now(), { scope = 'domain', path = '', depth = DOMAIN_LOOKUP_LIMIT } = {}) {
  const extra = scope === 'domain' && depth === DOMAIN_LOOKUP_LIMIT ? '' : `|${scope}|${path}|${depth}`;
  return `${ws}|${target}|${locationCode}|${language}${extra}|${Math.floor(now / (CLAIM_MINUTES * 60_000))}`;
}

/** Whether 0222's table exists, and whether 0231 gave it its scope columns. */
export async function domainStore(pool) {
  const { rows } = await pool.query(`
    select to_regclass('public.seo_domain_overviews') is not null as ok,
           exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'seo_domain_overviews' and column_name = 'scope') as scoped`);
  return { ok: rows[0]?.ok === true, scoped: rows[0]?.scoped === true };
}

/** Whether migration 0222 has been applied to this database. */
export async function domainStoreExists(pool) {
  return (await domainStore(pool)).ok;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /seo/domain's blob for one workspace: the list, or one lookup by `id`.
 * @param {any} pool
 * @param {string} ws
 * @param {string | null} [id]
 */
export async function domainBlob(pool, ws, id = null) {
  const store = await domainStore(pool);
  if (id != null) {
    if (!store.ok || !UUID_RE.test(String(id))) return { migrated: store.ok, lookup: null };
    const { rows } = await pool.query(domainOneSql(store.scoped), [ws, id]);
    const blob = rows[0]?.blob ?? { migrated: true, lookup: null };
    // Touch-ups #14: this site's own measured organic visits, for its own domain only.
    if (!blob.lookup) return blob;
    // A failed measured read must not take the provider's estimate down with it.
    const measured = await measuredFor(pool, ws, blob.lookup).catch(() => ({ error: true }));
    return { ...blob, measured };
  }
  if (!store.ok) return { migrated: false, lookups: [] };
  const { rows } = await pool.query(domainListSql(store.scoped), [ws]);
  return rows[0]?.blob ?? { migrated: true, scoped: store.scoped, lookups: [] };
}

/** A LIKE pattern's own wildcards, escaped (the path may hold an underscore). */
const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * The scope as the provider's filter on the ranked-keywords request, on
 * open-seo's pattern (researchScopeFilters.ts): a domain target rolls up the
 * host AND its subdomains, so a narrower scope pins the result's host, and a
 * path adds the path or anything under it — never a sibling like /blogging.
 * Undefined for the whole domain.
 */
export function rankedKeywordsFilters(scope, host, path) {
  if (scope === 'domain') return undefined;
  const pin = ['ranked_serp_element.serp_item.domain', 'in', [host, `www.${host}`]];
  if (scope === 'host') return [pin];
  const rel = 'ranked_serp_element.serp_item.relative_url';
  const esc = escapeLike(path);
  return [pin, 'and', [[rel, '=', path], 'or', [rel, 'like', `${esc}/%`], 'or', [rel, 'like', `${esc}?%`]]];
}

/**
 * The ranked-keywords reply, read: the domain-wide `metrics` block as sent,
 * the total count, and one row per search. NULL, never 0, for a figure the
 * reply did not carry.
 */
export function readDomainOverview(results) {
  const result = (results ?? [])[0] ?? {};
  const keywords = [];
  for (const item of result?.items ?? []) {
    const data = item?.keyword_data ?? {};
    const keyword = strOrNull(data.keyword ?? item?.keyword);
    if (!keyword) continue;
    const serp = item?.ranked_serp_element?.serp_item ?? {};
    keywords.push({
      keyword,
      position: numOrNull(serp.rank_absolute ?? serp.rank_group),
      volume: numOrNull(data.keyword_info?.search_volume),
      traffic: numOrNull(serp.etv),
      cpc: numOrNull(data.keyword_info?.cpc),
      kd: numOrNull(data.keyword_properties?.keyword_difficulty),
      intent: strOrNull(data.search_intent_info?.main_intent),
      url: strOrNull(serp.url ?? serp.relative_url),
    });
  }
  return {
    totalCount: numOrNull(result?.total_count),
    metrics: result?.metrics && typeof result.metrics === 'object' ? result.metrics : null,
    keywords,
  };
}

/** The scope, path and depth of a press, or a refusal. Nothing is bought on a refusal. */
function cleanPress(body) {
  const depth = body.depth == null ? DOMAIN_LOOKUP_LIMIT : Number(body.depth);
  if (!DOMAIN_DEPTHS.includes(depth)) {
    return { refused: `A lookup reads ${DOMAIN_DEPTHS.join(', ')} searches; pick one of those. Nothing was bought.` };
  }
  const path = String(body.path ?? '').replace(/\/+$/, '');
  const scope = cleanScope(body.scope, path);
  if (!scope) {
    return { refused: 'Pick a scope: the whole domain, one subdomain, or a path like /blog. Nothing was bought.' };
  }
  return { scope, path: scope === 'path' ? path : '', depth };
}

/** The paid handler, bound to one server's gates (createSeoActions' ctx). */
/** Labs historical rank overview: organic keywords and estimated traffic per month (S14 trend). */
export const HISTORICAL_RANK_PATH = '/dataforseo_labs/google/historical_rank_overview/live';
export function readRankHistory(results) {
  const items = (results ?? []).flatMap((r) => r?.items ?? []);
  return items
    .map((i) => ({ year: i.year, month: i.month, keywords: i.metrics?.organic?.count ?? null, traffic: i.metrics?.organic?.etv ?? null }))
    .filter((m) => m.year && m.month)
    .sort((a, b) => a.year - b.year || a.month - b.month)
    .slice(-12);
}

export function createDomainActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;
  return {
    async 'domain-overview'(ws, body) {
      const domain = cleanDomain(body.domain);
      const press = cleanPress(body);
      if (press.refused) return { status: 'refused', reason: press.refused };
      const { scope, path, depth } = press;
      // THE COUNTRY IS THE OWNER'S PICK, else the site's own primary market.
      // [removed when published: a note that named a real site or a private business detail]
      // is the defect S30 removed.
      const market = body.location_code ? null : await primaryRankMarket(ws);
      if (!body.location_code && !market) {
        return { status: 'refused', reason: 'Pick a country to look the domain up in. Nothing was bought.' };
      }
      const { locationCode, languageCode } = cleanLocale({
        location_code: body.location_code ?? market?.location_code,
        language_code: body.language_code ?? market?.language_code,
      });
      // The provider's keyword data serves a country's own languages only and
      // charges for a refusal; snap rather than buy one.
      const language = resolveKeywordDataLanguage(locationCode, languageCode);
      const store = await domainStore(pool);
      const plain = scope === 'domain' && depth === DOMAIN_LOOKUP_LIMIT;
      if (!store.ok || (!plain && !store.scoped)) {
        return {
          status: 'not_migrated',
          reason: store.ok
            ? 'A scoped or deeper lookup needs a database change on our side that has not been applied yet, so nothing was bought. The whole domain, 100 searches deep, can be looked up now.'
            : 'Domain lookups need a database change on our side that has not been applied yet, so nothing was bought.',
        };
      }
      // CLAIM BEFORE THE GATE (a double press buys once). A lookup of the
      // same domain, scope and country, at least this deep, already done or
      // in flight in the window is answered from it; the unique key makes two
      // concurrent presses race for one row, and only the winner reaches the
      // provider.
      const target = normaliseDomain(domain);
      const key = claimKey(ws, target, locationCode, language, Date.now(), { scope, path, depth });
      const same = store.scoped ? 'and scope = $6 and path = $7 and depth >= $8' : '';
      const recent = await pool.query(
        `select id, status from seo_domain_overviews
          where workspace_id = $1 and target = $2 and location_code = $3 and language_code = $4
            and read_at > now() - make_interval(mins => $5) ${same}
          order by read_at desc limit 1`,
        [ws, target, locationCode, language, CLAIM_MINUTES, ...(store.scoped ? [scope, path, depth] : [])],
      );
      const claimed = recent.rows[0] ? { rows: [] } : await pool.query(
        store.scoped
          ? `insert into seo_domain_overviews (workspace_id, target, location_code, language_code, status, claim_key, scope, path, depth)
             values ($1, $2, $3, $4, 'pending', $5, $6, $7, $8) on conflict (claim_key) do nothing returning id`
          : `insert into seo_domain_overviews (workspace_id, target, location_code, language_code, status, claim_key)
             values ($1, $2, $3, $4, 'pending', $5) on conflict (claim_key) do nothing returning id`,
        [ws, target, locationCode, language, key, ...(store.scoped ? [scope, path, depth] : [])],
      );
      const id = claimed.rows[0]?.id;
      if (!id) {
        const prior = recent.rows[0] ?? (await pool.query(
          `select id, status from seo_domain_overviews where claim_key = $1`,
          [key],
        )).rows[0];
        return prior?.status === 'done'
          ? { status: 'already_looked_up', id: prior.id, target, reason: `${target} was looked up in the last ${CLAIM_MINUTES} minutes, so nothing was bought again. It is in your stored lookups.` }
          : { status: 'in_flight', target, reason: `A lookup of ${target} is already running, so nothing was bought again.` };
      }
      const release = () => pool.query(`delete from seo_domain_overviews where id = $1 and status = 'pending'`, [id]).catch(() => {});
      const prelude = await paidPrelude(ws, domainReserveUsd(depth, scope === 'domain' && body.trend === true));
      if (prelude) await release(); // the claim goes with a refusal, so a later press can buy
      if (prelude) return prelude;
      try {
        const filters = rankedKeywordsFilters(scope, target, path);
        const posted = await postWithRetry(
          RANKED_KEYWORDS_PATH,
          [{
            target: domain,
            location_code: locationCode,
            language_code: language,
            limit: depth,
            // The searches that bring it the most, as open-seo orders them.
            order_by: ['ranked_serp_element.serp_item.etv,desc'],
            ...(filters ? { filters } : {}),
          }],
          dfsCtx,
        );
        await meter(ws, posted.costUsd);
        const read = readDomainOverview(posted.results);
        // SEO room rebuild (S14): the 12-month trend, when the room asks for it in the
        // same press. One more small read; a failure keeps the lookup, no trend.
        let costUsd = posted.costUsd;
        if (scope === 'domain' && body.trend === true) {
          try {
            const hist = await postWithRetry(HISTORICAL_RANK_PATH, [{ target: domain, location_code: locationCode, language_code: language }], dfsCtx);
            await meter(ws, hist.costUsd);
            costUsd += hist.costUsd;
            read.metrics = { ...(read.metrics ?? {}), history: readRankHistory(hist.results) };
          } catch (error) {
            await meterRefusal(ws, error);
          }
        }
        await pool.query(
          `update seo_domain_overviews
              set status = 'done', taken_on = current_date, read_at = now(), cost_usd = $2,
                  total_count = $3, metrics = $4::jsonb, keywords = $5::jsonb
            where id = $1`,
          [id, costUsd, read.totalCount, JSON.stringify(read.metrics), JSON.stringify(read.keywords)],
        );
        bust(ws);
        return { status: 'looked_up', id, target: domain, count: read.keywords.length, costUsd };
      } catch (error) {
        await release();
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the domain lookup');
      }
    },
  };
}
