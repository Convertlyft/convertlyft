alter table funnels add column if not exists default_for text null;
alter table funnel_steps add column if not exists page_type text null;
alter table funnel_steps add column if not exists or_event_keys text[] null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'funnels_default_for_check') then
    alter table funnels add constraint funnels_default_for_check
      check (default_for is null
             or (kind = 'steps' and default_for in ('shop', 'service', 'lead_gen', 'saas', 'content')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_page_type_check') then
    alter table funnel_steps add constraint funnel_steps_page_type_check
      check (page_type is null
             or (event_key = 'pageview' and path_contains is null and or_event_keys is null
                 and page_type in ('home', 'category_listing', 'product', 'cart', 'checkout', 'pricing',
                   'signup', 'contact', 'booking', 'service', 'blog_post', 'blog_index', 'about',
                   'legal', 'thank_you', 'other')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_or_event_keys_check') then
    alter table funnel_steps add constraint funnel_steps_or_event_keys_check
      check (or_event_keys is null
             or (cardinality(or_event_keys) between 1 and 4
                 and array_to_string(or_event_keys, ',') ~ '^[A-Za-z0-9_]{1,40}(,[A-Za-z0-9_]{1,40}){0,3}$'));
  end if;
end $$;

create unique index if not exists funnels_one_default_per_workspace
  on funnels (workspace_id) where default_for is not null;
