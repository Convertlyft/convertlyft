/**
 * PUBLISHING A PRICE BOOK (admin module A4; decisions §6.1, Q7, R8, R15, D).
 *
 * The admin Pricing tab (tab 11) makes a draft from a published version, edits
 * it, previews the impact and publishes it after a tick and a TOTP step-up.
 * This module is the record logic; the admin API (staging/api/_lib/admin-pricing.mjs)
 * runs it as cvl_admin with the audit row in the same transaction, and makes
 * the Stripe subscription schedules after.
 *
 * GRANDFATHER IS PRESELECTED (Q7). A grandfathered publish moves nobody: new
 * accounts start on it, every existing pin stays. A publish that moves people
 * is refused while the platform notice period is blank (decision D), and
 * applies at each account's FIRST RENEWAL AFTER THE NOTICE ENDS — a subscriber
 * through a Stripe schedule phase that starts then (R8 A), an account without
 * a subscription at the notice's end.
 *
 * RETENTION (R15 B): a version promising more event history than the database
 * is configured to keep is refused, and an unreadable retention refuses too.
 */
import { createHash } from 'node:crypto';
import { isPlanInterval, type PlanInterval } from './plans';
import {
  loadVersion,
  readRetentionKept,
  retentionViolations,
  versionPriceUsd,
  versionRow,
  type PriceBookStore,
  type PriceRow,
  type PriceVersion,
  type RetentionKept,
} from './price-book';
import { PRICE_NOTICE_SIGNED_OFF } from './price-book-notices';

// The notice emails are gated in price-book-notices.ts (PRICE_NOTICE_SIGNED_OFF).

/* ------------------------------------------------------------------------- *
 * The notice period (decision D)
 * ------------------------------------------------------------------------- */

export async function getNoticeDays(db: PriceBookStore): Promise<number | null> {
  const [r] = await db.query<{ d: number | null }>('select notice_days as d from public.price_book_settings where id');
  return r?.d === null || r?.d === undefined ? null : Number(r.d);
}

