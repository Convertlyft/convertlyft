alter table public.seo_competitor_sightings add column if not exists title text;
alter table public.seo_competitor_sightings add column if not exists snippet text;
comment on column public.seo_competitor_sightings.title is
  'The organic result''s own title on the bought page (0372); null when not ranked or before 0372.';
comment on column public.seo_competitor_sightings.snippet is
  'The organic result''s own description on the bought page (0372); null when not ranked or before 0372.';

delete from public.seo_competitors c
 using public.seo_rank_targets t
 where t.workspace_id = c.workspace_id
   and lower(regexp_replace(t.target_domain, '^www\.', '')) = c.domain
   and c.tier = 'suggested' and c.state is null and c.promoted_at is null;
