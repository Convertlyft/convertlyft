/**
 * FINISHED JOBS → BELL ITEMS (#7, app touch-ups 2026-10-11; migration 0272). Run by the 5-minute watch
 * sweep through notify-sweep.ts.
 *
 * READ OFF THE JOB ROWS, NEVER OFF MEMORY. A brief, a crawl, a rank check and the weekly insight run
 * each say on their own row whether they finished and who pressed for them (`notify_requested_by`,
 * written by apps/web/notify-requests.mjs at the press). An item is written `on conflict do nothing`
 * against (recipient, dedupe key) and only then is the job marked `notified_at`, so a sweep that dies
 * in between writes nothing twice. Briefs also take the error-notify.ts lease (`notify_claimed_at`),
 * so two overlapping sweeps never both work one.
 *
 * WHO HEARS:
 *   - a job a person pressed for: that person, always in the bell;
 *   - a job nobody pressed for (a schedule, the weekly insight run): the members who turned that
 *     event on for email or Telegram, ONE item per run — never a flood nobody asked for.
 *
 * THE WORDS. Every number is a count off the row it describes; a row that carries no count gets a
 * sentence with no number in it. A job that did not finish says "didn't finish" and why, and is
 * `failed` — the bell labels it in words and never paints it red, because the failure is ours.
 */
import {
  createNotification,
  eventFor,
  scheduledRecipients,
  type NotifyKind,
  type NotifyStore,
} from '../../../packages/db/src/notifications.ts';
import { TODO_GROUPS, WORK } from '../../../packages/db/src/owner-words.ts';
// CVL-461 S21: the change summary the SEO Overview card reads, so the bell says the same counts.
import { changePushOn, readRunChangeSummary, sinceLastScanLine, somethingChanged } from '../../web/seo-change-summary.mjs';

const LEASE = '15 minutes';
const BATCH = 200;
/** A job that finished longer ago than this is history, not news (and the first sweep after deploy
 *  must not announce last month's crawls). */
const NEWS_WINDOW = '1 day';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const epoch = (v: unknown) => (v == null ? 0 : new Date(v as string).getTime());

export function jobLink(kind: NotifyKind, ws: string, keyword?: string, market?: number | null): string {
  // A brief belongs to one market: without it, a second market's brief would open against the primary.
  if (kind === 'brief') return `#/seo?view=opportunities&brief=${encodeURIComponent(keyword ?? '')}${market ? `&market=${market}` : ''}&ws=${ws}`;
  if (kind === 'crawl') return `#/seo?view=audit&ws=${ws}`;
  if (kind === 'rank') return `#/seo?view=rank&ws=${ws}`;
  if (kind === 'backlinks') return `#/seo?view=backlinks&ws=${ws}`;
  // What to do (S9-3 folded the Tasks board into it).
  return `#/insights?ws=${ws}`;
}

interface Tally { created: number }

async function write(
  db: NotifyStore,
  tally: Tally,
  recipients: readonly string[],
  item: { workspaceId: string; kind: NotifyKind; title: string; detail: string | null; link: string; failed: boolean; dedupeKey: string },
): Promise<void> {
  for (const recipientId of recipients) {
    if (await createNotification(db, { ...item, recipientId })) tally.created += 1;
  }
}

/* ------------------------------------------------------------------------- *
 * briefs — claim → write → settle
 * ------------------------------------------------------------------------- */

interface BriefRow {
  id: string; workspace_id: string; location_code: number | null; keyword: string; status: string; reason: string | null;
  checklist: unknown; notify_requested_by: string[]; generated_at: unknown; updated_at: unknown;
}

export function briefWords(b: { keyword: string; status: string; reason: string | null; checklist: unknown }): { title: string; detail: string; failed: boolean } {
  if (b.status === 'failed') {
    return { title: `Content brief didn't finish: ${b.keyword}`, detail: b.reason ?? 'We could not finish this brief.', failed: true };
  }
  if (b.status === 'not-enough-evidence') {
    return { title: `Content brief ready: ${b.keyword}`, detail: b.reason ?? 'Not enough evidence to compare the top pages yet.', failed: false };
  }
  const gaps = Array.isArray(b.checklist) ? b.checklist.length : 0;
  return {
    title: `Content brief ready: ${b.keyword}`,
    detail: gaps > 0
      ? `${plural(gaps, 'thing', 'things')} most top pages have that yours does not.`
      : 'Your page already covers what most top pages agree on.',
    failed: false,
  };
}

