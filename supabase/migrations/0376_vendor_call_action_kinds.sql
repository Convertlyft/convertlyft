alter table vendor_calls drop constraint if exists vendor_calls_action_kind_chk;
alter table vendor_calls add constraint vendor_calls_action_kind_chk
  check (action_kind is null or action_kind in (
    'plan', 'crawl', 'rank-check', 'research', 'ai-visibility', 'background',
    'brief', 'jev-check', 'do-wording', 'explain-error', 'page-types', 'form-purpose', 'replay-summary', 'ask-guide'));
