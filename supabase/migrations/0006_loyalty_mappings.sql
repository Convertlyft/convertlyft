insert into event_mappings (workspace_id, event_key, stage_id)
select f.workspace_id, k.event_key, s.id
from funnels f
join stages s on s.funnel_id = f.id and s.key = 'loyalty'
cross join (values ('referral'), ('review')) as k (event_key)
on conflict (workspace_id, event_key) do nothing;
