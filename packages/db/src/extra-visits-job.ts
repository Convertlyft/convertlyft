import { COMPED, LIMIT_REQUIRED_WHERE } from './auto-scale';
import type { PgDriver } from './driver';
import { decideExtraVisits, type ChargeAccount, type NoChargeReason } from './extra-visits-charge';
import { EXTRA_VISITS, upgradeWords } from './owner-words';
import { EXTRA_VISITS_INVOICE_KIND, EXTRA_VISITS_USD_PER_1000, PRO_STEPS } from './pricing-v2';
import { countAccountUsage, nextMonth, previousMonth, refreshAccountUsage, utcMonth } from './usage-counters';

/**
 * CVL-590 (CVL-585 S6): the extra-visits charge, one row per (account, month) in extra_visit_charges (0524). Daily at
 * 23:55 UTC (railway-fleet.mjs), so the month's last run reads its terms five minutes before it closes:
 *
 *   1. TERMS. For the month still open, every concerned account's terms are written (status 'open'), the newest read
 *      winning, and so is every open row's account that has since left the list (moved down a step, comped), so its row
 *      ends with the terms it closed on. Once the month closes nothing moves them. A limit, plan, comp or interval
 *      changed after the close never changes that month (review of #1840, B1 and r2).
 *      ponytail: a change in the month's last five minutes is read for the next month only. If the last day's run is
 *      skipped or starts after 00:00 UTC, the month is decided on the 2nd from the previous day's terms: a change made
 *      on its last day counts from the next month, and a late start alerts nothing (cron-health's 36 h window runs out
 *      after the close). The owner decides on a guard (e.g. a run on the 1st before 00:30 UTC also rewrites the month
 *      before's open rows) (review of #1840 r3).
 *   2. DECISION. From the 2nd, each open row of the month before is decided ONCE from its own terms and the month's
 *      fresh count (decideExtraVisits): 'none' with its reason, final; or 'pending' with the amount and the invoice line,
 *      fixed then. A count that fails leaves the row open for the next run. With charging off nothing is decided:
 *      the run reports what it would decide and writes only the terms.
 *   3. CHARGE. With charging on, each pending row becomes one invoice of its own (Invoicer). The row holds the ids
 *      Stripe gave back, and every step first asks Stripe what is already there (review of #1840, B2): the account's
 *      draft for that month, that draft's line, the invoice's state. Nothing is created twice even after a lost answer
 *      and a retry past Stripe's 24-hour Idempotency-Key, and the invoice is finalised only when Stripe's total is the
 *      amount decided. An account with no card on its subscription is not invoiced (H3).
 *
 * A month with no terms row (the month before this table existed, or an account the job never saw while the month was
 * open) is never charged; a dry run reports it from today's terms, marked so.
 */
export interface DraftInvoice {
  id: string;
  status: string;
  /** Stripe's total, in cents. */
  total: number;
  lines: Array<{ id: string; amount: number; metadata: Record<string, string> }>;
}

export interface Invoicer {
  /** The card the subscription is charged with (its default_payment_method), or null. */
  paymentMethod(p: { subscription: string }): Promise<string | null>;
  /** The customer's draft invoice for this month's extra visits (our metadata), or null. */
  findDraft(p: { customer: string; month: string }): Promise<string | null>;
  /** A draft invoice of its own, charged automatically with this card once finalised; returns its id. */
  createInvoice(p: { customer: string; paymentMethod: string; metadata: Record<string, string>; key: string }): Promise<string>;
  /** The invoice as Stripe has it now. */
  getInvoice(p: { invoice: string }): Promise<DraftInvoice>;
  /** One line on that invoice; returns the item's id. */
  addItem(p: { customer: string; invoice: string; cents: number; description: string; metadata: Record<string, string>; key: string }): Promise<string>;
  /** Finalise it; Stripe then takes the payment. */
  finalize(p: { invoice: string; key: string }): Promise<void>;
}

