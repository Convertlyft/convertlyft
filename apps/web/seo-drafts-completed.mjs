// CVL-480 D32: the drafts that went live (Published), for the SEO room's Completed list: newest first, with the address
// and the day they went live. Apart from the Drafts page so the page itself pages only the work still to do
// (readDrafts `status: 'open'`), and Completed shows every recent one, not the ones a page of 50 happened to hold.
/** Most items a Completed list shows (Content briefs and Drafts alike); its heading counts them all. */
export const COMPLETED_MAX = 50;

/** `run` is (sql, params) => rows. The newest COMPLETED_MAX, and how many there are in all. */
export async function completedDrafts(run, ws) {
  const rows = await run(
    `select id::text as id, title, page_url, source_kind, source_ref, published_url, published_at, meta <> '' as has_meta, h1 <> '' as has_h1,
            count(*) over ()::int as total
       from seo_drafts where workspace_id = $1 and status = 'published'
      order by published_at desc nulls last, updated_at desc limit ${COMPLETED_MAX}`, [ws]);
  return { total: rows[0]?.total ?? 0, items: rows.map((r) => ({
    id: r.id, title: r.title, page: r.page_url, kind: r.source_kind, sourceRef: r.source_ref,
    fields: ['meta', 'h1'].filter((f) => r[`has_${f}`]), publishedUrl: r.published_url ?? null, publishedAt: r.published_at ?? null,
  })) };
}
