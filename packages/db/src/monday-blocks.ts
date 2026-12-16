import type { EmailBlock } from './email-blocks';
import type { PgDriver } from './driver';
import { RESULTS, REVIEWS, ROOMS, TODO_WORDS, type ResultWords } from './owner-words';
import { reviewEmailOn } from './review-emails';
import { listTodos } from './todos-read';
import { rateText } from './rate-text';
import { RATE_FLOOR } from '../../../apps/web/count-compare.mjs';

/**
 * CVL-388 S22: what the Monday report says above the week's findings. Each block reads the same
 * source as its room, so the email and the room cannot disagree; an empty block is left out.
 */

export const MONDAY_TOP = 3;

const app = (origin: string, page: string, ws: string, params: Record<string, string> = {}) =>
  `${origin.replace(/\/$/, '')}/app#/${page}?${new URLSearchParams({ ws, ...params }).toString()}`;

/** What to do first: the room's To do tab, in its own order, each item opening that to-do. */
export async function todoBlock(db: Parameters<typeof listTodos>[0], ws: string, origin: string): Promise<EmailBlock | null> {
  const list = await listTodos(db, ws, { tab: 'to_do' });
  if (list.todos.length === 0) return null;
  const total = list.counts.to_do;
  return {
    heading: 'What to do first',
    items: list.todos.slice(0, MONDAY_TOP).map((t) => ({
      text: t.title ?? t.finding?.title ?? t.problem_key,
      note: t.status === 'came_back' ? TODO_WORDS.cameBack : null,
      link: { label: 'Open it', href: app(origin, 'insights', ws, { focus: t.id }) },
    })),
    more: total > MONDAY_TOP ? { label: `See all ${total} in ${ROOMS.insights.menu}`, href: app(origin, 'insights', ws) } : null,
  };
}

/** Home's visit (apps/web/summary-sql.mjs VISIT); monday-blocks.test.ts holds the two equal. */
export const HOME_VISIT = 'is_visit and not likely_bot';

/** A rate is printed, and compared, only from this many visits: the one floor Home reads (apps/web/count-compare.mjs). */
export const COMPARE_FLOOR = RATE_FLOOR;

const pct = (n: number, d: number): string => rateText(n / d);
const n = (v: number): string => v.toLocaleString('en-US');
const visits = (v: number): string => `${n(v)} ${v === 1 ? 'visit' : 'visits'}`;

/**
 * Owner 2026-10-20: the week's numbers against the week before, as ONE line — what a quiet week with
 * data gets instead of "nothing worth naming". Home's own counts: visits as Home counts them, results
 * = visits that converted, both on the site's clock, Monday to `sunday`. Null when the week had no visit.
 */
