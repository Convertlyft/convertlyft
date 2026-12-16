do $$
begin
  if exists (
    select 1 from pg_constraint
     where conname = 'seo_log_hits_daily_family_check'
       and pg_get_constraintdef(oid) not like '%bingbot%'
  ) then
    alter table seo_log_hits_daily drop constraint seo_log_hits_daily_family_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_family_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_family_check
      check (agent_family in ('googlebot', 'google-other', 'bingbot', 'gptbot', 'oai-searchbot', 'chatgpt-user',
                              'perplexitybot', 'perplexity-user', 'claudebot'));
  end if;
end $$;