async function collectBriefs(db: NotifyStore, tally: Tally): Promise<void> {
  const rows = await db.query<BriefRow>(
    `update seo_briefs b set notify_claimed_at = now()
      where b.id in (
        select id from seo_briefs
         where cardinality(notify_requested_by) > 0 and notified_at is null
           and status in ('ready', 'not-enough-evidence', 'failed')
           and (notify_claimed_at is null or notify_claimed_at < now() - interval '${LEASE}')
         order by updated_at
         limit ${BATCH}
         for update skip locked)
      returning b.id, b.workspace_id, b.location_code, b.keyword, b.status, b.reason, b.checklist, b.notify_requested_by, b.generated_at, b.updated_at`,
  );
  for (const b of rows) {
    try {
      const words = briefWords(b);
      // One episode per finish: a re-press that finishes again is a new item.
      const at = b.status === 'failed' ? epoch(b.updated_at) : epoch(b.generated_at ?? b.updated_at);
      // Everyone who pressed while it was being made (notify-requests.mjs appends).
      await write(db, tally, [...new Set(b.notify_requested_by)], {
        workspaceId: b.workspace_id, kind: 'brief', ...words, link: jobLink('brief', b.workspace_id, b.keyword, b.location_code),
        dedupeKey: `brief:${b.id}:${b.status}:${at}`,
      });
      await db.exec(`update seo_briefs set notified_at = now(), notify_claimed_at = null where id = $1`, [b.id]);
    } catch (error) {
      // Left claimed: the lease runs out and a later sweep takes it again.
      console.error(`notify: brief ${b.id} failed:`, (error as Error).message);
    }
  }
}

/* ------------------------------------------------------------------------- *
 * crawls
 * ------------------------------------------------------------------------- */

export function crawlWords(status: string, summary: unknown): { title: string; detail: string; failed: boolean } {
  if (status === 'failed') {
    return { title: "Crawl didn't finish", detail: "The crawler stopped before the end, so this crawl's results are incomplete.", failed: true };
  }
  // CVL-611 (owner 10-30): documents are the pages; the rest of rowsStored is robots.txt, sitemaps, llms.txt and the
  // like. Both are said, so the alert adds up to the plan meter (every stored row). Same split as audit-header.js counters().
  const s = summary as { documents?: unknown; rowsStored?: unknown; rows?: unknown } | null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const pages = num(s?.documents);
  if (pages === null) return { title: 'Crawl done', detail: 'The results are in Site audit.', failed: false };
  const stored = num(s?.rowsStored ?? s?.rows);
  const other = stored !== null && stored > pages ? stored - pages : 0;
  const files = other ? `, plus ${plural(other, 'other file', 'other files')} (robots.txt, sitemaps and the like)` : '';
  return { title: 'Crawl done', detail: `${plural(pages, 'page', 'pages')} read${files}.`, failed: false };
}

async function collectCrawls(db: NotifyStore, tally: Tally): Promise<void> {
  const rows = await db.query<{ id: string; workspace_id: string; status: string; summary: unknown; notify_requested_by: string | null }>(
    `select id, workspace_id, status, summary, notify_requested_by from seo_audit_runs
      where notified_at is null and status in ('done', 'failed') and finished_at > now() - interval '${NEWS_WINDOW}'
        and coalesce(source, 'app') <> 'free-scan'
      order by finished_at
      limit ${BATCH}`,
  );
  for (const r of rows) {
    try {
      const words = crawlWords(r.status, r.summary);
      const recipients = r.notify_requested_by
        ? [r.notify_requested_by]
        : await scheduledRecipients(db, r.workspace_id, eventFor('crawl', words.failed));
      await write(db, tally, recipients, {
        workspaceId: r.workspace_id, kind: 'crawl', ...words, link: jobLink('crawl', r.workspace_id), dedupeKey: `crawl:${r.id}`,
      });
      await db.exec(`update seo_audit_runs set notified_at = now() where id = $1`, [r.id]);
    } catch (error) {
      console.error(`notify: crawl ${r.id} failed:`, (error as Error).message);
    }
  }
}

/* ------------------------------------------------------------------------- *
 * what changed (CVL-461 S21, seo_change_push) — one item per compared crawl, only when something changed (D13):
 * the bell for every member; email and Telegram for those who turned "Crawl done" on (delivery's own rule).
 * ------------------------------------------------------------------------- */