export type RowStatus = 'none' | 'dry_run' | 'charged' | 'failed';

export interface ExtraVisitsRow {
  account_id: string;
  month: string;
  workspace_id: string | null;
  visits: number | null;
  status: RowStatus;
  reason?: NoChargeReason | 'count_failed' | 'no_card' | 'stripe_refused' | 'total_mismatch' | 'no_customer';
  cents?: number;
  invoice_id?: string | null;
  detail?: string;
}

export interface RunOptions {
  /** Today (the run's clock): terms are written for its month; the month before is decided from the 2nd. */
  now: Date;
  /** Off: decide nothing, charge nothing, write only the terms (the runtime flag extra_visits_charge, default off). */
  charge: boolean;
  /** Read only: write nothing at all, and report the month before (or `month`) from its terms or, lacking them, today's. */
  dryRun?: boolean;
  /** The month to decide instead of the month before (first day, YYYY-MM-01). */
  month?: string;
  /** The month's visits for an account. Default: counted fresh from the source tables (usage-counters.ts). */
  visits?: (accountId: string, month: string) => Promise<number>;
}

const TOP = PRO_STEPS.at(-1)!;

/** What decideExtraVisits reads, plus what charging needs: the row's `terms`. */
export interface Terms extends ChargeAccount {
  stripe_customer_id: string | null;
  workspace_id: string | null;
}

/**
 * The accounts a month concerns: the top step's paying accounts, any whose stored meter for it went past the step, and
 * any with an open row for it (so terms keep following an account that has left the first two, review of #1840 r2).
 */
const CANDIDATES = `
  select a.id::text as account_id, a.plan, a.plan_visits, a.plan_interval, a.stripe_subscription_id, a.stripe_customer_id,
         a.billing_source, a.auto_scale_cap_usd::float8 as limit_usd, ${COMPED} as comped,
         (select w.id::text from workspaces w where w.billing_account_id = a.id order by w.created_at, w.id limit 1) as workspace_id
    from billing_accounts a
    left join account_usage_month u on u.account_id = a.id and u.month = $1::date
   where (${LIMIT_REQUIRED_WHERE}) or u.visits > $2
      or exists (select 1 from extra_visit_charges e where e.account_id = a.id and e.month = $1::date and e.status = 'open')
   order by a.id`;

type Candidate = Terms & { account_id: string };
const termsOf = (c: Candidate): Terms => ({
  plan: c.plan, plan_visits: c.plan_visits, plan_interval: c.plan_interval, stripe_subscription_id: c.stripe_subscription_id,
  stripe_customer_id: c.stripe_customer_id, billing_source: c.billing_source, comped: c.comped,
  limit_usd: c.limit_usd == null ? null : Number(c.limit_usd), workspace_id: c.workspace_id,
});

