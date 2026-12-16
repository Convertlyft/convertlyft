update seo_report_shares set revoked_at = now() where revoked_at is null;
update ask_turns set share_token = null where share_token is not null;

do $r$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on table public.share_links from cvl_dashboard;
  end if;
end $r$;