export async function numbersBlock(db: PgDriver, ws: string, sunday: string, origin: string): Promise<EmailBlock | null> {
  const [r] = await db.query<{ v: number; c: number; pv: number; pc: number; type: string | null; wired: boolean }>(
    `with b as (select (($2::date - 6)::timestamp at time zone w.report_timezone) f,
                       (($2::date - 13)::timestamp at time zone w.report_timezone) p,
                       (($2::date + 1)::timestamp at time zone w.report_timezone) t
                  from workspaces w where w.id = $1)
     select count(*) filter (where s.started_at >= b.f)::int v,
            count(*) filter (where s.started_at >= b.f and s.converted)::int c,
            count(*) filter (where s.started_at < b.f)::int pv,
            count(*) filter (where s.started_at < b.f and s.converted)::int pc,
            (select type from site_types where workspace_id = $1) type,
            -- A result is set up once one has ever been counted. The purchase stage and its default
            -- 'purchase' mapping come with every new site, so neither proves the site sends it.
            -- ponytail: an exists over the site's sessions, once a week per site; a flag on the workspace if it gets slow.
            exists (select 1 from sessions x where x.workspace_id = $1 and x.converted) wired
       from b join sessions s on s.workspace_id = $1 and not s.is_internal and ${HOME_VISIT}
        and s.started_at >= b.p and s.started_at < b.t
      group by b.f`,
    [ws, sunday],
  );
  if (!r || r.v === 0) return null;
  const words = (RESULTS as Record<string, ResultWords>)[r.type ?? ''] ?? RESULTS.unknown;
  const home = { label: `Open ${ROOMS.home.menu}`, href: app(origin, '', ws) };
  const visitsBefore = r.pv === 0 ? 'No visits the week before.' : `The week before: ${visits(r.pv)}.`;
  // Owner 2026-10-20: a result that is not set up is never "0 sales"; it is a Set-up line.
  if (!r.wired) {
    return {
      heading: 'Your week in numbers',
      items: [
        { text: `${visits(r.v)}, Monday to Sunday. ${visitsBefore}`, link: home },
        { text: `${words.headline} are not set up yet, so we cannot count them. Tell us which of your events counts as a ${words.one}.`,
          link: { label: `Set it up in ${ROOMS.analytics.menu}`, href: app(origin, 'analytics', ws) } },
      ],
    };
  }
  // Set up and none recorded: Home's own sentence (homeMetrics.js noSalesNote).
  if (r.c === 0 && r.pc === 0) {
    return {
      heading: 'Your week in numbers',
      items: [{ text: `${words.one[0]!.toUpperCase()}${words.one.slice(1)} tracking is on. No ${words.many} were recorded Monday to Sunday, out of ${visits(r.v)}. ${visitsBefore}`, link: home }],
    };
  }
  const before = r.pv === 0 ? visitsBefore
    : r.v >= COMPARE_FLOOR && r.pv >= COMPARE_FLOOR ? `The week before: ${n(r.pv)} visits, ${pct(r.pc, r.pv)}.`
      : `The week before: ${n(r.pv)} visits, too few to compare.`;
  return {
    heading: 'Your week in numbers',
    items: [{
      // CVL-921 S6: under the floor the two counts say it; 3 visits and 1 sale is not "33%".
      text: `${n(r.v)} visits and ${n(r.c)} ${r.c === 1 ? words.one : words.many}, Monday to Sunday${r.v >= COMPARE_FLOOR ? ` (${pct(r.c, r.v)})` : ''}. ${before}`,
      link: home,
    }],
  };
}

/**
 * CVL-519 G9 / G18: last week's site review, at the top of the Monday report (its only email). The week is the Monday
 * to Sunday (UTC) that ends on the report's Sunday. Ready: one line and its link to the Site reviews page (never the
 * file). Still waiting or being made: the report says it will be on the page. None, or the switch off: no block.
 */
export async function reviewBlock(db: PgDriver, ws: string, sunday: string, origin: string): Promise<EmailBlock | null> {
  if (!(await reviewEmailOn(db, ws))) return null;
  const [r] = await db.query<{ status: string; from: string; to: string }>(
    `select status, period_from::text as "from", period_to::text as "to" from site_reviews
      where workspace_id = $1 and kind = 'weekly' and period_to = $2::date and status <> 'failed' limit 1`, [ws, sunday]);
  if (!r) return null;
  const W = REVIEWS.email;
  if (r.status !== 'ready') return { heading: W.weeklyHeading, items: [{ text: W.weeklyLate }] };
  return {
    heading: W.weeklyHeading,
    items: [{ text: W.weeklyReady.replace('{from}', r.from).replace('{to}', r.to), link: { label: W.weeklyOpen, href: app(origin, 'reviews', ws) } }],
  };
}

/** G9: a report waits, until 09:30 on the site's clock, for last week's review while it is still being made. */
export async function waitsForReview(db: PgDriver, ws: string, sunday: string, siteHhmm: string): Promise<boolean> {
  if (siteHhmm >= '09:30' || !(await reviewEmailOn(db, ws))) return false;
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int as n from site_reviews where workspace_id = $1 and kind = 'weekly' and period_to = $2::date
        and status in ('queued', 'making')`, [ws, sunday]);
  return (r?.n ?? 0) > 0;
}
