create table if not exists rollup_heat_day (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  path         text not null,
  device       text,
  channel      text,
  campaign     text,
  is_returning boolean not null,
  country      text,
  kind         text not null check (kind in ('click', 'rage', 'dead', 'first', 'error')),
  el           text not null,
  bx           smallint not null check (bx between 0 and 63),
  by           smallint not null check (by between 0 and 63),
  n            int not null
);
create unique index if not exists rollup_heat_day_key on rollup_heat_day
  (workspace_id, day, path, device, channel, campaign, is_returning, country, kind, el, bx, by) nulls not distinct;
create index if not exists rollup_heat_day_page on rollup_heat_day (workspace_id, path, day);

alter table rollup_heat_day enable row level security;

do $$
begin
  revoke all on rollup_heat_day from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_heat_day from cvl_dashboard;
    grant select on rollup_heat_day to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on rollup_heat_day from cvl_local_ro;
    grant select, insert, update, delete on rollup_heat_day to cvl_local_ro;
    grant select (created_at) on table public.visitors to cvl_local_ro;
  end if;
end $$;
