create or replace function rollup_hour_mark_day() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_now  timestamp := date_trunc('hour', now() at time zone 'UTC');
  v_rows jsonb;
begin
  if tg_op = 'DELETE' and coalesce(current_setting('cvl.rollup_prune', true), '') = 'on' then
    return null;
  end if;
  if tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object('w', workspace_id, 'h', hour)) into v_rows
      from (select distinct o.workspace_id, o.hour from old_rows o where o.hour > '-infinity'::timestamp and o.hour < v_now
              and exists (select 1 from rollup_local_day_state s where s.workspace_id = o.workspace_id)) c;
  else
    select jsonb_agg(jsonb_build_object('w', workspace_id, 'h', hour)) into v_rows
      from (select distinct n.workspace_id, n.hour from new_rows n where n.hour > '-infinity'::timestamp and n.hour < v_now
              and exists (select 1 from rollup_local_day_state s where s.workspace_id = n.workspace_id)) c;
  end if;
  if v_rows is null then
    return null;
  end if;
  insert into rollup_local_day_dirty (workspace_id, hour)
  select (x->>'w')::uuid, (x->>'h')::timestamp from jsonb_array_elements(v_rows) x;
  if tg_op <> 'INSERT' then
    perform rollup_local_day_forget(v_rows);
  end if;
  return null;
end $$;
