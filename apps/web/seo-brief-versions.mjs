// CVL-626 B1 (owner 2026-10-30, 0516): every generation of an SEO content brief is kept, privately, in
// seo_brief_versions — the owner's store of what each build said, how it ended and what it cost. Written when a build
// ends (seo-flow-briefs.mjs: Ready, failed, off target) and, before the free rebuild replaces a brief, from its old
// content ('pre-rebuild', seo-brief-rebuild.mjs). Append-only; no screen reads it. A version that could not be kept is
// logged and never fails the brief: the owner's store must not cost a customer their brief.

/** CVL-626: the owner-paid rebuild of every brief, on vendor_calls (billed to Convertlyft). */
export const REBUILD_FEATURE = 'brief-rebuild';

/** The brief's row as it stands, appended as one version; its cost is the vendor calls its build id carries. */
export const KEEP_VERSION_SQL = `insert into seo_brief_versions
    (brief_id, workspace_id, location_code, keyword, page_url, source, build_id, status, suggestions_status, reason, fill_ins,
     suggestions, facts, groups, checklist, top_urls, own_facts, relevance, started_at, generated_at, ready_at, free_build, cost_usd)
  select b.id, b.workspace_id, b.location_code, b.keyword, b.page_url, $4, b.build_id, b.status, b.suggestions_status, b.reason,
         (b.suggestions ->> 'fillIns')::int, b.suggestions, b.facts, b.groups, b.checklist, b.top_urls, b.own_facts, b.relevance,
         b.started_at, b.generated_at, b.ready_at, b.free_build,
         (select sum(v.cost_usd) from vendor_calls v where b.build_id is not null and v.action_id = b.build_id)
    from seo_briefs b where b.workspace_id = $1 and b.location_code = $2 and b.keyword = $3`;

/**
 * Keep the brief's current row as a version. `source`: 'build' (a normal build ended), 'rebuild' (the free rebuild
 * ended), 'pre-rebuild' (what the free rebuild is about to replace).
 * @param {(sql: string, params?: unknown[]) => Promise<unknown>} q
 * @param {string} ws @param {number} loc @param {string} keyword @param {'build' | 'rebuild' | 'pre-rebuild'} source
 */
export async function keepVersion(q, ws, loc, keyword, source) {
  try {
    await q(KEEP_VERSION_SQL, [ws, loc, keyword, source]);
  } catch (error) {
    console.warn(`[briefs] version not kept for ${String(ws).slice(0, 8)} "${keyword}": ${error?.message ?? error}`);
  }
}
