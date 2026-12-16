create table if not exists seo_domain_overviews (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  target         text not null,
  location_code  integer not null,
  language_code  text not null,
  taken_on       date not null default current_date,
  read_at        timestamptz not null default now(),
  cost_usd       numeric,
  total_count    integer,
  metrics        jsonb,
  keywords       jsonb not null default '[]'::jsonb,
  status         text not null default 'done',
  claim_key      text
);

create unique index if not exists idx_seo_domain_overviews_claim
  on seo_domain_overviews (claim_key);

create index if not exists idx_seo_domain_overviews_ws
  on seo_domain_overviews (workspace_id, read_at desc);

alter table seo_domain_overviews enable row level security;
do $$
begin
  revoke all on seo_domain_overviews from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_domain_overviews is
  'SEO Domain overview (wave 2, P5): one owner-pressed lookup of a domain in one market, the provider''s ranked-keywords reply as the room reads it. Bought once; re-opening it is a read.';