/** A whole number of days above zero, or null. */
export function readNoticeDays(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

export async function setNoticeDays(db: PriceBookStore, days: number, actorId: string): Promise<{ before: number | null; after: number }> {
  const before = await getNoticeDays(db);
  await db.exec('update public.price_book_settings set notice_days = $1, set_at = now(), set_by = $2 where id', [days, actorId]);
  return { before, after: days };
}

/* ------------------------------------------------------------------------- *
 * Drafts
 * ------------------------------------------------------------------------- */

const LABEL_MAX = 80;

/** A new draft: a copy of a published version's rows, numbered next. */
export async function createDraft(
  db: PriceBookStore,
  { basedOn, label, actorId }: { basedOn: number; label: string; actorId: string },
): Promise<{ ok: true; version: number } | { ok: false; reason: 'not_published' | 'bad_label' | 'draft_open' }> {
  const name = String(label ?? '').trim();
  if (name.length < 1 || name.length > LABEL_MAX) return { ok: false, reason: 'bad_label' };
  const base = await loadVersion(db, basedOn);
  if (!base || base.status !== 'published') return { ok: false, reason: 'not_published' };
  // One draft at a time: two drafts would race for the next published number.
  if ((await db.query('select 1 from public.price_book_versions where status = $1', ['draft'])).length > 0) {
    return { ok: false, reason: 'draft_open' };
  }
  const [r] = await db.query<{ v: number }>(
    `insert into public.price_book_versions (version, label, status, based_on, credit_multiplier, pack_credits, pack_usd, field_modes, source, created_by)
     select (select max(version) + 1 from public.price_book_versions), $1, 'draft', version, credit_multiplier, pack_credits, pack_usd,
            field_modes, 'admin', $2
       from public.price_book_versions where version = $3
     returning version as v`, [name, actorId, basedOn]);
  await db.exec(
    `insert into public.price_book_plans (version, plan, step_visits, legacy, price_usd_monthly, price_usd_yearly, credits_per_month,
                                          visits_per_month, pages_per_month, event_retention_months)
     select $1, plan, step_visits, legacy, price_usd_monthly, price_usd_yearly, credits_per_month, visits_per_month,
            pages_per_month, event_retention_months
       from public.price_book_plans where version = $2`, [r!.v, basedOn]);
  return { ok: true, version: Number(r!.v) };
}

export interface DraftEdit {
  label?: unknown;
  credit_multiplier?: unknown;
  pack_credits?: unknown;
  pack_usd?: unknown;
  plans?: unknown;
}

const PLAN_NUMBERS = ['price_usd_monthly', 'price_usd_yearly', 'credits_per_month', 'visits_per_month', 'pages_per_month', 'event_retention_months'] as const;
const NULLABLE = new Set(['visits_per_month', 'pages_per_month']);
const DOLLARS = new Set(['price_usd_monthly', 'price_usd_yearly', 'pack_usd']);

/** Dollars to the cent, whole counts elsewhere; null allowed only where the column allows it. */
function readFigure(field: string, v: unknown): number | null | undefined {
  if (v === null) return NULLABLE.has(field) ? null : undefined;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return undefined;
  if (DOLLARS.has(field)) return Math.round(n * 100) === n * 100 ? n : undefined;
  return Number.isInteger(n) ? n : undefined;
}

/** Apply edits to a DRAFT. Every value is checked; one bad value refuses the whole edit. */
export async function updateDraft(
  db: PriceBookStore,
  version: number,
  edit: DraftEdit,
): Promise<{ ok: true } | { ok: false; reason: 'not_draft' | 'bad_value'; field?: string }> {
  const v = await loadVersion(db, version);
  if (!v || v.status !== 'draft') return { ok: false, reason: 'not_draft' };
  const head: Array<[string, unknown]> = [];
  if (edit.label !== undefined) {
    const name = String(edit.label).trim();
    if (name.length < 1 || name.length > LABEL_MAX) return { ok: false, reason: 'bad_value', field: 'label' };
    head.push(['label', name]);
  }
  for (const f of ['credit_multiplier', 'pack_credits', 'pack_usd'] as const) {
    if (edit[f] === undefined) continue;
    const n = readFigure(f, edit[f]);
    if (n === undefined || n === null || n <= 0) return { ok: false, reason: 'bad_value', field: f };
    head.push([f, n]);
  }
  const rows: Array<{ plan: string; step: number; sets: Array<[string, unknown]> }> = [];
  if (edit.plans !== undefined) {
    if (!Array.isArray(edit.plans)) return { ok: false, reason: 'bad_value', field: 'plans' };
    for (const raw of edit.plans as Array<Record<string, unknown>>) {
      const plan = String(raw?.plan ?? '');
      const step = Number(raw?.step_visits ?? 0);
      if (!v.plans.some((r) => r.plan === plan && r.step_visits === step)) return { ok: false, reason: 'bad_value', field: 'plan' };
      const sets: Array<[string, unknown]> = [];
      for (const f of PLAN_NUMBERS) {
        if (raw[f] === undefined) continue;
        const n = readFigure(f, raw[f]);
        if (n === undefined || (f === 'event_retention_months' && (n === null || n < 1))) return { ok: false, reason: 'bad_value', field: f };
        sets.push([f, n]);
      }
      if (raw.legacy !== undefined) {
        if (typeof raw.legacy !== 'boolean') return { ok: false, reason: 'bad_value', field: 'legacy' };
        sets.push(['legacy', raw.legacy]);
      }
      if (sets.length > 0) rows.push({ plan, step, sets });
    }
  }
  if (head.length > 0) {
    await db.exec(`update public.price_book_versions set ${head.map(([k], i) => `${k} = $${i + 2}`).join(', ')} where version = $1`,
      [version, ...head.map(([, x]) => x)]);
  }
  for (const r of rows) {
    await db.exec(
      `update public.price_book_plans set ${r.sets.map(([k], i) => `${k} = $${i + 4}`).join(', ')}
        where version = $1 and plan = $2 and step_visits = $3`,
      [version, r.plan, r.step, ...r.sets.map(([, x]) => x)]);
  }
  return { ok: true };
}

export async function deleteDraft(db: PriceBookStore, version: number): Promise<boolean> {
  const gone = await db.query('delete from public.price_book_versions where version = $1 and status = $2 returning version', [version, 'draft']);
  return gone.length > 0;
}

/* ------------------------------------------------------------------------- *
 * Dates
 * ------------------------------------------------------------------------- */

/** `d` plus `n` calendar months in UTC, the day clamped to the month's last (Jan 31 + 1 = Feb 28/29). */
export function addMonthsUtc(d: Date, n: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}

/** The first renewal on or after `noticeEnd`: the period end, then whole intervals after it. */
export function firstRenewalOnOrAfter(periodEnd: Date, interval: PlanInterval, noticeEnd: Date): Date {
  const step = interval === 'year' ? 12 : 1;
  let k = 0;
  let at = periodEnd;
  while (at.getTime() < noticeEnd.getTime()) {
    k += 1;
    at = addMonthsUtc(periodEnd, k * step);
  }
  return at;
}

/* ------------------------------------------------------------------------- *
 * Impact preview
 * ------------------------------------------------------------------------- */

export interface AccountRow {
  id: string;
  plan: string | null;
  plan_interval: string | null;
  plan_visits: number | null;
  stripe_subscription_id: string | null;
  price_version: number | null;
  owner_user_id: string | null;
  owner_email: string | null;
  live_monthly_cents: number | null;
  live_payments: number;
}

export async function priceBookAccounts(db: PriceBookStore): Promise<AccountRow[]> {
  const rows = await db.query<Record<string, unknown>>('select * from public.cvl_price_book_accounts()');
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({
    id: String(r.id), plan: (r.plan as string | null) ?? null, plan_interval: (r.plan_interval as string | null) ?? null,
    plan_visits: n(r.plan_visits), stripe_subscription_id: (r.stripe_subscription_id as string | null) ?? null,
    price_version: n(r.price_version), owner_user_id: (r.owner_user_id as string | null) ?? null,
    owner_email: (r.owner_email as string | null) ?? null, live_monthly_cents: n(r.live_monthly_cents),
    live_payments: Number(r.live_payments ?? 0),
  }));
}

