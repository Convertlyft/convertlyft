import type { PgDriver } from './driver';
import type { EmailCategory } from './email-prefs';
import { HOME_VISIT } from './monday-blocks';
import { PRICING } from './owner-words';
import { FREE_STEP, proStep, type V2Step } from './pricing-v2';
import { reofferOpen } from './plan-overrides';
import { REOFFER_REASON, reofferSentence } from '../../../apps/web/reoffer-sql.mjs';
import { W7_LIGHT, renderW7Email, type RenderedEmail, type W7Block } from './w7-email';

/**
 * CVL-388 S37 — THE PRO TRIAL'S EMAILS (owner decisions 2026-10-20; study: s37-pageflows-trial-emails.md).
 * Sent by the lifecycle sweep while CVL_TRIAL_EMAILS=1 (ships dark, like every new mail). One job and one
 * button each, keyed by the trial's override row so each goes once (lifecycle_email_log, 0417):
 *
 *   trial_midway  day 7: the site's own first week, visits counted since the trial began and the first
 *                 to-do. Not sent without a visit (nothing_arrived already asked them to install).
 *   trial_ending  2 days before the end: the date, and what really changes on Free in the account's own
 *                 numbers (visits a month, keywords and how often they are checked, content briefs a month),
 *                 from pricing-v2.ts. Never recordings: every visit is still recorded on Free.
 *   trial_ended   the trial is over and the account did not choose Pro: what is true now.
 *
 *   trial_reoffer  (0427) a Free account that hit a limit this month (its meter_over email went) and may take 14 more
 *                  days of Pro now (reofferOpen: reoffer-sql.mjs, behind CVL_REVERSE_TRIAL): the limit fact first, then
 *                  the offer, and one button to Billing's offer card. Once per re-offer chance.
 *
 * Day 1 is the existing pair: tag_sending (the first data is in) or nothing_arrived (install help).
 * Trials are S36a's reverse trial and S36b's re-offer; an account that is paying hears none of the last two.
 */
export type TrialKind = 'trial_midway' | 'trial_ending' | 'trial_ended' | 'trial_reoffer';

export const trialEmailsOn = (env: Record<string, string | undefined> = process.env): boolean => env.CVL_TRIAL_EMAILS === '1';

const TRIAL_REASONS = ['reverse trial (S36a)', 're-offer (S36b)'];
const DAY = 86_400_000;

export interface Recipient { user_id: string; email: string }
export interface Site { id: string; name: string; site_url: string | null; created_at: string }
export interface TrialCtx {
  db: PgDriver;
  now: Date;
  base: string;
  /** The members with the getting-started emails on (day 7). */
  gettingStarted: (ws: string) => Promise<Recipient[]>;
  /** The account's owners (the ending and ended notices are about the account, like billing's). */
  owners: (ws: string) => Promise<Recipient[]>;
  notice: (ws: Site, to: Recipient, kind: TrialKind, key: string, render: (unsub: string) => RenderedEmail, category?: EmailCategory) => Promise<void>;
  account: (ws: Site, to: Recipient, kind: TrialKind, key: string, mail: RenderedEmail) => Promise<void>;
  siteLabel: (ws: { name: string; site_url: string | null }) => string;
}

interface Trial extends Site {
  override_id: string;
  account_id: string;
  plan_visits: number | null;
  starts_at: string;
  ends_at: string;
  paying: boolean;
}

const n = (v: number) => v.toLocaleString('en-US');
/** "Thursday 23 October" in UTC (the API/MCP and these emails name UTC days). */
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const keywords = (s: V2Step) => `${n(s.keywordsTracked)}, checked ${s.keywordsCadence}`;

/** CVL-640: why each email came, true when it is sent (an ended trial's account is on Free, and so is a re-offer's). */
const FOOTER: Record<TrialKind, (site: string) => string> = {
  trial_midway: (site) => `You get this because your Convertlyft account for ${site} is on a Pro trial.`,
  trial_ending: (site) => `You get this because your Convertlyft account for ${site} is on a Pro trial.`,
  trial_ended: (site) => `You get this because the Pro trial of your Convertlyft account for ${site} has ended.`,
  trial_reoffer: (site) => `You get this because your Convertlyft account for ${site} is on Free and reached one of its limits this month.`,
};

function email(kind: TrialKind, subject: string, site: string, preheader: string, blocks: W7Block[], unsub?: string): RenderedEmail {
  return renderW7Email({ subject, site, palette: W7_LIGHT, preheader, blocks, footerNote: FOOTER[kind](site), unsubscribeUrl: unsub ?? null });
}

/** What changes on Free, step by step, in the plan's own numbers. */
const changes = (pro: V2Step): W7Block[] => [
  { kind: 'fact', label: 'Visits a month', value: `${n(pro.visits)} → ${n(FREE_STEP.visits)}` },
  { kind: 'fact', label: 'Keywords', value: `${keywords(pro)} → ${keywords(FREE_STEP)}` },
  { kind: 'fact', label: `${PRICING.pagePlans} a month`, value: `${n(pro.pagePlans)} → ${n(FREE_STEP.pagePlans)}` },
];

