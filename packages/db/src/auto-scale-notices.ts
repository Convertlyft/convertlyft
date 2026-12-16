import type { PgDriver } from './driver';
import { PRICING } from './owner-words';
import { PRO_STEPS, proStep } from './pricing-v2';
import { autoScaleAccounts, autoScaleTarget, lowerStepFits, nudgeDue } from './auto-scale';
import { previousMonth, utcMonth } from './usage-counters';
import { W7_LIGHT, renderW7Email, type RenderedEmail, type W7Block } from './w7-email';

/**
 * PRICING V2 — V5's four owner notices, sent by the lifecycle sweep (switch on). One each, keyed so
 * the log's primary key sends it once: before an auto-scale move (month + target step), after it (the
 * move's stamp, with how to move back down), the "two months over" suggestion (month), and the note
 * the month after a move when visits fit a lower step again (month). Auto-scale never moves down; the
 * owner always presses that. Figures come from account_usage_month and pricing-v2.ts only.
 */
export type AutoScaleKind = 'auto_scale_soon' | 'auto_scaled' | 'step_nudge' | 'step_down_hint';

export interface Recipient { user_id: string; email: string }
export interface NoticeCtx {
  db: PgDriver;
  now: Date;
  owners: (ws: string) => Promise<Recipient[]>;
  subscribed: (ws: string) => Promise<Recipient[]>;
  billingUrl: (ws: string) => string;
  notice: (ws: { id: string; name: string; site_url: null; created_at: string }, to: Recipient, kind: AutoScaleKind, key: string, render: (unsub: string) => RenderedEmail) => Promise<void>;
}

const n = (v: number) => v.toLocaleString('en-US');
const DOWN = `Your traffic dropped? ${PRICING.moveDown} any time in Billing.`;

function email(subject: string, ws: string, preheader: string, blocks: W7Block[], unsub: string): RenderedEmail {
  return renderW7Email({ subject, site: ws, palette: W7_LIGHT, preheader, blocks, footerNote: `You get this because you own the ${ws} workspace in Convertlyft.`, unsubscribeUrl: unsub });
}