/** Where a subscription is in its cycle, read from Stripe by the caller (mocked in tests). */
export interface SubscriptionPeriod {
  currentPeriodEnd: Date;
  interval: PlanInterval;
}
export type PeriodOf = (subscriptionId: string) => Promise<SubscriptionPeriod | null>;

export interface ImpactAccount {
  accountId: string;
  fromVersion: number | null;
  plan: string | null;
  toPlan: string | null;
  interval: PlanInterval | null;
  visits: number | null;
  subscriptionId: string | null;
  effectiveAt: string;
  /** From the account's latest LIVE plan payment; null when it has none. */
  currentMonthlyCents: number | null;
  /** The new version's price for the mapped tier (yearly ÷ 12); null without a subscription. */
  newMonthlyCents: number | null;
}

export interface Impact {
  version: number;
  grandfather: boolean;
  tierMap: Record<string, string>;
  noticeDays: number | null;
  noticeEndsAt: string | null;
  newAccountsFrom: string;
  retention: { kept: RetentionKept; violations: Array<{ plan: string; step_visits: number; event_retention_months: number }> };
  accounts: ImpactAccount[];
  affected: number;
  /** Sum over subscribers with a live plan payment; null when none has one (sandbox). */
  mrrDeltaCents: number | null;
  mrrBasis: 'live_payments' | 'no_live_payments';
  hash: string;
}

export type ImpactRefusal =
  | 'not_draft' | 'retention_above_kept' | 'retention_unknown' | 'notice_not_set' | 'bad_tier_map' | 'subscription_unreadable';

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The tier map as given, checked against the draft; identity for every tier not named. */
export function readTierMap(v: Pick<PriceVersion, 'plans'>, raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [from, to] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof to !== 'string' || !v.plans.some((r) => r.plan === to)) return null;
    if (from !== to) out[from] = to;
  }
  return out;
}

function monthlyCents(row: PriceRow | null, interval: PlanInterval): number | null {
  if (!row) return null;
  return interval === 'year' ? Math.round((row.price_usd_yearly * 100) / 12) : Math.round(row.price_usd_monthly * 100);
}

