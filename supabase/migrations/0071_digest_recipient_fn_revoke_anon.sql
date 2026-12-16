do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function digest_recipient_emails(uuid) from anon, authenticated;
  end if;
end $$;