export function renderAutoScaleSoon(i: { ws: string; used: number; step: number; target: number; price: number; cap: number; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = `${PRICING.autoScale}: moving you to ${n(i.target)} visits a month`;
  return email(subject, i.ws, `${n(i.used)} visits this month, over your ${n(i.step)} step.`, [
    { kind: 'heading', text: subject },
    { kind: 'finding', tone: 'leak', headline: `${i.ws} has ${n(i.used)} visits this month, over your ${n(i.step)} visits a month.`,
      detail: [`From tomorrow, ${PRICING.autoScale.toLowerCase()} moves you to ${n(i.target)} visits a month at $${n(i.price)} a month, inside your $${n(i.cap)} monthly limit. The difference for the rest of this month is charged then.`,
        `To stay where you are, turn ${PRICING.autoScale} off in Billing before then. Tracking never stops either way.`] },
    { kind: 'button', label: 'Open Billing', href: i.billingUrl },
  ], unsub);
}

export function renderAutoScaled(i: { ws: string; from: number; to: number; price: number; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = `You are on ${n(i.to)} visits a month`;
  return email(subject, i.ws, `${PRICING.autoScale} moved ${i.ws} up from ${n(i.from)} visits.`, [
    { kind: 'heading', text: subject },
    { kind: 'finding', tone: 'lift', headline: `${PRICING.autoScale} moved ${i.ws} from ${n(i.from)} to ${n(i.to)} visits a month, $${n(i.price)} a month.`, detail: [DOWN] },
    { kind: 'button', label: 'Open Billing', href: i.billingUrl },
  ], unsub);
}

export function renderStepNudge(i: { ws: string; last: number; now: number; step: number; next: number; price: number; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = 'Two months over your visits';
  return email(subject, i.ws, `${n(i.last)} visits last month, ${n(i.now)} so far this month.`, [
    { kind: 'heading', text: subject },
    { kind: 'finding', tone: 'leak', headline: `${i.ws} had ${n(i.last)} visits last month and ${n(i.now)} so far this month, over your ${n(i.step)} visits a month.`,
      detail: [`${PRICING.neverStops}: every visit is still counted. ${n(i.next)} visits a month is $${n(i.price)} a month.`] },
    { kind: 'button', label: PRICING.moveUp, href: i.billingUrl },
  ], unsub);
}

export function renderStepDownHint(i: { ws: string; last: number; step: number; lower: number; price: number; billingUrl: string }, unsub: string): RenderedEmail {
  const subject = `Last month fit ${n(i.lower)} visits a month`;
  return email(subject, i.ws, `${n(i.last)} visits last month.`, [
    { kind: 'heading', text: subject },
    { kind: 'finding', tone: 'lift', headline: `${i.ws} had ${n(i.last)} visits last month; ${n(i.lower)} visits a month ($${n(i.price)} a month) covers that.`,
      detail: [`You are on ${n(i.step)} visits a month. Nothing changes unless you press it. ${DOWN}`] },
    { kind: 'button', label: 'Open Billing', href: i.billingUrl },
  ], unsub);
}

/** One pass: every monthly Pro account, the notices its numbers call for. */
export async function sendAutoScaleNotices(ctx: NoticeCtx): Promise<void> {
  const month = utcMonth(ctx.now);
  const tag = month.slice(0, 7);
  for (const a of await autoScaleAccounts(ctx.db, month, previousMonth(month))) {
    // Owners who take mail: billing notices are the owner's.
    const ids = new Set((await ctx.owners(a.ws)).map((o) => o.user_id));
    const to = (await ctx.subscribed(a.ws)).filter((r) => ids.has(r.user_id));
    if (to.length === 0) continue;
    const ws = { id: a.ws, name: a.name, site_url: null, created_at: '' };
    const billingUrl = ctx.billingUrl(a.ws);
    const step = proStep(a.plan_visits);
    const target = a.pending ? null : autoScaleTarget(a.plan_visits, a.this_month, a.cap);
    for (const r of to) {
      if (target && a.cap !== null) {
        await ctx.notice(ws, r, 'auto_scale_soon', `${tag}:${target.visits}`, (u) =>
          renderAutoScaleSoon({ ws: a.name, used: a.this_month, step: step.visits, target: target.visits, price: target.priceUsdMonthly, cap: a.cap!, billingUrl }, u));
      }
      // The receipt once the webhook has recorded the new step.
      if (a.auto_scaled_at && a.auto_scaled_from !== null && (a.plan_visits ?? 0) > a.auto_scaled_from) {
        await ctx.notice(ws, r, 'auto_scaled', a.auto_scaled_at, (u) =>
          renderAutoScaled({ ws: a.name, from: a.auto_scaled_from!, to: step.visits, price: step.priceUsdMonthly, billingUrl }, u));
      }
      const next = PRO_STEPS.find((s) => s.visits > step.visits);
      if (a.cap === null && next && nudgeDue(a.plan_visits, a.last_month, a.this_month)) {
        await ctx.notice(ws, r, 'step_nudge', tag, (u) =>
          renderStepNudge({ ws: a.name, last: a.last_month, now: a.this_month, step: step.visits, next: next.visits, price: next.priceUsdMonthly, billingUrl }, u));
      }
      const lower = lowerStepFits(a.plan_visits, a.last_month);
      if (lower && a.auto_scaled_at && new Date(a.auto_scaled_at) < new Date(`${month}T00:00:00Z`)) {
        await ctx.notice(ws, r, 'step_down_hint', tag, (u) =>
          renderStepDownHint({ ws: a.name, last: a.last_month, step: step.visits, lower: lower.visits, price: lower.priceUsdMonthly, billingUrl }, u));
      }
    }
  }
}
