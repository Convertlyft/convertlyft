set local lock_timeout = '3s';

revoke all on table public.visitors from workbench_reader;
grant select (id, workspace_id, created_at) on table public.visitors to workbench_reader;
drop policy if exists workbench_reader_read on public.visitors;
create policy workbench_reader_read on public.visitors for select to workbench_reader using (true);