export function renderTrialMidway(i: { site: string; visits: number; since: string; todo: string | null; href: string }, unsub: string): RenderedEmail {
  const subject = `Your first week: ${n(i.visits)} ${i.visits === 1 ? 'visit' : 'visits'}`;
  return email('trial_midway', subject, i.site, `Since ${day(i.since)}, on your Pro trial.`, [
    { kind: 'note', text: 'Your Pro trial' },
    { kind: 'heading', text: subject },
    { kind: 'lead', text: `${i.site} has had ${n(i.visits)} ${i.visits === 1 ? 'visit' : 'visits'} since your trial began on ${day(i.since)}.` },
    ...(i.todo ? [{ kind: 'finding' as const, tone: 'leak' as const, headline: 'What to do first', detail: [i.todo] }] : []),
    { kind: 'button', label: i.todo ? 'See it in What to do' : 'Open Convertlyft', href: i.href },
  ], unsub);
}

export function renderTrialEnding(i: { site: string; endsAt: string; pro: V2Step; billingUrl: string; pricingUrl: string }): RenderedEmail {
  const subject = `Your Pro trial ends on ${day(i.endsAt)}`;
  return email('trial_ending', subject, i.site, 'Then your account moves to Free. Nothing is deleted.', [
    { kind: 'note', text: 'Your Pro trial' },
    { kind: 'heading', text: subject },
    { kind: 'lead', text: `On ${day(i.endsAt)} (UTC), ${i.site} moves to Free. Nothing is deleted and nothing is charged. What changes:` },
    ...changes(i.pro),
    { kind: 'button', label: 'Keep Pro', href: i.billingUrl },
    { kind: 'link', label: 'Compare plans', href: i.pricingUrl },
  ]);
}

export function renderTrialEnded(i: { site: string; pro: V2Step; billingUrl: string; pricingUrl: string }): RenderedEmail {
  const subject = 'Your Pro trial has ended';
  return email('trial_ended', subject, i.site, `${i.site} is on Free now. Nothing was deleted.`, [
    { kind: 'note', text: 'Your Pro trial' },
    { kind: 'heading', text: subject },
    { kind: 'lead', text: `${i.site} is on Free now. Nothing was deleted, and ${PRICING.neverStops.toLowerCase()}. What changed:` },
    ...changes(i.pro),
    { kind: 'button', label: 'Choose Pro', href: i.billingUrl },
    { kind: 'link', label: 'Compare plans', href: i.pricingUrl },
  ]);
}

/**
 * Trials that began up to 16 days ago, with the account's oldest site and whether it pays now. A trial closed before
 * its end (CVL-489: an admin comp replaced it) mails nothing; one the 00:20 refill closed at its end still says it
 * ended. An open admin comp is paying, like a paid plan.
 */
const trialsSql = `
  select o.id::text override_id, a.id::text account_id, o.plan_visits, o.starts_at::text, o.ends_at::text,
         coalesce(a.plan, 'free') <> 'free' or exists (select 1 from plan_overrides c
           where c.billing_account_id = a.id and c.source = 'admin' and c.closed_at is null
             and c.starts_at <= $2::timestamptz and (c.ends_at is null or c.ends_at > $2::timestamptz)) paying,
         w.id::text id, w.name, w.site_url, w.created_at::text
    from plan_overrides o
    join billing_accounts a on a.id = o.billing_account_id
    join lateral (select * from workspaces w where w.billing_account_id = a.id order by w.created_at, w.id limit 1) w on true
   where o.source = 'promo' and o.reason = any($1::text[]) and (o.closed_at is null or o.closed_at >= o.ends_at)
     and o.starts_at > $2::timestamptz - interval '16 days' and o.starts_at <= $2::timestamptz
   order by o.starts_at`;

