alter table seo_drafts add column if not exists owner_edited text[] not null default '{}';
alter table seo_drafts add column if not exists recheck jsonb;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_drafts to cvl_eraser;
  end if;
end $$;