export function changeWords(c: { fixed: { findings: number; pages: number }; new: { findings: number; pages: number } }): { title: string; detail: string; failed: boolean } {
  return { title: 'What changed since your last scan', detail: `${sinceLastScanLine(c)}.`, failed: false };
}

async function collectChanges(db: NotifyStore, tally: Tally): Promise<void> {
  if (!(await changePushOn(db))) return;
  // Compared by the alerts cron (every 15 min) after the crawl ends, perhaps long after: news by WHEN IT WAS COMPARED
  // (changes.evaluatedAt), so a late compare is still said and turning the flag on announces one day, not a backlog.
  const runs = await db.query<{ id: string; workspace_id: string }>(
    `select id, workspace_id from seo_audit_runs
      where status = 'done' and coalesce(source, 'app') not in ('list', 'free-scan') and changes ->> 'state' = 'compared'
        and changes ->> 'notifiedAt' is null and (changes ->> 'evaluatedAt')::timestamptz > now() - interval '${NEWS_WINDOW}'
      order by finished_at limit ${BATCH}`,
  );
  for (const r of runs) {
    try {
      const c = await readRunChangeSummary(db, r.workspace_id, r.id);
      // Said once per crawl, by the crawl's own mark (in its changes answer): a deleted item does not come back.
      const settle = () => db.exec(`update seo_audit_runs set changes = jsonb_set(changes, '{notifiedAt}', to_jsonb(now())) where id = $1`, [r.id]);
      if (!c || !somethingChanged(c)) { await settle(); continue; }
      const members = await db.query<{ user_id: string }>(
        'select user_id from workspace_members where workspace_id = $1 and removed_at is null order by user_id', [r.workspace_id]);
      // Written once per member: the dedupe key holds a second sweep to nothing (createNotification: on conflict do nothing).
      await write(db, tally, members.map((m) => m.user_id), {
        workspaceId: r.workspace_id, kind: 'crawl', ...changeWords(c), link: `#/seo?view=audit&tab=history&ws=${r.workspace_id}`, dedupeKey: `changes:${r.id}`,
      });
      await settle();
    } catch (error) {
      console.error(`notify: changes of ${r.id} failed:`, (error as Error).message);
    }
  }
}

/* ------------------------------------------------------------------------- *
 * rank checks — one item per run (site, day, who pressed), once every search in it is read
 * ------------------------------------------------------------------------- */

export function rankWords(c: { n: number; found: number; notSeen: number; missing: number }): { title: string; detail: string; failed: boolean } {
  if (c.missing === c.n) {
    return {
      title: "Rank check didn't finish",
      detail: c.n === 1 ? 'We could not measure the search we sent.' : `We could not measure any of the ${c.n} searches we sent.`,
      failed: true,
    };
  }
  const parts = [`${c.found} found in the results we read`];
  if (c.notSeen > 0) parts.push(`${c.notSeen} not found`);
  if (c.missing > 0) parts.push(`${c.missing} could not be measured`);
  return { title: 'Rank check done', detail: `${plural(c.n, 'search', 'searches')} checked: ${parts.join(', ')}.`, failed: false };
}

async function collectRanks(db: NotifyStore, tally: Tally): Promise<void> {
  const groups = await db.query<{
    workspace_id: string; run_date: string; who: string | null; n: number; found: number; not_seen: number; missing: number; last: unknown;
  }>(
    `select workspace_id, run_date::text as run_date, notify_requested_by as who, count(*)::int as n,
            count(*) filter (where status = 'ranked')::int as found,
            count(*) filter (where status = 'not_seen')::int as not_seen,
            count(*) filter (where status = 'missing')::int as missing,
            max(created_at) as last
       from seo_rank_intents
      where notified_at is null and run_date >= current_date - 1
      group by workspace_id, run_date, notify_requested_by
     having not bool_or(status in ('pending', 'posted'))
      limit ${BATCH}`,
  );
  for (const g of groups) {
    try {
      const words = rankWords({ n: g.n, found: g.found, notSeen: g.not_seen, missing: g.missing });
      const recipients = g.who ? [g.who] : await scheduledRecipients(db, g.workspace_id, eventFor('rank', words.failed));
      await write(db, tally, recipients, {
        workspaceId: g.workspace_id, kind: 'rank', ...words, link: jobLink('rank', g.workspace_id),
        dedupeKey: `rank:${g.workspace_id}:${g.run_date}:${epoch(g.last)}`,
      });
      await db.exec(
        `update seo_rank_intents set notified_at = now()
          where workspace_id = $1 and run_date = $2::date and notify_requested_by is not distinct from $3::uuid and notified_at is null
            and status not in ('pending', 'posted')`,
        [g.workspace_id, g.run_date, g.who],
      );
    } catch (error) {
      console.error(`notify: rank ${g.workspace_id} ${g.run_date} failed:`, (error as Error).message);
    }
  }
}

