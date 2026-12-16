import type { MemberStore } from './members';
import {
  TOPUP_CREDITS_PER_PACK,
  TOPUP_USD_PER_PACK,
  type PlanEntitlements,
  type PlanId,
  type PlanInterval,
  billingPeriod,
  isBillingPeriod,
  hasStep,
  planEntitlements,
} from './plans';
import { type PlanOverride, getWorkspacePlan } from './workspace-plan';
import { publicLedgerAction } from './public-names';

/**
 * D4 / §9 — the credit ledger. Read `supabase/migrations/0132_credit_ledger.sql`
 * first; its header carries the reasoning and this file carries the queries.
 *
 * THE ONE RULE EVERYTHING ELSE FOLLOWS FROM: the balance is `sum(amount)`.
 * There is no counter, nothing here caches one, and `balance_after` is read
 * back from the row the database just wrote rather than computed in JavaScript.
 * A wrong balance is worse than a missing one.
 *
 * 0245 — THE POOL IS THE BILLING ACCOUNT'S. Every function still takes a
 * workspace id (the site a person is looking at) and resolves its account;
 * balances, totals and receipts are the account's, across all its sites.
 * Vendor cost is charged by triggers in 0245 (`cvl_post_metered_spend`), at
 * the moment it is recorded, so nothing here has to be called on a spend path.
 * Periods are UTC months: one account spans sites in different zones.
 * 0248 — the monthly grant does not roll over: see `expireUnspentGrant`.
 *
 * ON THIS FILE'S LENGTH — 639 lines, over the repo's 500-line budget, judged
 * and left. Measured: 366 lines of code, 238 of comment, 35 blank. There is
 * almost no branching in it; it is one concern (a ledger) as a flat set of SQL
 * functions, which is not the thing the budget exists to stop. The obvious cut
 * — reads into one module, writes into another — would put `creditBalance` in a
 * different file from `spendCredits`, and would separate the one statement that
 * writes the balance from the one that reads it. That is a worse file at a
 * better number. `db.ts` carries the same
 * note for the same reason.
 */

/**
 * WHAT A CREDIT WRITE ACTUALLY NEEDS: a way to run a statement and a way to
 * open a transaction. Declared narrowly rather than taking the full `PgDriver`,
 * exactly as `members.ts`'s `MemberStore` and `api-tokens.ts`'s `TokenStore`
 * already are, and for the same reason: `apps/connect-server` deliberately
 * declares a driver WITHOUT `close` (`lib/connections-store.ts` says why — it
 * does not own the pool lifecycle, the server does). Without this the billing
 * route would need a cast, and a cast at a money boundary is the one place a
 * type should not be talked out of its objection.
 *
 * A full `PgDriver` still satisfies it.
 */
export interface CreditStore extends MemberStore {
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: CreditStore) => Promise<T>): Promise<T>;
}

/* ------------------------------------------------------------------------- *
 * Reads
 * ------------------------------------------------------------------------- */

export interface CreditLedgerEntry {
  id: string;
  entryType: CreditEntryType;
  /** Signed. Grants, promos and top-ups positive; spends, expiries and clawbacks negative. */
  amount: number;
  action: string;
  /** NULL = the platform did it (the monthly grant). */
  actorUserId: string | null;
  /**
   * The address behind `actorUserId`, resolved at read time. NULL when the
   * platform acted, and ALSO null when the account has since been removed —
   * the receipt survives either way, which is why there is no foreign key.
   */
  actorEmail: string | null;
  period: string;
  /** The receipt this row left behind. Equals the sum of everything up to it. */
  balanceAfter: number;
  /**
   * `2026-08-27T09:41:12Z` — UTC, whole seconds, formatted in SQL.
   *
   * NOT the raw `timestamptz`. Postgres hands back
   * `2026-08-27T09:41:12.710886+00:00`, a sixth wire format this app would
   * then have to learn (`docs/BUILD-PROGRESS.md` counts five already, and the
   * fifth was found the hard way). Formatting here means every consumer sees
   * one shape, and it is the shape `/connect/ask/*` already sends.
   */
  createdAt: string;
  /**
   * 0254 — when what is left of this credit expires, `2026-11-01T00:00:00Z`.
   * Applied at the first monthly reset on or after it. A monthly grant
   * expires at the next month's reset; a promo carries its own date or none;
   * every other kind is null.
   */
  expiresAt: string | null;
}

