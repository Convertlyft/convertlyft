set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists public.ask_turn_feedback (
  turn_id      uuid not null references public.ask_turns(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  helpful      boolean,
  updated_at   timestamptz not null default now(),
  primary key (turn_id, user_id)
);
create index if not exists ask_turn_feedback_user on public.ask_turn_feedback (user_id);
create index if not exists ask_turn_feedback_ws on public.ask_turn_feedback (workspace_id);

comment on table public.ask_turn_feedback is
  'Helpful / Not helpful on a finished Ask answer, one row per (turn, member). helpful NULL = taken back (CVL-664).';

alter table public.ask_turn_feedback enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.ask_turn_feedback from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on table public.ask_turn_feedback from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on table public.ask_turn_feedback from cvl_dashboard;
    grant select, insert, update on table public.ask_turn_feedback to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on table public.ask_turn_feedback from cvl_eraser;
    grant select (workspace_id, user_id), delete on table public.ask_turn_feedback to cvl_eraser;
  end if;
end $$;

create or replace function admin_private.ask_turn_feedback_counts(p_since timestamptz)
returns table (turn_id uuid, helpful bigint, not_helpful bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_since is null or p_since < now() - interval '90 days' then
    raise exception 'ask_turn_feedback_counts: since must be within the last 90 days';
  end if;
  return query
    select f.turn_id, count(*) filter (where f.helpful), count(*) filter (where not f.helpful)
      from public.ask_turn_feedback f
      join public.ask_turns k on k.id = f.turn_id
     where k.created_at >= p_since
     group by f.turn_id;
end $$;

revoke all on function admin_private.ask_turn_feedback_counts(timestamptz) from public;

do $$
declare
  who text;
begin
  foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_dashboard', 'cvl_cron'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke all on function admin_private.ask_turn_feedback_counts(timestamptz) from %I', who);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant execute on function admin_private.ask_turn_feedback_counts(timestamptz) to cvl_admin;
  end if;
end $$;
