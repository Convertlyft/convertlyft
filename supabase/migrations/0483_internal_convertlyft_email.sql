create or replace function public.is_internal_account(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    (select t.kind in ('internal', 'test') from public.admin_account_tags t where t.user_id = p_user_id),
    exists (select 1 from corpus.internal_users u where u.user_id = p_user_id))
    or exists (select 1 from auth.users a where a.id = p_user_id and split_part(lower(a.email), '@', 2) = 'convertlyft.example')
$$;
