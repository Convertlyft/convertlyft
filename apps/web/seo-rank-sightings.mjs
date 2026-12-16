// THE RIVALS ON A PAGE WE ALREADY READ (CVL-482 1.2).
//
// The nightly collector (lib/dataforseo-rank-collect.ts `collectTask`) stores
// every other site on a bought result page as a competitor sighting, plus the
// page's block types and "people also ask" questions. "Check now"
// (seo-rank-poll.mjs) read the same page and kept only the owner's own
// position, so a check the owner pressed showed every rival as "not read yet".
//
// This is the plain-ESM copy of that collector's rule, because this service is
// vendored as plain JavaScript and cannot import a `.ts` file (the boundary
// seo-client.mjs's own `competitorsWithin` copy already lives with).
// seo-rank-sightings.test.ts pins it to the TypeScript collector's answer, so
// the two cannot drift quietly.
//
// It is written only at the point the caller has passed every guard the
// collector applies (a reply, not refused, not a parse failure), and dated by
// the ROW's run_date: a re-read of a days-old reply is that day's page.
import { competitorsWithin, dataForSeoGet, isParseFailure, normaliseDomain, SERP_TASK_GET_ADVANCED_PATH } from './seo-client.mjs';
import { siteFields } from './seo-serp-site.mjs'; // CVL-621

const TITLE_MAX = 300;
const SNIPPET_MAX = 500;

/** The page's block types (lib/dataforseo-rank.ts itemTypesOn). */
export function itemTypesOn(items) {
  return [...new Set((items ?? []).map((item) => item?.type).filter(Boolean))].sort();
}

/** The "people also ask" questions on the page (lib/dataforseo-rank.ts questionsOn). Nothing inferred. */
export function questionsOn(items) {
  const out = [];
  for (const item of items ?? []) {
    if (item?.type !== 'people_also_ask') continue;
    for (const row of item.items ?? []) {
      const title = typeof row?.title === 'string' ? row.title.trim() : '';
      if (title !== '') out.push(title);
    }
  }
  return [...new Set(out)];
}

/**
 * Every site on the page, the collector's way (dataforseo-rank-collect.ts competitorSightings): tracked rivals as
 * ranked / not_seen within the depth read, every other organic site and map-pack business as 'untracked'. The owner's
 * own domain (the row's, not today's setting) is never a rival.
 */
