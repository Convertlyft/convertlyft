do $$
begin
  create extension if not exists supabase_vault with schema vault;
exception when others then
  null;
end $$;

create table if not exists seo_site_access (
  workspace_id       uuid primary key references workspaces (id) on delete cascade,
  login_kind         text,
  login_origin       text,
  login_url          text,
  login_field_names  text[],
  login_secret_id    uuid,
  custom_robots_txt  text,
  url_rewrite        jsonb,
  updated_at         timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_site_access_login_check') then
    alter table seo_site_access add constraint seo_site_access_login_check check (
      (login_kind is null and login_origin is null and login_url is null and login_field_names is null
         and login_secret_id is null)
      or (login_kind = 'basic' and login_origin is not null and login_url is null and login_field_names is null
         and login_secret_id is not null)
      or (login_kind = 'form' and login_origin is not null and login_url is not null and login_field_names is not null
         and login_secret_id is not null)
    );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_site_access_sizes_check') then
    alter table seo_site_access add constraint seo_site_access_sizes_check check (
      (custom_robots_txt is null or octet_length(custom_robots_txt) <= 512000)
      and (login_url is null or char_length(login_url) <= 2048)
      and (url_rewrite is null or jsonb_typeof(url_rewrite) = 'object')
    );
  end if;
end $$;

alter table seo_site_access enable row level security;
do $$
begin
  revoke all on seo_site_access from anon, authenticated;
exception when undefined_object then
  null;
end $$;

create or replace function seo_site_login_put(
  p_workspace uuid, p_kind text, p_login_origin text, p_login_url text, p_field_names text[], p_secret text
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id   uuid;
  v_name text := 'seo-site-login:' || p_workspace::text;
begin
  if p_kind is null or p_kind not in ('basic', 'form') then
    raise exception 'a site login is basic or form';
  end if;
  if p_secret is null or length(p_secret) = 0 then
    raise exception 'a site login needs its secret';
  end if;
  if p_login_origin is null or length(p_login_origin) = 0 then
    raise exception 'a site login needs the origin it was saved for';
  end if;
  insert into seo_site_access (workspace_id) values (p_workspace) on conflict (workspace_id) do nothing;
  select login_secret_id into v_id from seo_site_access where workspace_id = p_workspace for update;
  if v_id is not null and exists (select 1 from vault.secrets where id = v_id) then
    perform vault.update_secret(v_id, p_secret);
  else
    delete from vault.secrets where name = v_name;
    v_id := vault.create_secret(p_secret, v_name, 'S28: the crawl login for this workspace''s site');
  end if;
  update seo_site_access
     set login_kind = p_kind,
         login_origin = p_login_origin,
         login_url = case when p_kind = 'form' then p_login_url end,
         login_field_names = case when p_kind = 'form' then p_field_names end,
         login_secret_id = v_id,
         updated_at = now()
   where workspace_id = p_workspace;
end;
$$;

create or replace function seo_site_login_reveal(p_workspace uuid)
returns table (login_kind text, login_origin text, login_url text, secret text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
    select a.login_kind, a.login_origin, a.login_url, d.decrypted_secret::text
      from seo_site_access a
      join vault.decrypted_secrets d on d.id = a.login_secret_id
     where a.workspace_id = p_workspace and a.login_kind is not null;
end;
$$;

create or replace function seo_site_login_clear(p_workspace uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  select login_secret_id into v_id from seo_site_access where workspace_id = p_workspace for update;
  if v_id is null then
    return false;
  end if;
  update seo_site_access
     set login_kind = null, login_origin = null, login_url = null, login_field_names = null, login_secret_id = null,
         updated_at = now()
   where workspace_id = p_workspace;
  delete from vault.secrets where id = v_id;
  return true;
end;
$$;

create or replace function seo_site_access_forget_secret()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.login_secret_id is not null then
    delete from vault.secrets where id = old.login_secret_id;
  end if;
  return old;
end;
$$;

drop trigger if exists seo_site_access_forget_secret on seo_site_access;
create trigger seo_site_access_forget_secret
  after delete on seo_site_access
  for each row execute function seo_site_access_forget_secret();

do $$
begin
  revoke all on function seo_site_login_put(uuid, text, text, text, text[], text) from public;
  revoke all on function seo_site_login_reveal(uuid) from public;
  revoke all on function seo_site_login_clear(uuid) from public;
  revoke all on function seo_site_access_forget_secret() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function seo_site_login_put(uuid, text, text, text, text[], text) from anon, authenticated;
    revoke all on function seo_site_login_reveal(uuid) from anon, authenticated;
    revoke all on function seo_site_login_clear(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function seo_site_login_put(uuid, text, text, text, text[], text) from service_role;
    revoke all on function seo_site_login_reveal(uuid) from service_role;
    revoke all on function seo_site_login_clear(uuid) from service_role;
    revoke all on function seo_site_access_forget_secret() from service_role;
  end if;
end $$;

comment on table seo_site_access is
  'S28. How the crawler gets into this workspace''s site: the login (kind, form URL and field names here; '
  'the credential itself in vault.secrets, by id), a custom robots.txt and URL rewriting rules.';
