create table if not exists shopify_link_tokens (
  token_hash   text primary key,
  shop_domain  text not null,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  used_by      uuid
);
create index if not exists shopify_link_tokens_workspace_idx on shopify_link_tokens (workspace_id);
alter table shopify_link_tokens enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table shopify_link_tokens from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table shopify_link_tokens from cvl_cron;
  end if;
end $$;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on shopify_link_tokens from cvl_eraser;
    grant select (used_by, workspace_id), delete on shopify_link_tokens to cvl_eraser;
  end if;
end $$;
grant insert (token_hash, shop_domain, workspace_id, expires_at) on shopify_link_tokens to cvl_shopify;
drop policy if exists cvl_shopify_insert on shopify_link_tokens;
create policy cvl_shopify_insert on shopify_link_tokens for insert to cvl_shopify
  with check (shopify_app.is_our_shop(shop_domain) and shopify_app.is_shop_workspace(workspace_id));
