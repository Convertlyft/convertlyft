// The recommendation lane's reading (D17, §7.3) — measurements only.
//
// THIS QUERY DOES NOT DECIDE ANYTHING. It answers "where is the busiest click
// on each page, and how many people scroll that far"; whether that is worth
// saying, and how to say it, was `packages/db/src/advice.ts`, through the
// assistant's cvl_recommendations (removed, CVL-1062). The `/advice` stat
// serves these rows as they are; nothing in this app calls recommend().
//
// TARGET-FIXED POINTS ARE EXCLUDED, exactly as the heatmap route excludes them:
// a sticky header is at every scroll offset at once, so its "depth" is a
// property of the viewport rather than of the page.
//
// THIRTY DAYS, and both coordinate shapes. `y_abs` with the row's own `doc_h`
// is the measured one; `page_y_pct` is what older rows carry. Mixing them
// without the rescale would put a pre-CVL-317 click at a depth it never had.

export const ADVICE_SQL = `
with clicks as (
  select coalesce(h.path, '/') as path,
         -- The published copy if we have it; otherwise the element itself rather
         -- than the whole ancestor chain, which is thirty characters of other
         -- people's markup and names nothing an owner would recognise.
         coalesce(nullif(h.element_text, ''), split_part(h.element_chain, '<', 1)) as element,
         count(*)::int as clicks,
         percentile_disc(0.5) within group (order by
           case
             when h.y_abs is not null and h.doc_h > 0
               then least(100, greatest(0, h.y_abs::numeric * 100 / h.doc_h))
             else h.page_y_pct::numeric
           end) as depth_pct
    from heatmap_points h
   where h.workspace_id = $1
     and not coalesce(h.target_fixed, false)
     and h.element_chain is not null
     and h.occurred_at > now() - interval '30 days'
   group by 1, 2
),
busiest as (
  select distinct on (path) path, element, clicks, depth_pct
    from clicks
   where depth_pct is not null
   order by path, clicks desc
),
-- ONE PASS OVER THE THIRTY DAYS OF pageleave (scale review 2026-10-06, F4). Reach was two
-- correlated subqueries per busiest path, each re-reading every pageleave: paths x traffic. Each
-- visitor's furthest scroll per page is taken once here; "reached" is that furthest >= the depth,
-- the same as "any of their leaves got there", and a visitor still counts once.
leaves as (
  select coalesce(s.path, '/') as path, s.visitor_id,
         max((s.properties->>'max_scroll')::double precision) as max_scroll
    from events_v2 s
   where s.workspace_id = $1 and s.event_key = 'pageleave'
     and s.visitor_id is not null
     and jsonb_typeof(s.properties->'max_scroll') = 'number'
     and s.occurred_at > now() - interval '30 days'
     -- Drops no row (ingest clamps occurred_at to at most 5 minutes
     -- after received_at) and skips the months before the thirty days.
     and s.received_at > now() - interval '30 days' - interval '5 minutes'
   group by 1, 2
),
reach as (
  select b.path, b.element, b.clicks, round(b.depth_pct)::int as depth_pct,
     -- REACH COMES FROM pageleave.max_scroll, the furthest a visitor got before
     -- leaving the page — the same reading pageEngagement medians, so the
     -- recommendation and the attention panel cannot disagree about one page.
     -- (scroll events carry a running depth instead; using those would count
     -- a visitor who passed the depth mid-page and one who ended there alike,
     -- and the sample would be a property of how much somebody wiggled.)
         count(l.visitor_id)::int as visitors,
         (count(l.visitor_id) filter (where l.max_scroll >= b.depth_pct))::int as reached
    from busiest b
    left join leaves l on l.path = b.path
   group by b.path, b.element, b.clicks, b.depth_pct
)
select json_build_object(
  'readings', (select coalesce(json_agg(json_build_object(
      'path', path, 'element', element, 'clicks', clicks,
      'depthPct', depth_pct, 'visitors', visitors, 'reached', reached
    ) order by clicks desc), '[]'::json) from reach)
) as blob
`;