/* ------------------------------------------------------------------------- *
 * new broken findings — the weekly insight run's own, one item per run
 * ------------------------------------------------------------------------- */

const SHOWN_TITLES = 3;
/** The weekly crawl rules (packages/db/src/insight/rules-seo-crawl.ts). */
const CRAWL_RULES = ['seo.crawl-problem', 'seo.crawl-more', 'seo.crawl-stale'];

// CVL-530: weekly runs only, the run and the one before it. A crawl-day run (run_kind 'after_crawl') sends nothing,
// and what it found is new on Monday's run, counted from the Monday before.
async function collectBroken(db: NotifyStore, tally: Tally): Promise<void> {
  const runs = await db.query<{ id: string; workspace_id: string; prev_at: unknown; prev_tiers: string | null }>(
    `select r.id, r.workspace_id,
            (select max(p.computed_at) from insight_runs p where p.workspace_id = r.workspace_id and p.run_kind = 'weekly' and p.computed_at < r.computed_at) as prev_at,
            (select p.tiers_mode from insight_runs p where p.workspace_id = r.workspace_id and p.run_kind = 'weekly' and p.computed_at < r.computed_at
              order by p.computed_at desc limit 1) as prev_tiers
       from (select distinct on (workspace_id) id, workspace_id, computed_at from insight_runs
              where run_kind = 'weekly' and computed_at > now() - interval '2 days' order by workspace_id, computed_at desc) r`,
  );
  for (const run of runs) {
    try {
      const recipients = await scheduledRecipients(db, run.workspace_id, 'broken_findings');
      if (recipients.length === 0) continue;
      // "New" is first seen since the run before, broken by the insight's own severity, and never an
      // early signal (#4 Q7: emails and alerts carry likely findings only).
      // #3: crawl findings are a BASELINE the first time they are raised — on the first run after the
      // deploy (the run before carries no tiers mode, 0271) and on a workspace's first crawl ever — so
      // a widened feed never mails an owner thirty "new" problems that were there all along.
      const found = await db.query<{ title: string }>(
        `select title from insights i
          where i.workspace_id = $1 and i.run_id = $2 and i.severity = 'broken' and i.status in ('open', 'regressed')
            and i.first_seen_at > coalesce($3::timestamptz, '-infinity'::timestamptz)
            and i.strength is distinct from 'early'
            and (i.rule_id <> all($4::text[])
                 or ($5::text is not null and exists (
                       select 1 from insights b where b.workspace_id = $1 and b.rule_id = any($4::text[])
                          and b.first_seen_at <= $3::timestamptz)))
          order by i.rank nulls last, i.score desc, i.title`,
        [run.workspace_id, run.id, run.prev_at ?? null, CRAWL_RULES, run.prev_tiers ?? null],
      );
      if (found.length === 0) continue;
      const shown = found.slice(0, SHOWN_TITLES).map((f) => f.title).join('; ');
      const rest = found.length - SHOWN_TITLES;
      await write(db, tally, recipients, {
        workspaceId: run.workspace_id, kind: 'broken_findings', failed: false,
        title: `${plural(found.length, `new ${WORK.item.replace(/^an? /, '')} in ${TODO_GROUPS.broken}`, `new ${WORK.items} in ${TODO_GROUPS.broken}`)}`,
        detail: rest > 0 ? `${shown}; and ${rest} more.` : shown,
        link: jobLink('broken_findings', run.workspace_id), dedupeKey: `broken:${run.id}`,
      });
    } catch (error) {
      console.error(`notify: insight run ${run.id} failed:`, (error as Error).message);
    }
  }
}

/** Every finished job across every site, into the bell. Each kind in its own try: one failing never costs another. */
export async function collectFinishedJobs(db: NotifyStore): Promise<Tally> {
  const tally: Tally = { created: 0 };
  for (const [name, step] of [['briefs', collectBriefs], ['crawls', collectCrawls], ['changes', collectChanges], ['ranks', collectRanks], ['broken', collectBroken]] as const) {
    try {
      await step(db, tally);
    } catch (error) {
      console.error(`notify: ${name} failed:`, (error as Error).message);
    }
  }
  return tally;
}
