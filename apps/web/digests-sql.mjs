// GET /digests — the Digests page's one read (redesign, app audit 2026-09-30, 06-follow-up/digests).
//
// OFF THE GLOBAL DATE RANGE. A digest is written the morning after its day, so "Today" could never
// hold one, and "Last 60 days" used to show only 30 in silence (the old LIMIT 30). The page now
// shows the newest DIGESTS_PAGE stored days, and "Show older days" asks for the next ones with
// ?before=<oldest date shown>. One row more than a page is read, so `more` is measured, not guessed.
// Same index as before: digests (workspace_id, digest_date) (idx_digests_ws_date).
//
// WHAT HAPPENED TO EACH DAY'S EMAIL rides on the day: digest_email_log grouped by (period_end,
// edition). COUNTS ONLY — never an address. A skip row carries recipient '' (0081's sentinel), so
// recipients are counted where the recipient is not ''. `optedOut` is only ever true when every seat
// that existed at the attempt had turned the email off before it (digest_email_prefs); a skip that
// happened for another reason (a seat with no address, a removed seat) must not be blamed on the team.
//
// EACH ERROR FINDING SAYS WHETHER ITS GROUP STILL EXISTS, at read time, so rows stored weeks ago are
// right too: `kind` from issue_groups, and `listed` when the group exists and is not merged. A
// regrouped error has no page of its own any more, and the Digests page must not deep-link into one.
//
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
//
// This file is vendored into the staging bundle with server.mjs, so it imports nothing.

export const DIGESTS_PAGE = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** ?before=<YYYY-MM-DD>, or nothing for the newest page. Anything else is a 400. */
export function digestsParams(url) {
  const before = url.searchParams.get('before');
  if (before == null) return [null];
  if (!DATE_RE.test(before)) throw new Error('bad before');
  return [before];
}

const UTC = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const DELIVERY = (edition) => `(select json_build_object('sent', x.sent, 'failed', x.failed, 'skipped', x.skipped,
      'optedOut', x.opted_out, 'at', ${UTC('x.at')})
    from dl x where x.period_end = p.digest_date and x.edition = '${edition}')`;

const LAST_SENT = (edition) => `(select json_build_object('periodEnd', to_char(l.period_end, 'YYYY-MM-DD'),
      'sent', count(distinct l.recipient)::int, 'at', ${UTC('max(l.attempted_at)')})
    from digest_email_log l
   where l.workspace_id = $1 and l.edition = '${edition}' and l.status = 'sent' and l.recipient <> ''
     and l.period_end = (select max(y.period_end) from digest_email_log y
       where y.workspace_id = $1 and y.edition = '${edition}' and y.status = 'sent' and y.recipient <> '')
   group by l.period_end)`;

export const DIGESTS_SQL = `
with d as (
  select digest_date, computed_at, findings, watched
    from digests
   where workspace_id = $1 and ($2::date is null or digest_date < $2::date)
   order by digest_date desc
   limit ${DIGESTS_PAGE + 1}
),
p as (select * from d order by digest_date desc limit ${DIGESTS_PAGE}),
lg as (
  select l.period_end, l.edition,
    count(distinct l.recipient) filter (where l.status = 'sent' and l.recipient <> '')::int as sent,
    count(distinct l.recipient) filter (where l.status = 'failed' and l.recipient <> '')::int as failed,
    min(l.status) filter (where l.status like 'skipped%') as skipped,
    coalesce(max(l.attempted_at) filter (where l.status = 'sent'), max(l.attempted_at)) as at
  from digest_email_log l
  where l.workspace_id = $1 and l.period_end in (select digest_date from p)
  group by l.period_end, l.edition
),
dl as (
  select lg.*,
    case when lg.skipped = 'skipped_no_recipients' then (
      select count(*) > 0 and bool_and(pr.unsubscribed_at is not null and pr.unsubscribed_at <= lg.at)
        from workspace_members m
        left join digest_email_prefs pr on pr.workspace_id = m.workspace_id and pr.user_id = m.user_id
       where m.workspace_id = $1 and m.user_id is not null and m.created_at <= lg.at
         and (m.removed_at is null or m.removed_at > lg.at)) end as opted_out
  from lg
)
select json_build_object(
  'digests', coalesce((select json_agg(json_build_object(
      'date', to_char(p.digest_date, 'YYYY-MM-DD'),
      'computedAt', ${UTC('p.computed_at')},
      'findings', (select coalesce(jsonb_agg(case
            when jsonb_typeof(e.f) = 'object' and e.f ? 'fingerprint'
              then e.f || jsonb_build_object('kind', g.kind, 'listed', g.fingerprint is not null and g.merged_into is null)
            else e.f end order by e.ord), '[]'::jsonb)
          from jsonb_array_elements(case when jsonb_typeof(p.findings) = 'array' then p.findings else '[]'::jsonb end)
            with ordinality e(f, ord)
          left join issue_groups g on jsonb_typeof(e.f) = 'object'
            and g.workspace_id = $1 and g.fingerprint = e.f->>'fingerprint'),
      'watched', case when jsonb_typeof(p.watched) = 'object' then p.watched - 'top_pages' else p.watched end,
      'delivery', json_build_object('daily', ${DELIVERY('daily')}, 'weekly', ${DELIVERY('weekly')})
    ) order by p.digest_date desc) from p), '[]'::json),
  'more', (select count(*) > ${DIGESTS_PAGE} from d),
  'lastSent', json_build_object('daily', ${LAST_SENT('daily')}, 'weekly', ${LAST_SENT('weekly')})
) blob`;