/** 0254 adds 'promo' (+) and 'clawback' (−). */
/** 'refund' (0485): a spend given back, exactly; it nets against its spend in every "spent" figure. */
export type CreditEntryType = 'grant' | 'topup' | 'spend' | 'expire' | 'promo' | 'clawback' | 'refund';

/** A closed date window on the receipts, `YYYY-MM-DD`, inclusive at both ends. */
export interface LedgerWindow {
  from?: string | null;
  to?: string | null;
  /** Only the rows this workspace spent — what a seat with the Billing right
   *  reads; the account's other sites and its grants are the Owner's (2026-10-16). */
  siteOnly?: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * THE BALANCE. `sum(amount)`, every time, with no cache and no counter.
 *
 * `::text` on the way out because `sum(bigint)` is `numeric` and node-postgres
 * hands numerics back as strings to avoid silently losing precision — reading
 * it as a number without saying so is how a balance becomes approximately
 * right.
 */
export async function creditBalance(db: MemberStore, workspaceId: string): Promise<number> {
  const rows = await db.query<{ balance: string }>(
    'SELECT coalesce(sum(amount), 0)::text AS balance FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)',
    [workspaceId],
  );
  return Number(rows[0]?.balance ?? 0);
}

export interface CreditPeriodTotals {
  /** Credits granted this month by the monthly refill. */
  granted: number;
  /** Credits bought this month by top-up packs. */
  toppedUp: number;
  /** Credits spent this month, as a POSITIVE number — a meter reads "used". */
  spent: number;
  /** Dollars bought this month, every pack, the owner's own presses included. */
  topUpUsd: number;
}

/** What moved this billing month. The BALANCE is all-time; this is the month. */
export async function creditPeriodTotals(
  db: MemberStore,
  workspaceId: string,
  period: string,
): Promise<CreditPeriodTotals> {
  const rows = await db.query<{ entry_type: string; action: string; total: string; n: string }>(
    `SELECT entry_type, action, coalesce(sum(amount), 0)::text AS total, count(*)::text AS n
       FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND period = $2
      GROUP BY entry_type, action`,
    [workspaceId, period],
  );
  const by = (kind: string, action?: string): { total: number; n: number } => {
    const hit = rows.filter((r) => r.entry_type === kind && (action === undefined || r.action === action));
    return { total: hit.reduce((s, r) => s + Number(r.total), 0), n: hit.reduce((s, r) => s + Number(r.n), 0) };
  };
  const topups = by('topup');
  const spent = by('spend').total + by('refund').total; // CVL-506: a refunded spend was not spent
  return {
    granted: by('grant').total,
    toppedUp: topups.total,
    // Stored negative; a meter says "used 250", not "used -250". The zero case
    // is spelled out because `-0` is a real JavaScript value, it survives JSON,
    // and "used -0 credits" on a billing screen is the kind of detail that
    // makes a reader distrust every other number beside it.
    spent: spent === 0 ? 0 : -spent,
    // ROWS, not credits divided by the pack size. One row IS one pack (see
    // `recordTopUp`), so this is a count of things actually bought — and it
    // stays true if the pack size or the pack price is ever changed, where
    // dividing today's credits by today's constant would silently re-price
    // every purchase ever made.
    topUpUsd: topups.n * TOPUP_USD_PER_PACK,
  };
}

/**
 * This month's spend by what spent it, for the whole ACCOUNT (every site),
 * largest first — the plan page's "what drew credits this month" (spec §5.1).
 * The ledger's own `action` is the category; the payload labels it.
 */
export async function creditsSpentByAction(
  db: MemberStore,
  workspaceId: string,
  period: string,
): Promise<Array<{ action: string; credits: number }>> {
  const rows = await db.query<{ action: string | null; credits: string }>(
    `SELECT action, (-sum(amount))::text AS credits FROM credit_ledger
      WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)
        AND period = $2 AND entry_type IN ('spend', 'refund')
      GROUP BY action HAVING sum(amount) < 0 ORDER BY sum(amount) ASC, action`,
    [workspaceId, period],
  );
  return rows.map((r) => ({ action: publicLedgerAction(r.action ?? 'unnamed'), credits: Number(r.credits) }));
}

/** Credits the account spent between two instants ($2 inclusive, $3 exclusive):
 *  the basis "fits your usage" reads over the last 30 days (spec §5.1). */
export async function creditsSpentBetween(
  db: MemberStore,
  workspaceId: string,
  from: string,
  to: string,
): Promise<number> {
  const rows = await db.query<{ credits: string }>(
    `SELECT coalesce(-sum(amount), 0)::text AS credits FROM credit_ledger
      WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)
        AND entry_type IN ('spend', 'refund') AND created_at >= $2::timestamptz AND created_at < $3::timestamptz`,
    [workspaceId, from, to],
  );
  return Number(rows[0]?.credits ?? 0);
}

/**
 * The receipt list, newest first, optionally inside a date window.
 *
 * THE WINDOW IS HONOURED OR REFUSED, never quietly ignored. `GET /summary` on
 * the stats service accepts `from`/`to` and drops them on the floor
 * (`docs/BUILD-PROGRESS.md` B1), which is how a room ends up labelling all-time
 * figures with a window a person chose. A malformed date here throws rather
 * than widening to everything.
 */
export async function creditLedgerEntries(
  db: MemberStore,
  workspaceId: string,
  limit = 50,
  window: LedgerWindow = {},
): Promise<CreditLedgerEntry[]> {
  for (const [name, value] of [
    ['from', window.from],
    ['to', window.to],
  ] as const) {
    if (value != null && !ISO_DATE.test(value)) {
      throw new Error(`credit ledger: "${value}" is not a ${name} date (YYYY-MM-DD)`);
    }
  }
  const rows = await db.query<{
    id: string;
    entry_type: CreditEntryType;
    amount: string;
    action: string;
    actor_user_id: string | null;
    actor_email: string | null;
    period: string;
    balance_after: string;
    created_at: string;
    expires_at: string | null;
  }>(
    // LEFT JOIN, deliberately: a receipt whose actor's account has since been
    // deleted keeps its row and loses only the name. An inner join would make
    // deleting an account delete history from the screen.
    // `to` is inclusive of its whole day, hence `< to + 1 day` rather than
    // `<= to` — a `date` compared against a `timestamptz` would otherwise cut
    // the last day off at midnight and quietly hide that day's spending.
    `SELECT l.id, l.entry_type, l.amount::text, l.action, l.actor_user_id,
            u.email AS actor_email, l.period, l.balance_after::text,
            to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            -- The effective expiry, the same rule cvl_credit_buckets (0254) applies.
            to_char(CASE WHEN l.entry_type = 'grant'
                         THEN coalesce(l.expires_at, ((l.period || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'UTC')
                         ELSE l.expires_at END AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at
       FROM credit_ledger l
       LEFT JOIN dashboard.auth_users() u ON u.id = l.actor_user_id
      WHERE l.billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)
        AND ($2::date IS NULL OR l.created_at >= $2::date)
        AND ($3::date IS NULL OR l.created_at < ($3::date + 1))
        AND (NOT $5::boolean OR l.workspace_id = $1)
      ORDER BY l.created_at DESC, l.id DESC LIMIT $4`,
    [workspaceId, window.from ?? null, window.to ?? null, Math.max(1, Math.min(limit, 500)), window.siteOnly === true],
  );
  return rows.map((r) => ({
    id: r.id,
    entryType: r.entry_type,
    amount: Number(r.amount),
    // The run types carry an internal name (owner ruling 2026-10-14); a receipt is read outside.
    action: publicLedgerAction(r.action),
    actorUserId: r.actor_user_id,
    actorEmail: r.actor_email,
    period: r.period,
    balanceAfter: Number(r.balance_after),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  }));
}

/** Whether this workspace has ANY receipt at all — the difference between a
 *  balance of nothing-recorded and a balance of zero. */
export async function hasCreditLedger(db: MemberStore, workspaceId: string): Promise<boolean> {
  const rows = await db.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM (SELECT 1 FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) LIMIT 1) x',
    [workspaceId],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

/* ------------------------------------------------------------------------- *
 * Writes
 * ------------------------------------------------------------------------- */

/** A period that is not a billing month is a bug in the caller, not a refusal
 *  to render — it would post a row nothing can ever sum correctly. */
function assertPeriod(period: string): void {
  if (!isBillingPeriod(period)) {
    throw new Error(`credit ledger: "${period}" is not a billing period (YYYY-MM)`);
  }
}

export type GrantResult =
  | { granted: true; plan: PlanId; credits: number; balance: number }
  | { granted: false; reason: 'no_plan' | 'already_granted' | 'unknown_workspace'; balance: number };

/**
 * The monthly refill for the tier on file.
 *
 * NO PLAN, NO GRANT — and that is the honest answer, not a gap. `null` in
 * `workspaces.plan` means nobody has said which tier this workspace is on
 * (0131's header explains why every existing row is in that state), and a grant
 * is a NUMBER. Granting the Free pool to a workspace nobody has put on Free
 * would be the silent default 0131 exists to refuse, arriving one layer later.
 *
 * IDEMPOTENT BY CONSTRAINT, not by a check this function performs: the partial
 * unique index `credit_ledger_one_account_grant_idx (0408)` is what makes a second
 * grant impossible, so a cron that fires twice or a retry after a timeout
 * cannot double-fund anybody even if two of them run at the same instant.
 */
export async function grantMonthlyCredits(
  db: CreditStore,
  workspaceId: string,
  period: string,
): Promise<GrantResult> {
  assertPeriod(period);
  // 0255: the refill grants by the tier WITHOUT plan trials — a trial's credits
  // are its own promo row (R11 C1); a comp or sandbox override does refill.
  // 0268: a Scale account is granted its STEP's credits; the step rides only with a stored Scale plan.
  const { creditPlan: plan, visits } = await getWorkspacePlan(db, workspaceId);
  const entitlements = planEntitlements(plan, hasStep(plan) ? visits : null);
  if (plan === null || entitlements === null) {
    // A workspace that does not exist reads the same way — in both cases
    // nobody has said which tier it is on, and neither gets a number.
    const exists = await db.query<{ id: string }>('SELECT id FROM workspaces WHERE id = $1', [
      workspaceId,
    ]);
    return {
      granted: false,
      reason: exists.length === 0 ? 'unknown_workspace' : 'no_plan',
      balance: await creditBalance(db, workspaceId),
    };
  }

  await expireUnspentGrant(db, workspaceId, period);
  const posted = await post(db, {
    workspaceId,
    entryType: 'grant',
    amount: entitlements.creditsPerMonth,
    action: 'monthly-grant',
    actorUserId: null,
    period,
    // The unique index is the guard; a conflict is a no-op rather than a 23505
    // the caller has to interpret.
    // 0245: a grant belongs to the ACCOUNT (workspace_id NULL), once a month.
    // 0408: that index is now on account_grant. No conflict target, so this works
    // on either side of the migration; the only unique index an account grant can hit is that one.
    accountLevel: true,
    onConflict: '',
  });
  if (posted === null) {
    // Pricing fix (b), 2026-10-16: the plan rose since this month's grant (granted on Free, moved to
    // Scale) — top it up to the new plan's monthly amount, once. A fall takes nothing back.
    await topUpPlanRise(db, workspaceId, period, entitlements.creditsPerMonth);
    return { granted: false, reason: 'already_granted', balance: await creditBalance(db, workspaceId) };
  }
  return { granted: true, plan, credits: entitlements.creditsPerMonth, balance: posted };
}

/**
 * Pricing fix (b), 2026-10-16: what this month's plan credits came to (the grant, and any rise
 * already topped up) short of the plan's amount now, posted as a promo that expires with the month,
 * action 'plan-change-grant'. Idempotent: a second run finds nothing short.
 */
async function topUpPlanRise(db: MemberStore, workspaceId: string, period: string, monthly: number): Promise<void> {
  await db.query(
    `INSERT INTO credit_ledger
            (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after, expires_at, reason)
     SELECT acct.id, NULL, 'promo', $3::bigint - had.n, 'plan-change-grant', NULL, $2::text, ledger.total + ($3::bigint - had.n),
            (($2::text || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'UTC', 'Plan changed this month'
       FROM (SELECT billing_account_id AS id FROM workspaces WHERE id = $1::uuid) acct,
            LATERAL (SELECT coalesce(sum(amount), 0)::bigint AS total FROM credit_ledger WHERE billing_account_id = acct.id) ledger,
            LATERAL (SELECT coalesce(sum(amount), 0)::bigint AS n FROM credit_ledger
                      WHERE billing_account_id = acct.id AND period = $2::text
                        AND (entry_type = 'grant' OR (entry_type = 'promo' AND action = 'plan-change-grant'))) had
      WHERE had.n < $3::bigint`,
    [workspaceId, period, monthly],
  );
}

/**
 * 0248 — MONTHLY CREDITS DO NOT ROLL OVER; 0254 — EVERY GRANT EXPIRES ON ITS
 * OWN DATE, APPLIED HERE. Before `period`'s grant lands, every credit whose
 * effective expiry is at or before the start of `period` (UTC) expires: the
 * previous months' grants, and any promo whose `expires_at` has passed. What
 * is left of each is read from `cvl_credit_buckets`, which charges every debit
 * soonest-expiring first and top-ups last, so bought credits and promos that
 * have not reached their date are kept. Never early (the reset runs after the
 * month starts); at most one reset late (a date inside a month waits for the
 * next one). A negative balance leaves nothing to expire, so an overdraft is
 * paid down by the new grant rather than forgiven.
 *
 * Runs on EVERY refill, not only beside a new grant (pricing fix (a), 2026-10-16:
 * the Oct 1 refill predated 0248 and September stayed spendable); the unique
 * index on (account, period) for 'expire' keeps it to one row a month.
 * ponytail: no account lock here (the Stripe caller is already inside a
 * transaction, and this driver cannot nest one); a spend racing the refill at
 * 00:00 UTC can leave the expiry stale by that one spend.
 */
async function expireUnspentGrant(db: MemberStore, workspaceId: string, period: string): Promise<void> {
  await db.query(
    `INSERT INTO credit_ledger
            (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after)
     SELECT acct.id, NULL, 'expire', -gone.n, 'monthly-reset', NULL, $2::text, ledger.total - gone.n
       FROM (SELECT billing_account_id AS id FROM workspaces WHERE id = $1::uuid) acct,
            LATERAL (SELECT coalesce(sum(amount), 0)::bigint AS total
                       FROM credit_ledger WHERE billing_account_id = acct.id) ledger,
            LATERAL (SELECT coalesce(sum(b.remaining), 0)::bigint AS n
                       FROM cvl_credit_buckets(acct.id) b
                      WHERE b.expires_at <= (($2::text || '-01')::date)::timestamp AT TIME ZONE 'UTC') gone
      WHERE gone.n > 0
     ON CONFLICT (billing_account_id, period) WHERE entry_type = 'expire' DO NOTHING`,
    [workspaceId, period],
  );
}

export interface SpendInput {
  workspaceId: string;
  /** The product's own vocabulary — 'site-audit', 'deep-analysis'. Not a sentence. */
  action: string;
  /** A POSITIVE magnitude. The sign is this module's business, not the caller's. */
  credits: number;
  period: string;
  /** Who pressed. NULL only when the platform did it, which for a spend is rare. */
  actorUserId?: string | null;
}

export type SpendResult =
  | { ok: true; spent: number; balance: number }
  | { ok: false; reason: 'unknown_workspace' };

/**
 * TAKE CREDITS FOR ONE PRESS. CREDITS NEVER BLOCK (CVL-448, owner decision
 * 2026-10-22): the ledger is a hidden cost meter, so a spend always posts and
 * the balance may go below zero. The only refusal is a workspace with no
 * billing account, which has no pool to write to.
 *
 * WHAT STILL NEEDS GUARDING is `balance_after`: it must be the running sum
 * including this row, so two presses arriving together must not both read the
 * same total. Two parts:
 *
 *  1. THE READ AND THE WRITE ARE ONE STATEMENT. The INSERT's own subquery
 *     re-reads `sum(amount)`, so there is no window between reading and posting.
 *  2. THE ACCOUNT ROW IS LOCKED FIRST. `SELECT … FOR UPDATE` inside the
 *     transaction serialises every credit write for that ONE account. Part 1
 *     alone is not sufficient on real Postgres: two connections under READ
 *     COMMITTED can take the same snapshot inside one statement each, see the
 *     same sum and both write the same `balance_after`. The lock is per
 *     account, so two tenants never wait on each other.
 *
 * MEASURED VS REASONED: pglite runs one connection, so part 2 is reasoned from
 * Postgres' isolation rules rather than measured.
 *
 * CALL IT WITH A TOP-LEVEL DRIVER. It opens a transaction, and
 * `PgClientDriver` refuses nested ones by design.
 */
export async function spendCredits(db: CreditStore, input: SpendInput): Promise<SpendResult> {
  assertPeriod(input.period);
  if (!Number.isInteger(input.credits) || input.credits <= 0) {
    throw new Error(`credit ledger: a spend must be a positive whole number of credits`);
  }

  return db.transaction(async (tx) => {
    const locked = await tx.query<{ id: string }>(
      // 0245: the pool is the ACCOUNT's, so its row is the lock — two sites of
      // one account must not spend the same credits at once.
      'SELECT a.id FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id WHERE w.id = $1 FOR UPDATE OF a',
      [input.workspaceId],
    );
    if (locked.length === 0) return { ok: false, reason: 'unknown_workspace' } as const;

    const rows = await tx.query<{ balance_after: string }>(
      // EVERY PARAMETER IS CAST. `$2` appears twice — as the `amount` column
      // (bigint), and inside `ledger.total + $2`, where `sum(bigint)` is
      // numeric. Without the casts Postgres deduces two different types for
      // one placeholder and refuses to plan the statement at all
      // ("inconsistent types deduced for parameter $2"). Naming the type is
      // also the only way the arithmetic stays integral: a numeric balance
      // would round by numeric rules.
      `INSERT INTO credit_ledger
              (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after)
       SELECT acct.id, $1::uuid, 'spend', $2::bigint, $3::text, $4::uuid, $5::text, ledger.total + $2::bigint
         FROM (SELECT billing_account_id AS id FROM workspaces WHERE id = $1::uuid) acct,
              LATERAL (SELECT coalesce(sum(amount), 0)::bigint AS total
                         FROM credit_ledger WHERE billing_account_id = acct.id) ledger
       RETURNING balance_after::text AS balance_after`,
      [input.workspaceId, -input.credits, input.action, input.actorUserId ?? null, input.period],
    );

    // The account row was locked above, so the INSERT … SELECT always finds it and posts one row.
    return { ok: true, spent: input.credits, balance: Number(rows[0]!.balance_after) } as const;
  });
}

export interface TopUpInput {
  workspaceId: string;
  period: string;
  /** Whole packs. §9 sells credits in packs, not in credits. */
  packs: number;
  actorUserId?: string | null;
  /**
   * What the receipt says happened. Defaults to `credit-topup`, a person buying credits; `auto-topup`
   * stays in the type only because rows from before auto top-up was removed (CVL-388 S30) carry it.
   */
  action?: 'auto-topup' | 'credit-topup';
}

export interface TopUpResult {
  packs: number;
  credits: number;
  usd: number;
  balance: number;
}

/**
 * Post a top-up that has ALREADY been paid for.
 *
 * WHAT PAYS FOR ONE, AS OF 2026-08-27. The owner supplied a Stripe TEST account
 * and reversed D2 that day, so a completed Checkout session now reaches
 * `apps/connect-server/lib/stripe-webhook.ts`, which posts the packs it paid
 * for. Nothing charges a card by itself: auto top-up was removed (CVL-388 S30).
 *
 * CALL IT WITH A TOP-LEVEL DRIVER — it opens a transaction, and
 * `PgClientDriver` refuses nested ones by design. Inside an existing
 * transaction, call `recordTopUpIn` with the `tx` instead; the webhook does,
 * because its ledger rows and its delivery marker have to commit together or
 * not at all.
 */
export async function recordTopUp(db: CreditStore, input: TopUpInput): Promise<TopUpResult> {
  return db.transaction((tx) => recordTopUpIn(tx, input));
}

/**
 * The same top-up, posted inside a transaction the CALLER opened.
 *
 * This exists because the Stripe webhook must write the packs and its
 * once-only delivery marker in one transaction: two transactions could commit
 * the credits and lose the marker, and the next retry would then grant a second
 * time. Splitting the seam here rather than duplicating the pack loop keeps ONE
 * place that knows a pack is a row.
 */
export async function recordTopUpIn(tx: CreditStore, input: TopUpInput): Promise<TopUpResult> {
  assertPeriod(input.period);
  if (!Number.isInteger(input.packs) || input.packs <= 0) {
    throw new Error('credit ledger: a top-up is a whole number of packs');
  }
  const credits = input.packs * TOPUP_CREDITS_PER_PACK;

  /**
   * ONE ROW PER PACK, and the first draft of this got it wrong in a way worth
   * recording: it posted a single row for N packs while `creditPeriodTotals`
   * counted ROWS times $5, so two packs read as $5 and the owner's monthly cap
   * would have allowed twice what they set. The test caught it.
   *
   * The fix could have been to divide credits by the pack size instead. One
   * row per pack is better: a pack is the unit §9 actually sells ("$5 per
   * 5,000 credits"), so the receipt list shows what was bought rather than a
   * total to be re-derived, and the dollars stay correct forever — dividing
   * would re-price every historical purchase the day a constant changes.
   */
  let balance: number | null = null;
  for (let i = 0; i < input.packs; i += 1) {
    balance = await post(tx, {
      workspaceId: input.workspaceId,
      entryType: 'topup',
      amount: TOPUP_CREDITS_PER_PACK,
      action: input.action ?? 'credit-topup',
      actorUserId: input.actorUserId ?? null,
      period: input.period,
      accountLevel: true,
    });
  }
  if (balance === null) {
    throw new Error('credit ledger: the top-up did not post');
  }
  return { packs: input.packs, credits, usd: input.packs * TOPUP_USD_PER_PACK, balance };
}

/**
 * The one INSERT for entries that ADD credits.
 *
 * `balance_after` is computed by the statement, never by the caller — there is
 * no parameter to pass a wrong balance in through. Returns the new balance, or
 * `null` when an ON CONFLICT clause suppressed the write.
 */
async function post(
  db: CreditStore,
  entry: {
    workspaceId: string;
    entryType: 'grant' | 'topup';
    amount: number;
    action: string;
    actorUserId: string | null;
    period: string;
    /** 0245: true = the row is the account's (grant, top-up), so workspace_id is NULL. */
    accountLevel?: boolean;
    onConflict?: string;
  },
): Promise<number | null> {
  const conflict = entry.onConflict === undefined ? '' : `ON CONFLICT ${entry.onConflict} DO NOTHING`;
  const rows = await db.query<{ balance_after: string }>(
    // Casts for the same reason as `spendCredits` — see the note there.
    `INSERT INTO credit_ledger
            (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after)
     SELECT acct.id, CASE WHEN $7::boolean THEN NULL ELSE $1::uuid END, $2::text, $3::bigint, $4::text, $5::uuid, $6::text,
            ledger.total + $3::bigint
       FROM (SELECT billing_account_id AS id FROM workspaces WHERE id = $1::uuid) acct,
            LATERAL (SELECT coalesce(sum(amount), 0)::bigint AS total
                       FROM credit_ledger WHERE billing_account_id = acct.id) ledger
     ${conflict}
     RETURNING balance_after::text AS balance_after`,
    [entry.workspaceId, entry.entryType, entry.amount, entry.action, entry.actorUserId, entry.period, entry.accountLevel === true],
  );
  const posted = rows[0];
  return posted === undefined ? null : Number(posted.balance_after);
}

/* ------------------------------------------------------------------------- *
 * What the Billing room reads
 * ------------------------------------------------------------------------- */

export interface BillingSummary {
  workspaceId: string;
  /** The EFFECTIVE tier (0255: the higher of paid tier and live override).
   *  NULL = nobody has said which tier this is. NOT "Free". */
  plan: PlanId | null;
  /** The paid tier on file (billing_accounts.plan), which Stripe sold. */
  paidPlan: PlanId | null;
  /** 0255: a tier given without Stripe — a comp, a plan trial, a sandbox checkout. */
  override: PlanOverride | null;
  planAssigned: boolean;
  /** NULL whenever `plan` is. Never a guessed tier. */
  entitlements: PlanEntitlements | null;
  /** month | year from the Stripe subscription (0149), or null when there is no paid one on file. */
  interval: PlanInterval | null;
  /** The billing month, in the workspace's own zone. */
  period: string;
  /** Which zone that month was drawn in, and whether anyone told us (D21). */
  timezone: { zone: string; captured: boolean };
  /**
   * Whether ANY receipt exists for this workspace. The difference between a
   * balance of zero and a balance nobody has ever recorded — one says the pool
   * is spent, the other says there is no pool. A surface that renders them the
   * same makes the more alarming claim.
   */
  hasLedger: boolean;
  /** sum(amount). All-time, because a pool is a balance and not a budget. */
  balance: number;
  /** Whether the monthly refill has actually landed for `period`. */
  grantedThisPeriodExists: boolean;
  grantedThisPeriod: number;
  toppedUpThisPeriod: number;
  /** Positive: a meter says "used 250". */
  spentThisPeriod: number;
}

/**
 * WHAT A PRICE COSTS, WITHOUT SAYING WHAT ANYBODY HAS LEFT.
 *
 * §11.3's tier table and §9's prices are published on the marketing site,
 * verbatim, to anyone with a browser. A BALANCE is not. Splitting them into two
 * reads is what lets a read-only member see the figure on a button they can see
 * the button for, without being shown the owner's money — and it is a split by
 * SHAPE rather than by a renderer remembering to leave a field out.
 */
/**
 * The tier a workspace is on, for the PUBLISHED price list and nothing else.
 *
 * A thin wrapper on `getWorkspacePlan` with a name that says what it is for.
 * The price route must not be able to reach a balance, and the cheapest way to
 * guarantee that is to hand it a function that cannot return one.
 */
export async function getWorkspacePlanForPrices(
  db: MemberStore,
  workspaceId: string,
): Promise<PlanEntitlements | null> {
  return (await getWorkspacePlan(db, workspaceId)).entitlements;
}

/**
 * ONE READ for the meter: the tier on file, the balance, the month's movements
 * and the owner's top-up ceiling.
 *
 * IT IS THE DOMAIN OBJECT, NOT THE WIRE. The published price list and the
 * §11.3 tier table are NOT here — they are constants in `plans.ts` and the
 * route shapes them (`apps/connect-server/lib/billing-payload.ts`). Carrying a
 * second copy of the same numbers in a second shape is how two surfaces come to
 * disagree about a price, which is the exact failure §11.3's "one vocabulary,
 * verbatim on every surface" exists to prevent.
 *
 * IT CARRIES NO COPY. Not one sentence. §9 puts three claims on that screen —
 * measurement never stops, at the cap the AI waits, the pool is deliberate
 * abundance — and all three are the room's words, not the ledger's.
 */
export async function billingSummary(
  db: MemberStore,
  workspaceId: string,
  opts?: { now?: Date },
): Promise<BillingSummary> {
  const plan = await getWorkspacePlan(db, workspaceId);
  // 0245: the pool is the account's, and an account spans zones — UTC months.
  const tz = { effective: 'UTC', captured: true };
  const period = billingPeriod(opts?.now ?? new Date(), tz.effective);
  const [balance, totals, hasLedger, grantRows] = await Promise.all([
    creditBalance(db, workspaceId),
    creditPeriodTotals(db, workspaceId, period),
    hasCreditLedger(db, workspaceId),
    db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM credit_ledger
        WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND period = $2 AND entry_type = 'grant'`,
      [workspaceId, period],
    ),
  ]);

  return {
    workspaceId,
    plan: plan.effective,
    paidPlan: plan.stored,
    override: plan.override,
    planAssigned: plan.assigned,
    entitlements: plan.entitlements,
    interval: plan.interval,
    period,
    timezone: { zone: tz.effective, captured: tz.captured },
    hasLedger,
    balance,
    grantedThisPeriodExists: Number(grantRows[0]?.n ?? 0) > 0,
    grantedThisPeriod: totals.granted,
    toppedUpThisPeriod: totals.toppedUp,
    spentThisPeriod: totals.spent,
  };
}