export async function previewPublish(
  db: PriceBookStore,
  opts: { version: number; grandfather: boolean; tierMap: unknown; now: Date; periodOf: PeriodOf },
): Promise<{ ok: true; impact: Impact } | { ok: false; reason: ImpactRefusal; detail?: unknown }> {
  const v = await loadVersion(db, opts.version);
  if (!v || v.status !== 'draft') return { ok: false, reason: 'not_draft' };
  const kept = await readRetentionKept(db);
  const violations = retentionViolations(v, kept).map((r) => ({ plan: r.plan, step_visits: r.step_visits, event_retention_months: r.event_retention_months }));
  if (kept.months === null) return { ok: false, reason: 'retention_unknown' };
  if (violations.length > 0) return { ok: false, reason: 'retention_above_kept', detail: { kept: kept.months, violations } };
  const tierMap = readTierMap(v, opts.tierMap);
  if (tierMap === null) return { ok: false, reason: 'bad_tier_map' };
  const noticeDays = await getNoticeDays(db);
  if (!opts.grandfather && noticeDays === null) return { ok: false, reason: 'notice_not_set' };
  const noticeEnd = noticeDays === null ? null : new Date(opts.now.getTime() + noticeDays * 86_400_000);

  const accounts: ImpactAccount[] = [];
  if (!opts.grandfather) {
    for (const a of await priceBookAccounts(db)) {
      if (a.price_version !== null && a.price_version >= v.version) continue;
      const toPlan = a.plan === null ? null : (tierMap[a.plan] ?? a.plan);
      const interval = isPlanInterval(a.plan_interval) ? a.plan_interval : null;
      // A step carries over only on the same tier; a tier mapped onto Scale starts at its base step.
      const visits = toPlan === 'scale' && a.plan === 'scale' ? a.plan_visits : null;
      let effectiveAt = noticeEnd!;
      let newMonthly: number | null = null;
      if (a.stripe_subscription_id !== null) {
        const row = toPlan === null ? null : versionRow(v, toPlan, visits);
        // A subscriber can only be moved onto a tier the new version sells at a price.
        if (!row || row.legacy || row.price_usd_monthly <= 0 || interval === null) {
          return { ok: false, reason: 'bad_tier_map', detail: { account: a.id, plan: a.plan, toPlan } };
        }
        const period = await opts.periodOf(a.stripe_subscription_id);
        if (!period) return { ok: false, reason: 'subscription_unreadable', detail: { account: a.id } };
        effectiveAt = firstRenewalOnOrAfter(period.currentPeriodEnd, period.interval, noticeEnd!);
        newMonthly = monthlyCents(row, interval);
      }
      accounts.push({
        accountId: a.id, fromVersion: a.price_version, plan: a.plan, toPlan, interval, visits,
        subscriptionId: a.stripe_subscription_id, effectiveAt: iso(effectiveAt),
        currentMonthlyCents: a.live_monthly_cents, newMonthlyCents: newMonthly,
      });
    }
  }
  const measured = accounts.filter((a) => a.subscriptionId !== null && a.currentMonthlyCents !== null && a.newMonthlyCents !== null);
  const mrrDeltaCents = measured.length === 0 ? null : measured.reduce((s, a) => s + a.newMonthlyCents! - a.currentMonthlyCents!, 0);
  const body = {
    version: v.version, grandfather: opts.grandfather, tierMap, noticeDays,
    noticeEndsAt: opts.grandfather || noticeEnd === null ? null : iso(noticeEnd),
    newAccountsFrom: iso(opts.now),
    retention: { kept, violations },
    accounts, affected: accounts.length, mrrDeltaCents,
    mrrBasis: measured.length === 0 ? 'no_live_payments' as const : 'live_payments' as const,
  };
  // What was previewed, minus the clock: a publish must match it (the tick + preview guard).
  const hash = createHash('sha256').update(JSON.stringify({ ...body, newAccountsFrom: null, noticeEndsAt: null, accounts: accounts.map((a) => ({ ...a, effectiveAt: null })) })).digest('hex');
  return { ok: true, impact: { ...body, hash } };
}