/** "October 2026" for 2026-10-01. */
const monthName = (month: string) => new Date(`${month}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dollars = (usd: number) => `$${usd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

export function invoiceLine(month: string, extraVisits: number, capped: boolean, limitUsd: number | null): string {
  const vars = { month: monthName(month), extra: extraVisits, top: TOP.visits, rate: dollars(EXTRA_VISITS_USD_PER_1000), limit: dollars(limitUsd ?? 0) };
  return upgradeWords(capped ? EXTRA_VISITS.invoiceLineCapped : EXTRA_VISITS.invoiceLine, vars);
}

/** Step 1: the open month's terms, the newest read winning while the row is open. */
async function writeTerms(db: PgDriver, month: string): Promise<void> {
  const candidates = await db.query<Candidate>(CANDIDATES, [month, TOP.visits]);
  for (const c of candidates) {
    await db.exec(
      `insert into extra_visit_charges (account_id, month, terms) values ($1, $2::date, $3::jsonb)
       on conflict (account_id, month) do update set terms = excluded.terms, terms_at = now()
        where extra_visit_charges.status = 'open'`,
      [c.account_id, month, JSON.stringify(termsOf(c))],
    );
  }
}

interface Row {
  account_id: string;
  month: string;
  terms: Terms;
  status: 'open' | 'none' | 'pending' | 'invoiced';
  reason: string | null;
  visits: number | null;
  cents: number | null;
  line: string | null;
  stripe_invoice_id: string | null;
  stripe_invoice_item_id: string | null;
}
const ROW = `account_id::text, month::text, terms, status, reason, visits, cents, line, stripe_invoice_id, stripe_invoice_item_id`;
const rowsOf = async (db: PgDriver, where: string, params: unknown[]) =>
  (await db.query<Row>(`select ${ROW} from extra_visit_charges where ${where} order by month, account_id`, params))
    .map((r) => ({ ...r, terms: (typeof r.terms === 'string' ? JSON.parse(r.terms) : r.terms) as Terms }));

export async function runExtraVisits(db: PgDriver, invoicer: Invoicer | null, opts: RunOptions): Promise<ExtraVisitsRow[]> {
  // A dry run is a read (review of #1840 r4): it counts without storing the count.
  const count = opts.visits ?? (opts.dryRun
    ? async (id: string, month: string) => (await countAccountUsage(db, id, month, nextMonth(month))).visits
    : async (id: string, month: string) => (await refreshAccountUsage(db, id, month)).visits);
  const open = utcMonth(opts.now);
  const month = opts.month ?? (opts.now.getUTCDate() >= 2 ? previousMonth(open) : null);
  if (!opts.dryRun) await writeTerms(db, open);
  const report: ExtraVisitsRow[] = [];
  if (month !== null) report.push(...(await decide(db, month, count, opts)));
  if (opts.charge && invoicer && !opts.dryRun) {
    for (const row of await rowsOf(db, `status = 'pending'`, [])) report.push(await charge(db, invoicer, row));
  }
  return report;
}

/** Step 2: the month's open rows, each decided once from its own terms. */
async function decide(db: PgDriver, month: string, count: (id: string, month: string) => Promise<number>, opts: RunOptions): Promise<ExtraVisitsRow[]> {
  const rows = await rowsOf(db, `month = $1::date`, [month]);
  const report: ExtraVisitsRow[] = [];
  // A dry run reports a month with no terms rows from today's terms, marked so (the owner's first report).
  if (opts.dryRun) {
    const known = new Set(rows.map((r) => r.account_id));
    for (const c of await db.query<Candidate>(CANDIDATES, [month, TOP.visits])) {
      if (!known.has(c.account_id)) rows.push({ account_id: c.account_id, month, terms: termsOf(c), status: 'open', reason: 'no_terms', visits: null, cents: null, line: null, stripe_invoice_id: null, stripe_invoice_item_id: null });
    }
  }
  for (const r of rows) {
    const base = { account_id: r.account_id, month, workspace_id: r.terms.workspace_id };
    if (r.status !== 'open') {
      // Decided before: 'none' is final; a charge is the charge step's.
      if (r.status === 'none') report.push({ ...base, visits: r.visits, status: 'none', reason: r.reason as NoChargeReason });
      continue;
    }
    let visits: number;
    try {
      visits = await count(r.account_id, month);
    } catch (error) {
      report.push({ ...base, visits: null, status: 'failed', reason: 'count_failed', detail: String(error) });
      continue;
    }
    const d = decideExtraVisits(r.terms, visits);
    if (opts.dryRun || !opts.charge) {
      // Reported, not decided: nothing is written. A row from today's terms says so.
      const note = r.reason === 'no_terms' ? { detail: "no terms row: from today's terms" } : {};
      report.push(d.kind === 'none' ? { ...base, visits, status: 'none', reason: d.reason, ...note } : { ...base, visits, status: 'dry_run', cents: d.cents, ...note });
      continue;
    }
    if (d.kind === 'none') {
      await db.exec(
        `update extra_visit_charges set status = 'none', reason = $3, visits = $4, decided_at = now()
          where account_id = $1 and month = $2::date and status = 'open'`,
        [r.account_id, month, d.reason, visits],
      );
      report.push({ ...base, visits, status: 'none', reason: d.reason });
      continue;
    }
    await db.exec(
      `update extra_visit_charges set status = 'pending', visits = $3, extra_visits = $4, cents = $5, line = $6, decided_at = now()
        where account_id = $1 and month = $2::date and status = 'open'`,
      [r.account_id, month, visits, d.extraVisits, d.cents, invoiceLine(month, d.extraVisits, d.capped, r.terms.limit_usd)],
    );
  }
  return report;
}

/** Step 3: one pending row to one finalised invoice, asking Stripe first at every step. */
async function charge(db: PgDriver, invoicer: Invoicer, r: Row): Promise<ExtraVisitsRow> {
  const t = r.terms;
  const base = { account_id: r.account_id, month: r.month, workspace_id: t.workspace_id, visits: r.visits, cents: r.cents ?? undefined };
  if (!t.stripe_customer_id || !t.stripe_subscription_id || !t.workspace_id) return { ...base, status: 'failed', reason: 'no_customer' };
  const m = r.month.slice(0, 7);
  const key = (step: string) => `cvl-extra-visits-${step}-${r.account_id}-${m}`;
  const meta = { workspace_id: t.workspace_id, cvl_account_id: r.account_id, cvl_month: m, cvl_kind: EXTRA_VISITS_INVOICE_KIND };
  const set = (col: string, value: string) =>
    db.exec(`update extra_visit_charges set ${col} = $3 where account_id = $1 and month = $2::date and status = 'pending'`, [r.account_id, r.month, value]);
  const invoiced = async () => {
    await db.exec(`update extra_visit_charges set status = 'invoiced', invoiced_at = now() where account_id = $1 and month = $2::date and status = 'pending'`, [r.account_id, r.month]);
  };
  try {
    let invoice = r.stripe_invoice_id ?? (await invoicer.findDraft({ customer: t.stripe_customer_id, month: m }));
    if (!invoice) {
      const card = await invoicer.paymentMethod({ subscription: t.stripe_subscription_id });
      if (!card) return { ...base, status: 'failed', reason: 'no_card' };
      invoice = await invoicer.createInvoice({ customer: t.stripe_customer_id, paymentMethod: card, metadata: meta, key: key('invoice') });
    }
    if (invoice !== r.stripe_invoice_id) await set('stripe_invoice_id', invoice);
    let now = await invoicer.getInvoice({ invoice });
    if (now.status !== 'draft') {
      // Finalised by an earlier run whose answer was lost: done.
      await invoiced();
      return { ...base, status: 'charged', invoice_id: invoice };
    }
    const ours = now.lines.find((l) => l.metadata?.cvl_kind === EXTRA_VISITS_INVOICE_KIND && l.metadata?.cvl_month === m);
    const item = ours?.id ?? (await invoicer.addItem({ customer: t.stripe_customer_id, invoice, cents: r.cents!, description: r.line!, metadata: meta, key: key('item') }));
    if (item !== r.stripe_invoice_item_id) await set('stripe_invoice_item_id', item);
    if (!ours) now = await invoicer.getInvoice({ invoice });
    if (now.total !== r.cents) return { ...base, status: 'failed', reason: 'total_mismatch', invoice_id: invoice, detail: `Stripe total ${now.total}, decided ${r.cents}` };
    await invoicer.finalize({ invoice, key: key('finalize') });
    await invoiced();
    return { ...base, status: 'charged', invoice_id: invoice };
  } catch (error) {
    return { ...base, status: 'failed', reason: 'stripe_refused', detail: String(error) };
  }
}
