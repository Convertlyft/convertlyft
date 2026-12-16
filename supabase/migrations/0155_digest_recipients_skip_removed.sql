create or replace function digest_recipient_emails(p_workspace_id uuid)
returns table (user_id uuid, email text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select m.user_id, u.email
  from workspace_members m
  join auth.users u on u.id = m.user_id
  left join digest_email_prefs p
    on p.workspace_id = m.workspace_id and p.user_id = m.user_id
  where m.workspace_id = p_workspace_id
    and m.user_id is not null
    and m.removed_at is null
    and u.email is not null and u.email <> ''
    and p.unsubscribed_at is null
  order by u.email asc;
$$;