/* ------------------------------------------------------------------------- *
 * Publish
 * ------------------------------------------------------------------------- */

export interface ScheduledMove {
  moveId: string;
  accountId: string;
  subscriptionId: string;
  toVersion: number;
  toPlan: string;
  toInterval: PlanInterval;
  toVisits: number | null;
  effectiveAt: string;
  unitAmountCents: number;
}

/**
 * Publish a previewed draft: the version, its moves and their notices, in the
 * caller's transaction. Returns the subscriber moves the caller schedules on
 * Stripe (an intent row each, the move id as the idempotency key).
 */
export async function publishVersion(
  db: PriceBookStore,
  { impact, actorId, now }: { impact: Impact; actorId: string; now: Date },
): Promise<{ ok: true; scheduled: ScheduledMove[]; notices: number } | { ok: false; reason: 'not_draft' }> {
  const v = await loadVersion(db, impact.version);
  if (!v || v.status !== 'draft') return { ok: false, reason: 'not_draft' };
  await db.exec(
    `update public.price_book_versions
        set status = 'published', effective_at = $2, published_at = $2, published_by = $3,
            grandfather = $4, tier_map = $5::jsonb, notice_days = $6
      where version = $1 and status = 'draft'`,
    [v.version, now.toISOString(), actorId, impact.grandfather, JSON.stringify(impact.tierMap), impact.noticeDays]);
  const scheduled: ScheduledMove[] = [];
  let notices = 0;
  for (const a of impact.accounts) {
    // A move still pending from an earlier publish is replaced by this one.
    await db.exec(`update public.price_book_moves set status = 'released', detail = 'replaced by version ' || $2
                    where billing_account_id = $1 and status = 'pending'`, [a.accountId, String(v.version)]);
    const [m] = await db.query<{ id: string }>(
      `insert into public.price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_visits,
                                            to_interval, effective_at, stripe_subscription_id)
       values ($1, 'publish', $2, $3, $4, $5, $6, $7, $8, $9) returning id::text`,
      [a.accountId, a.fromVersion ?? v.basedOn ?? v.version, v.version, a.plan, a.toPlan, a.visits, a.interval, a.effectiveAt, a.subscriptionId]);
    for (const [kind, due] of [['publish', now.toISOString()], ['reminder', impact.noticeEndsAt ?? a.effectiveAt]] as const) {
      await db.exec(
        `insert into public.price_book_notices (move_id, billing_account_id, kind, due_at, status, detail)
         values ($1, $2, $3, $4, 'held', $5)`,
        [m!.id, a.accountId, kind, due, PRICE_NOTICE_SIGNED_OFF ? null : 'not signed off: §10a lane widening and wording pending the owner']);
      notices += 1;
    }
    if (a.subscriptionId !== null && a.toPlan !== null && a.interval !== null) {
      const price = versionPriceUsd(v, a.toPlan, a.interval, a.visits);
      scheduled.push({
        moveId: m!.id, accountId: a.accountId, subscriptionId: a.subscriptionId, toVersion: v.version, toPlan: a.toPlan,
        toInterval: a.interval, toVisits: a.toPlan === 'scale' ? (a.visits ?? versionRow(v, 'scale', null)!.step_visits) : null,
        effectiveAt: a.effectiveAt, unitAmountCents: Math.round(price! * 100),
      });
    }
  }
  return { ok: true, scheduled, notices };
}

/** The outcome of one schedule call, on its move. */
export async function recordScheduleOutcome(
  db: PriceBookStore,
  moveId: string,
  outcome: { scheduleId: string } | { error: string },
): Promise<void> {
  if ('scheduleId' in outcome) {
    // 0270's column on the account names the schedule too, so change/downgrade/keep release through it.
    await db.exec('select public.cvl_price_move_scheduled($1::uuid, $2)', [moveId, outcome.scheduleId]);
  } else {
    await db.exec(`update public.price_book_moves set status = 'failed', detail = left($2, 500) where id = $1`, [moveId, outcome.error]);
  }
}
