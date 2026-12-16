/**
 * The Overview's trigger tiles (admin module A5; A11 metering contract 2026-10-11),
 * as pure functions: thresholds are the owner's decision constants below, every
 * computed value comes from the data the caller read, and a figure with no source is
 * "not connected", never zero. Amber appears only for a real below-target state.
 */

/**
 * PAID_PLANS_OPEN is read from THE switch (apps/connect-server/lib/early-access.ts), never
 * copied: production imports the copy scripts/build-staging.mjs bundles into
 * vendor/connect/; the repo (tests, local) imports the source. Neither found → null, and
 * the screens say "unknown" rather than guess.
 */
// Literal specifiers, not a computed URL: Vercel only bundles what it can trace, and a
// computed import left the vendored switch out of production (read null → "unknown").
const SWITCH_SOURCES = [
  () => import('../../vendor/connect/lib/early-access.mjs'),
  () => import('../../../apps/connect-server/lib/early-access.ts'),
];

/** `sources` (tests): loaders or relative paths; the default is the two literal imports. */
export async function loadPaidPlansOpen(sources = SWITCH_SOURCES) {
  for (const src of sources) {
    try {
      const mod = typeof src === 'function' ? await src() : await import(new URL(src, import.meta.url).href);
      if (typeof mod.PAID_PLANS_OPEN === 'boolean') return mod.PAID_PLANS_OPEN;
    } catch {
      // not in this deployment; try the next
    }
  }
  return null;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * Month 12 counts from the date paid plans opened (admin_settings.paid_plans_opened_on).
 */
export const OWNER_TRIGGERS = Object.freeze({
  payingTarget: 10,
  payingByMonth: 12,
  cashFloorUsd: 10000,
  pipedreamReviewAtPaying: 10,
  source: 'Example thresholds: set your own',
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date 'YYYY-MM-DD', or null. */
export function isoDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
}

/** The UTC instant `months` calendar months after a 'YYYY-MM-DD' date. */
export function addMonthsUtc(date, months) {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Month N since paid plans opened (month 1 is the month starting on that date). */
export function monthNumber(openedOn, now) {
  let n = 0;
  while (n < 1200 && addMonthsUtc(openedOn, n + 1).getTime() <= now.getTime()) n += 1;
  return n + 1;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function payingTile({ paidPlansOpen, openedOn, paying, now }) {
  const { payingTarget: target, payingByMonth: byMonth } = OWNER_TRIGGERS;
  const base = { key: 'paying', label: 'Paying customers', value: paying, target, tone: 'neutral', source: OWNER_TRIGGERS.source };
  if (paidPlansOpen === null) return { ...base, state: 'unknown', line: 'Whether paid plans are open could not be read from the code switch.' };
  if (!paidPlansOpen) return { ...base, state: 'not_open', line: `Paid plans not open. Target: ${target} by month ${byMonth}.` };
  const opened = isoDate(openedOn);
  if (!opened) return { ...base, state: 'date_not_set', line: `Paid plans are open; the date they opened is not entered, so month ${byMonth} cannot be placed.` };
  const deadline = addMonthsUtc(opened, byMonth);
  if (now.getTime() >= deadline.getTime()) {
    if (paying >= target) return { ...base, state: 'met', line: `${paying} paying at month ${byMonth}; target ${target} met.` };
    return {
      ...base, state: 'below_target', tone: 'amber',
      line: `${paying} paying at month ${byMonth}, below ${target}: below target.`,
    };
  }
  const month = monthNumber(opened, now);
  return { ...base, state: 'counting', month, line: `Month ${month} of ${byMonth} since paid plans opened on ${opened}. Target: ${target}.` };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function cashTile({ cashUsd = null, mrr, vendorMtd }) {
  const floor = OWNER_TRIGGERS.cashFloorUsd;
  const base = { key: 'cash', label: 'Cash vs floor', target: floor, mrr, vendorMtd, tone: 'neutral', source: OWNER_TRIGGERS.source };
  if (typeof cashUsd !== 'number') return { ...base, state: 'not_connected', value: null, line: 'Cash: not connected. No bank or ledger source is wired to admin.' };
  if (cashUsd < floor) {
    return { ...base, state: 'below_floor', value: cashUsd, tone: 'amber', line: `Below the $${floor.toLocaleString('en-US')} floor.` };
  }
  return { ...base, state: 'above_floor', value: cashUsd, line: `Above the $${floor.toLocaleString('en-US')} floor.` };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function pipedreamTile({ paying }) {
  const at = OWNER_TRIGGERS.pipedreamReviewAtPaying;
  const base = { key: 'pipedream', label: 'Pipedream review', value: paying, target: at, tone: 'neutral', source: OWNER_TRIGGERS.source };
  if (paying >= at) return { ...base, state: 'reached', line: `${at} paying customers reached: re-evaluate Pipedream.` };
  return { ...base, state: 'not_reached', line: `Pipedream is re-evaluated at ${at} paying customers (${paying} now).` };
}

/**
 * Revenue is shown only from live-mode payments. Until one exists the screens say
 * "Paid plans not open / sandbox" — never $0, never test totals (decisions doc §5).
 */
export function revenueStatus({ livePayments }) {
  return livePayments > 0 ? 'live' : 'sandbox';
}

export const REVENUE_SANDBOX_TEXT = 'Paid plans not open / sandbox';
export const ASK_OFF_TEXT = 'Off (by owner)';

/** Ask's state as the doors read it (packages/db/src/ask-switch.ts): off unless CVL_ASK_ENABLED=1. */
export function askStatus(env = process.env) {
  return env.CVL_ASK_ENABLED === '1' ? 'On' : ASK_OFF_TEXT;
}
