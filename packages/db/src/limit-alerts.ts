import { accountAllowances, type Allowance, type AllowanceKind } from './allowances';
import type { PgDriver } from './driver';
import { createNotification } from './notifications';
import { PRICING } from './owner-words';
import type { Meter } from './usage-counters';
import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

/**
 * CVL-388 S39 — LIMIT ALERTS at 80% and 100%, by email and in the app (owner packaging brief #739).
 * Run by the lifecycle sweep inside its meter loop, once per account per pass, while CVL_LIMIT_ALERTS=1.
 *
 *   visits, pages     the sweep's meter_near / meter_over emails already go (renderMeterEmail); this adds
 *                     their bell item.
 *   SEO content briefs (this month), keywords and competitors (tracked now): email (meter_near /
 *                     meter_over, keyed by allowance and month, so one each a month) and a bell item.
 *
 * Nothing is ever billed here: an alert says what is used and that moving up is the owner's choice
 * (auto-scale stays opt-in, auto top-up is gone). Visits: tracking and recording never stop.
 */
export const limitAlertsOn = (env: Record<string, string | undefined> = process.env): boolean => env.CVL_LIMIT_ALERTS === '1';

export type LimitWhat = 'visits' | 'pages' | Exclude<AllowanceKind, 'fix_drafts'>;
type State = 'near' | 'over';

const n = (v: number) => v.toLocaleString('en-US');

/** 80% and up is near, the limit and past it is over; no limit is never alerted. */
export function limitState(used: number, limit: number | null): State | null {
  if (limit === null || limit <= 0) return null;
  if (used >= limit) return 'over';
  return used >= limit * 0.8 ? 'near' : null;
}

const NAME: Record<LimitWhat, string> = {
  visits: 'visits this month',
  pages: PRICING.pagesScanned.toLowerCase() + ' this month',
  page_plans: `${PRICING.pagePlans} this month`,
  keywords: 'keywords tracked',
  competitors: 'competitors watched',
};

/** What is true at the limit, per kind (the gates in seo-allowances.mjs; usage-counters.ts for visits). */
const AT_LIMIT: Record<LimitWhat, string> = {
  // CVL-447 (owner 2026-10-22, usage-counters.ts replayPolicy): recording pauses past twice the plan until the 1st.
  visits: `${PRICING.neverStops}: every visit is still counted. Recording pauses once you pass twice your plan’s visits and starts again on the 1st. ${PRICING.moveUp} for more.`,
  pages: `Pages past the allowance are still counted. ${PRICING.moveUp} for more.`,
  page_plans: `New ones wait until the 1st, or ${PRICING.moveUp.toLowerCase()} for more.`,
  keywords: `To track more, ${PRICING.moveUp.toLowerCase()} or stop tracking some. The ones you track are still checked.`,
  competitors: `To watch more, ${PRICING.moveUp.toLowerCase()} or stop watching one.`,
};

export function limitWords(what: LimitWhat, used: number, limit: number, state: State): { title: string; detail: string } {
  const pct = Math.round((used / limit) * 100);
  return state === 'near'
    ? { title: `${pct}% of your ${NAME[what]} used`, detail: `${n(used)} of ${n(limit)} ${NAME[what]}.` }
    : { title: `Limit reached: ${NAME[what]}`, detail: `${n(used)} of ${n(limit)} ${NAME[what]}. ${AT_LIMIT[what]}` };
}

export function renderLimitEmail(i: { site: string; what: LimitWhat; used: number; limit: number; state: State; billingUrl: string }, unsub: string): RenderedEmail {
  const w = limitWords(i.what, i.used, i.limit, i.state);
  return renderW7Email({
    subject: w.title,
    site: i.site,
    palette: W7_LIGHT,
    preheader: w.detail,
    blocks: [
      { kind: 'heading', text: w.title },
      { kind: 'finding', tone: 'leak', headline: w.detail, detail: i.state === 'near' ? [AT_LIMIT[i.what]] : [] },
      { kind: 'button', label: 'See plans and usage', href: i.billingUrl },
      { kind: 'note', text: 'Nothing is charged unless you choose to move up. You get this once a month per limit.' },
    ],
    footerNote: `You get this because you own the ${i.site} workspace in Convertlyft.`,
    unsubscribeUrl: unsub,
  });
}

export interface LimitCtx {
  db: PgDriver;
  site: { id: string; label: string };
  month: string;
  billingUrl: string;
  meters: { visits: Meter; pages: Meter };
  /** The account's owners (bell items) and those of them with email on (emails). */
  owners: { user_id: string; email: string }[];
  recipients: { user_id: string; email: string }[];
  email: (to: { user_id: string; email: string }, kind: 'meter_near' | 'meter_over', key: string, render: (unsub: string) => RenderedEmail) => Promise<void>;
}

export async function sendLimitAlerts(ctx: LimitCtx): Promise<void> {
  const { db, site, month } = ctx;
  const link = `#/billing?ws=${site.id}`;
  const bell = async (what: LimitWhat, used: number, limit: number, state: State) => {
    const w = limitWords(what, used, limit, state);
    for (const o of ctx.owners) {
      await createNotification(db, { workspaceId: site.id, recipientId: o.user_id, kind: 'limit', title: w.title, detail: w.detail, link, failed: false, dedupeKey: `limit:${what}:${state}:${month}` });
    }
  };
  for (const what of ['visits', 'pages'] as const) {
    const m = ctx.meters[what];
    const state = limitState(m.used, m.quota);
    if (state) await bell(what, m.used, m.quota!, state);
  }
  const allowances = await accountAllowances(db, site.id);
  for (const what of ['page_plans', 'keywords', 'competitors'] as const) {
    const a: Allowance | undefined = allowances?.[what];
    const state = a ? limitState(a.used, a.limit) : null;
    if (!a || !state) continue;
    await bell(what, a.used, a.limit!, state);
    for (const to of ctx.recipients) {
      await ctx.email(to, state === 'near' ? 'meter_near' : 'meter_over', `${what}:${month}`, (unsub) =>
        renderLimitEmail({ site: site.label, what, used: a.used, limit: a.limit!, state, billingUrl: ctx.billingUrl }, unsub));
    }
  }
}