export function sightingsOn(items, competitors, targetDomain, depth) {
  const target = normaliseDomain(targetDomain);
  // CVL-621: by the site behind each result (as competitorsWithin reads it), never Google's redirect host.
  const byDomain = new Map((items ?? []).filter((i) => i?.type === 'organic').map((i) => [siteFields(i).domain, i]).filter(([d]) => d).map(([d, i]) => [normaliseDomain(d), i]));
  const found = new Map(competitorsWithin(items ?? [], targetDomain, depth).map((s) => {
    const item = byDomain.get(s.domain);
    return [s.domain, {
      ...s,
      title: typeof item?.title === 'string' ? item.title.slice(0, TITLE_MAX) : null,
      snippet: typeof item?.description === 'string' ? item.description.slice(0, SNIPPET_MAX) : null,
    }];
  }));
  const local = new Map();
  for (const item of items ?? []) {
    if (item?.type !== 'local_pack' || !item.domain || typeof item.rank_group !== 'number') continue;
    const domain = normaliseDomain(item.domain);
    if (!domain || domain === target || local.has(domain)) continue;
    local.set(domain, item.rank_group);
  }
  const out = [];
  const tracked = new Set();
  for (const raw of competitors ?? []) {
    const domain = normaliseDomain(raw);
    if (!domain || domain === target) continue;
    tracked.add(domain);
    const hit = found.get(domain);
    out.push(hit
      ? { domain, status: 'ranked', position: hit.position, url: hit.url, localPosition: local.get(domain) ?? null, title: hit.title, snippet: hit.snippet }
      : { domain, status: 'not_seen', position: null, url: null, localPosition: local.get(domain) ?? null });
  }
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

/** The tracked rivals, read as the collector reads them (packages/db trackedCompetitorDomains). */
export async function trackedDomains(pool, ws) {
  const { rows } = await pool.query(
    `select domain from seo_competitors where workspace_id = $1 and tier in ('primary', 'secondary') order by domain`,
    [ws],
  );
  return rows.map((r) => r.domain);
}

/** The same upsert as packages/db recordCompetitorSightings: one row per (workspace, tag, domain). */
export async function recordSightings(pool, ws, { tag, runDate, depth }, sightings) {
  if (sightings.length === 0) return;
  await pool.query(
    `insert into seo_competitor_sightings
       (workspace_id, tag, domain, run_date, depth, status, position, url, local_position, title, snippet, observed_at)
     select $1, $2, s.domain, $3::date, $4, s.status, s.position, s.url, s.local_position, s.title, s.snippet, now()
       from unnest($5::text[], $6::text[], $7::int[], $8::text[], $9::int[], $10::text[], $11::text[])
         as s(domain, status, position, url, local_position, title, snippet)
     on conflict (workspace_id, tag, domain) do update set
       status = excluded.status, position = excluded.position, url = excluded.url,
       local_position = excluded.local_position, title = excluded.title, snippet = excluded.snippet,
       run_date = excluded.run_date, depth = excluded.depth, observed_at = now()`,
    [
      ws, tag, runDate, depth,
      sightings.map((s) => normaliseDomain(s.domain)),
      sightings.map((s) => s.status),
      sightings.map((s) => s.position),
      sightings.map((s) => s.url),
      sightings.map((s) => s.localPosition ?? null),
      sightings.map((s) => s.title ?? null),
      sightings.map((s) => s.snippet ?? null),
    ],
  );
}

/**
 * Store what else the page said: the rivals, the block types and the questions. `row` is a seo_rank_intents row
 * ({ tag, run_date, depth, target_domain }). COALESCE on the page facts, as recordRankOutcome does: a page with none
 * never erases what an earlier read saw.
 */
export async function savePageExtras(pool, ws, row, items, competitors) {
  await recordSightings(pool, ws, { tag: row.tag, runDate: row.run_date, depth: row.depth }, sightingsOn(items, competitors, row.target_domain, row.depth));
  const types = itemTypesOn(items);
  const questions = questionsOn(items);
  await pool.query(
    `update seo_rank_intents set serp_item_types = coalesce($3, serp_item_types), serp_questions = coalesce($4, serp_questions)
      where workspace_id = $1 and tag = $2`,
    [ws, row.tag, types.length ? types : null, questions.length ? questions : null],
  );
}

// ── The 30-day refill ────────────────────────────────────────────────────────

/** The vendor keeps a task's result for thirty days and re-reading it inside that is free (task_get, DataForSEO docs). */
export const REFILL_DAYS = 29; // one day inside the vendor's thirty, so an id never expires mid-run
/** Per site per run, oldest first; the same ceiling as CARRIED_OVER_COLLECT_LIMIT in lib/dataforseo-rank-batch.ts. */
export const REFILL_LIMIT = 200;

/**
 * Checks of the last REFILL_DAYS days that read a page (ranked or not seen) and stored no rival for it — the ones
 * "Check now" collected before 1.2. A tag with any sighting is done, and so is a tag whose page facts were stored
 * (serp_item_types not null: the nightly collector, Check now since 1.2, or a refill re-read that found no rival — its
 * done-marker, '{}' when the page had no block types). So a second run finds nothing and writes nothing.
 */
export async function refillCandidates(pool, ws, limit = REFILL_LIMIT) {
  const { rows } = await pool.query(
    `select i.tag, i.task_id, i.depth, i.target_domain, i.run_date::text as run_date
       from seo_rank_intents i
      where i.workspace_id = $1 and i.task_id is not null and i.status in ('ranked', 'not_seen')
        and i.target_domain is not null
        and i.run_date >= current_date - ${REFILL_DAYS}
        and i.serp_item_types is null
        and not exists (select 1 from seo_competitor_sightings s where s.workspace_id = i.workspace_id and s.tag = i.tag)
      order by i.run_date asc, i.tag asc
      limit ${Number(limit)}`,
    [ws],
  );
  return rows;
}

/**
 * Re-read stored tasks and store their rivals. DRY RUN unless `apply`: it reads nothing from the vendor and writes
 * nothing, only counts what it would re-read. With `apply`, the FIRST reply's `cost` is logged, and any reply that
 * costs more than 0 stops the run before a second one is read (the free re-read is the vendor's documented rule; the
 * money is checked, not assumed).
 */
export async function refillSightings({ pool, ws, dfsCtx, apply = false, limit = REFILL_LIMIT, get = dataForSeoGet, log = () => {} }) {
  const rows = await refillCandidates(pool, ws, limit);
  const out = { workspace: ws, mode: apply ? 'apply' : 'dry-run', candidates: rows.length, refilled: 0, skipped: 0, firstCostUsd: null, stoppedOnCost: false };
  if (!apply || rows.length === 0) return out;
  const competitors = await trackedDomains(pool, ws);
  for (const row of rows) {
    let got;
    try {
      got = await get(`${SERP_TASK_GET_ADVANCED_PATH}/${row.task_id}`, dfsCtx);
    } catch {
      out.skipped += 1; // transport weather or an expired id: nothing written, a later run may try again
      continue;
    }
    const cost = typeof got.costUsd === 'number' ? got.costUsd : null;
    if (out.firstCostUsd === null) {
      out.firstCostUsd = cost;
      log({ workspace: ws, firstBatchCostUsd: cost });
    }
    if (cost === null || cost > 0) {
      out.stoppedOnCost = true;
      log({ workspace: ws, stopped: 'the vendor charged (or did not say) for a re-read', costUsd: cost });
      break;
    }
    const result = got.failedTasks?.length ? null : got.results?.[0];
    const items = result?.items ?? [];
    if (!result || isParseFailure({ itemsCount: result.items_count ?? items.length, seResultsCount: result.se_results_count ?? 0 })) {
      out.skipped += 1;
      continue;
    }
    await savePageExtras(pool, ws, row, items, competitors);
    // The done-marker: a page read with no rival and no block type still leaves serp_item_types set ('{}').
    await pool.query(`update seo_rank_intents set serp_item_types = coalesce(serp_item_types, '{}') where workspace_id = $1 and tag = $2`, [ws, row.tag]);
    out.refilled += 1;
  }
  return out;
}