export async function sendTrialEmails(ctx: TrialCtx): Promise<void> {
  const { db, now, base } = ctx;
  const at = now.getTime();
  const room = (route: string, ws: string) => `${base}/app/#/${route}?ws=${encodeURIComponent(ws)}`;
  for (const t of await db.query<Trial>(trialsSql, [TRIAL_REASONS, now.toISOString()])) {
    const site = ctx.siteLabel(t);
    const start = Date.parse(t.starts_at);
    const end = Date.parse(t.ends_at);
    const pro = proStep(t.plan_visits);
    const plans = { billingUrl: room('billing', t.id), pricingUrl: `${base}/pricing` };

    if (at >= start + 7 * DAY && at < end - 2 * DAY) {
      const [v] = await db.query<{ n: number }>(
        // The site the email names, counted as Home counts a visit (Pane 5 PRE-PASS).
        `select count(*)::int n from sessions s
          where s.workspace_id = $1::uuid and s.started_at >= $2::timestamptz and not s.is_internal and ${HOME_VISIT}`, [t.id, t.starts_at]);
      if ((v?.n ?? 0) === 0) continue;
      const [todo] = await db.query<{ id: string; title: string }>(
        // What to do's first item, as the room orders it (todos-read.ts to_do tab): open, not good news.
        `select id::text, title from todos where workspace_id = $1::uuid and status in ('to_do', 'came_back') and tag <> 'good'
          order by place, rank desc, first_seen_at limit 1`, [t.id]);
      const href = todo ? `${base}/app/#/insights?ws=${encodeURIComponent(t.id)}&focus=${todo.id}` : `${base}/app/#/?ws=${encodeURIComponent(t.id)}`;
      const ownerIds = new Set((await ctx.owners(t.id)).map((o) => o.user_id));
      for (const to of (await ctx.gettingStarted(t.id)).filter((r) => ownerIds.has(r.user_id))) {
        await ctx.notice(t, to, 'trial_midway', t.override_id, (unsub) =>
          renderTrialMidway({ site, visits: v!.n, since: t.starts_at, todo: todo?.title ?? null, href }, unsub), 'getting_started');
      }
      continue;
    }
    if (t.paying) continue;
    if (at >= end - 2 * DAY && at < end) {
      const mail = renderTrialEnding({ site, endsAt: t.ends_at, pro, ...plans });
      for (const to of await ctx.owners(t.id)) await ctx.account(t, to, 'trial_ending', t.override_id, mail);
    } else if (at >= end && at < end + 2 * DAY) {
      const mail = renderTrialEnded({ site, pro, ...plans });
      for (const to of await ctx.owners(t.id)) await ctx.account(t, to, 'trial_ended', t.override_id, mail);
    }
  }
}

/** The limit a meter_over email named (its key is `<what>:<month>`), as the fact the offer leads with. */
export function limitFact(key: string): string | null {
  const what = key.split(':')[0];
  if (what === 'visits') return `You've reached Free's ${n(FREE_STEP.visits)} visits this month`;
  if (what === 'pages') return `You've reached Free's ${n(FREE_STEP.pagesPerMonth)} ${PRICING.pagesScanned.toLowerCase()} this month`;
  if (what === 'page_plans') return `You've used Free's ${n(FREE_STEP.pagePlans)} ${PRICING.pagePlans} this month`;
  if (what === 'keywords') return `You've used your ${n(FREE_STEP.keywordsTracked)} Free keywords`;
  if (what === 'competitors') return `You're watching Free's ${n(FREE_STEP.competitorsWatched)} competitors`;
  return null;
}

export function renderTrialReoffer(i: { site: string; fact: string; billingUrl: string }): RenderedEmail {
  const subject = 'Try Pro free for 14 more days';
  return email('trial_reoffer', subject, i.site, `${i.fact}.`, [
    { kind: 'heading', text: subject },
    { kind: 'lead', text: `${reofferSentence(i.fact)}: Pro at 10,000 visits a month, no card and nothing charged. Your account goes back to Free on its own.` },
    { kind: 'button', label: 'Start the free trial', href: i.billingUrl },
  ]);
}

/** Free accounts whose limit email went this month, with the newest such key and how many re-offers they have had. */
const reofferSql = `
  select distinct on (a.id) a.id::text account_id, l.key, w0.id::text id, w0.name, w0.site_url, w0.created_at::text,
         (select count(*)::int from plan_overrides p where p.billing_account_id = a.id and p.reason = $2) reoffers
    from lifecycle_email_log l
    join workspaces w on w.id = l.workspace_id
    join billing_accounts a on a.id = w.billing_account_id
    join lateral (select * from workspaces x where x.billing_account_id = a.id order by x.created_at, x.id limit 1) w0 on true
   where l.kind = 'meter_over' and l.outcome = 'sent' and coalesce(a.plan, 'free') = 'free'
     and l.claimed_at >= date_trunc('month', $1::timestamptz at time zone 'UTC') at time zone 'UTC'
   order by a.id, l.claimed_at desc`;

export async function sendReoffers(ctx: TrialCtx): Promise<void> {
  const { db, now, base } = ctx;
  for (const r of await db.query<Site & { account_id: string; key: string; reoffers: number }>(reofferSql, [now.toISOString(), REOFFER_REASON])) {
    const fact = limitFact(r.key);
    if (fact === null || !(await reofferOpen(db, r.account_id, now))) continue;
    const mail = renderTrialReoffer({ site: ctx.siteLabel(r), fact, billingUrl: `${base}/app/#/billing?ws=${encodeURIComponent(r.id)}` });
    for (const to of await ctx.owners(r.id)) await ctx.account(r, to, 'trial_reoffer', `${r.account_id}:${r.reoffers}`, mail);
  }
}

