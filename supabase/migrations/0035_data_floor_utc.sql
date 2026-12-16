alter table workspaces alter column data_floor set default ((now() at time zone 'utc')::date);

update workspaces
   set data_floor = (created_at at time zone 'utc')::date
 where data_floor = (created_at at time zone 'utc')::date + 1
   and (created_at at time zone 'utc')::date >= date '2026-08-10';
