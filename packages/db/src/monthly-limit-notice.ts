import type { PgDriver } from './driver';
import { EXTRA_VISITS, upgradeWords } from './owner-words';
import { LIMIT_REQUIRED_WHERE } from './auto-scale';
import { EXTRA_VISITS_FLAG, EXTRA_VISITS_USD_PER_1000, PRO_STEPS, topStepBillUsd } from './pricing-v2';
import { isFlagOn } from './runtime-flags';
import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

/**
 * CVL-588 S7 (owner grill Q18, 2026-10-29; GLOSSARY D34): the top step on monthly billing needs a monthly limit. An
 * account already there with none is asked ONCE (key: the account) to set one; until it does, nothing extra is
 * charged. Sent by the lifecycle sweep through its notice sender (claim, then send), to the owners who take mail,
 * only while the runtime flag extra_visits is on. Only a paid Stripe subscription on the top step, monthly: never a
 * comp (stored 'free', or an admin override in force), a yearly plan or a Shopify-billed account.
 */
export type MonthlyLimitKind = 'monthly_limit_needed' | 'limit_80';

export interface Recipient { user_id: string; email: string }
export interface MonthlyLimitCtx {
  db: PgDriver;
  owners: (ws: string) => Promise<Recipient[]>;
  subscribed: (ws: string) => Promise<Recipient[]>;
  billingUrl: (ws: string) => string;
  notice: (ws: { id: string; name: string; site_url: null; created_at: string }, to: Recipient, kind: MonthlyLimitKind, key: string, render: (unsub: string) => RenderedEmail) => Promise<void>;
  /** Whether the site's account is being deleted (the sweep's deletingAccount): it is sent no billing mail. */
  deleting: (ws: string) => Promise<boolean>;
}

const TOP = PRO_STEPS.at(-1)!.visits;

export function renderMonthlyLimitNeeded(i: { ws: string; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = EXTRA_VISITS.limitEmailSubject;
  return renderW7Email({
    subject, site: i.ws, palette: W7_LIGHT, preheader: EXTRA_VISITS.limitEmailNothing,
    blocks: [
      { kind: 'heading', text: subject },
      { kind: 'lead', text: upgradeWords(EXTRA_VISITS.limitEmailCovers, { top: TOP, rate: `$${EXTRA_VISITS_USD_PER_1000}` }) },
      { kind: 'note', text: EXTRA_VISITS.limitEmailNothing },
      { kind: 'button', label: EXTRA_VISITS.limitEmailButton, href: i.billingUrl },
    ],
    footerNote: `You get this because you own the ${i.ws} workspace in Convertlyft.`,
    unsubscribeUrl: unsub,
  });
}

/** One pass: each account on the top step, monthly, paid through Stripe, with no limit, through its oldest site. */
export async function sendMonthlyLimitNotices(ctx: MonthlyLimitCtx): Promise<void> {
  if (!(await isFlagOn(ctx.db as never, EXTRA_VISITS_FLAG))) return;
  const accounts = await ctx.db.query<{ account_id: string; ws: string; name: string }>(
    `select a.id::text as account_id, (array_agg(w.id order by w.created_at, w.id))[1]::text as ws,
            (array_agg(w.name order by w.created_at, w.id))[1] as name
       from billing_accounts a join workspaces w on w.billing_account_id = a.id
      where ${LIMIT_REQUIRED_WHERE} and a.auto_scale_cap_usd is null and a.suspended_at is null
      group by a.id`,
  );
  for (const a of accounts) {
    if (await ctx.deleting(a.ws)) continue;
    // Owners who take mail: billing notices are the owner's (as auto-scale's, auto-scale-notices.ts).
    const ids = new Set((await ctx.owners(a.ws)).map((o) => o.user_id));
    const to = (await ctx.subscribed(a.ws)).filter((r) => ids.has(r.user_id));
    const ws = { id: a.ws, name: a.name, site_url: null, created_at: '' };
    const billingUrl = ctx.billingUrl(a.ws);
    for (const r of to) await ctx.notice(ws, r, 'monthly_limit_needed', a.account_id, (u) => renderMonthlyLimitNeeded({ ws: a.name, billingUrl }, u));
  }
}

/**
 * CVL-592 (S8; owner 2026-10-30: at most once a billing month): limit_80, when the month's extra visits bring the top
 * step's bill (topStepBillUsd) to 80% of the account's monthly limit. Only an account that must keep a limit
 * (LIMIT_REQUIRED_WHERE: never a comp, yearly or Shopify-billed) and has one, and only with extra visits: a limit
 * near the plan's own price is never "80% used" by the price alone. Keyed by account and month. Only while
 * extra_visits is on.
 */
const dollars = (n: number) => `$${Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2)}`;

export function renderLimit80(i: { ws: string; visits: number; limit: number; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = EXTRA_VISITS.limit80Subject;
  const limit = dollars(i.limit);
  // The month's real figure (it fires at 80% or more): the bill so far, never above the limit, where charging stops.
  const bill = dollars(Math.min(topStepBillUsd(i.visits), i.limit));
  return renderW7Email({
    subject, site: i.ws, palette: W7_LIGHT, preheader: EXTRA_VISITS.limit80Note,
    blocks: [
      { kind: 'heading', text: subject },
      { kind: 'lead', text: upgradeWords(EXTRA_VISITS.limit80Lead, { visits: i.visits, top: TOP, bill, limit, rate: `$${EXTRA_VISITS_USD_PER_1000}` }) },
      { kind: 'note', text: EXTRA_VISITS.limit80Note },
      { kind: 'button', label: EXTRA_VISITS.changeLimit, href: i.billingUrl },
    ],
    footerNote: `You get this because you own the ${i.ws} workspace in Convertlyft.`,
    unsubscribeUrl: unsub,
  });
}

export async function sendLimit80Notices(ctx: MonthlyLimitCtx & { month: string }): Promise<void> {
  if (!(await isFlagOn(ctx.db as never, EXTRA_VISITS_FLAG))) return;
  const accounts = await ctx.db.query<{ account_id: string; ws: string; name: string; cap: string; visits: number | string }>(
    `select a.id::text as account_id, (array_agg(w.id order by w.created_at, w.id))[1]::text as ws,
            (array_agg(w.name order by w.created_at, w.id))[1] as name, a.auto_scale_cap_usd::text as cap, u.visits
       from billing_accounts a join workspaces w on w.billing_account_id = a.id
       join account_usage_month u on u.account_id = a.id and u.month = $1::date
      where ${LIMIT_REQUIRED_WHERE} and a.auto_scale_cap_usd is not null and u.visits > ${TOP} and a.suspended_at is null
      group by a.id, u.visits`,
    [ctx.month],
  );
  for (const a of accounts) {
    if (await ctx.deleting(a.ws)) continue;
    const limit = Number(a.cap);
    const visits = Number(a.visits);
    if (topStepBillUsd(visits) < 0.8 * limit) continue;
    const ids = new Set((await ctx.owners(a.ws)).map((o) => o.user_id));
    const to = (await ctx.subscribed(a.ws)).filter((r) => ids.has(r.user_id));
    const ws = { id: a.ws, name: a.name, site_url: null, created_at: '' };
    const billingUrl = ctx.billingUrl(a.ws);
    for (const r of to) await ctx.notice(ws, r, 'limit_80', `${a.account_id}:${ctx.month}`, (u) => renderLimit80({ ws: a.name, visits, limit, billingUrl }, u));
  }
}
