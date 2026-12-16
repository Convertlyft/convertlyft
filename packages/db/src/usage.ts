import { billingSummary } from './credit-ledger';
import { limitStep, type LimitStepKey } from './daily-limit';
import type { MemberStore } from './members';
import { operatorCostCap, spendBlock, type SpendBlock } from './operator-budget';
import { PAID_PLANS_OPEN } from './paid-plans';
import { CREDITS_PER_VENDOR_USD } from './plans';
import {
  accountUsageMonth, onExtraVisits, previousMonth, refreshAccountUsage, usageMeters, utcMonth as monthStart,
  type Meter, type ReplayPolicy,
} from './usage-counters';
import { getWorkspacePlan } from './workspace-plan';
import { publicLedgerAction } from './public-names';
import { accountAllowances, type Allowances } from './allowances';
import { readUpgrade, type UpgradeFacts } from './upgrade-target';

/** 0245's own rule, `cvl_credits_for_usd` = ceil(usd * 3000), on a float-safe product. */
export const creditsFor = (usd: number) => Math.ceil(Number((usd * CREDITS_PER_VENDOR_USD).toFixed(6)));

/**
 * AGENT SURFACE S11 — USAGE AND BUDGET, ON REQUEST (D17 amended, D25/P13, D31).
 *
 * One read behind `cvl_usage`, its REST twin and the in-app usage panel, so the
 * three cannot disagree. EVERY FIGURE IS READ, NONE IS COMPUTED HERE: the credit
 * pool is 0245's billing account (`billingSummary`, the Billing room's own read),
 * the daily limit is the one the paid paths already enforce
 * (`operatorCostCap` + `cvl_spend_block`) — shown as a share and a state, never
 * in dollars (owner 2026-10-09: customers see credits only), and the answer counts are the rows the
 * doors write after each answer (`recordToolUsage`, 0247). Nothing here sets a
 * price or changes a billing rule.
 *
 * THE CREDIT BLOCK IS THE OWNER'S. §7.2 puts the balance on the owner side
 * (`/connect/billing` is owner-only, billing-authz.test.ts), so the caller says
 * whether the seat asking may see it; when it may not, `credits` is null and a
 * sentence says why — never a zero.
 */

/** The UTC day and month every figure here is drawn in (0245: the pool's months are UTC). */
const utcDay = (now: Date) => now.toISOString().slice(0, 10);
const utcMonth = (now: Date) => now.toISOString().slice(0, 7);
const nextUtcMidnight = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();

/**
 * One answer a door gave, added to the day's row. Never throws: a usage row that
 * could not be written must not turn a delivered answer into an error.
 */
export async function recordToolUsage(db: MemberStore, workspaceId: string, tool: string, tokens: number): Promise<void> {
  if (!workspaceId || !tool) return;
  const n = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0;
  try {
    await db.query(
      `insert into api_tool_usage (workspace_id, day, tool, calls, tokens)
       values ($1, (now() at time zone 'UTC')::date, $2, 1, $3)
       on conflict (workspace_id, day, tool)
       do update set calls = api_tool_usage.calls + 1, tokens = api_tool_usage.tokens + excluded.tokens`,
      [workspaceId, tool.slice(0, 64), n],
    );
  } catch (error) {
    console.error('[usage] could not record a tool answer:', (error as Error).message);
  }
}

export interface UsageCredits {
  plan: string | null;
  /** All-time balance of the account's pool. */
  balance: number;
  granted_this_month: number;
  topped_up_this_month: number;
  spent_this_month: number;
  /** This month's spend by what spent it (the ledger's own `action`), largest first. */
  spent_by_action: Array<{ action: string; credits: number }>;
}

export interface Usage {
  evidence: 'measured';
  as_of: string;
  month: string;
  /**
   * Today's paid search data and model work for this site, against its daily
   * limit — as a share and a state, never in dollars (owner 2026-10-09: the
   * customer sees credits only; dollar metering stays internal).
   */
  daily_limit: {
    /** CVL-446 #7: the ROUNDED share of today's limit used, one of 0, 5, 10, 25, 50, 75, 90, 100 (daily-limit.ts). */
    used_percent: number;
    used_step: LimitStepKey;
    used_words: string;
    near_limit: boolean;
    /** Backlog #113's credit figures. CVL-446 #7 (owner decision 2026-10-22, every plan): always null now. */
    limit_credits: number | null;
    used_credits: number | null;
    /**
     * null = paid work may start. `site_limit` = today's limit for this site is
     * used; `suspended` = Convertlyft suspended the account; `platform` = paid
     * work is paused everywhere today. Credits never pause work (CVL-448).
     */
    paused: 'site_limit' | SpendBlock | null;
    resets_at: string;
  };
  research: { stored_answers: number; bought_this_month: number };
  /** MCP usability S9: today's paid calls for this site, newest first (at most 20), each with what it drew. */
  paid_today: Array<{ at: string; what: string; credits: number | null }>;
  /**
   * 0267 — the three meters for the account this site belongs to, this UTC
   * month: visits, crawled pages, replays, each against its plan quota (null
   * = no quota on this tier) with the 80% / 100% / 2x state, and the replay
   * policy the tracker and the replay door are applying. Counted across
   * every site of the account. `as_of` is when the month was last counted.
   * An account with no plan on file is counted with no quotas. Null only for
   * a site with no billing account.
   */
  meters: {
    month: string;
    as_of: string;
    /** false while paid plans are closed: counted and shown, nothing limited. */
    enforced: boolean;
    visits: Meter;
    pages: Meter;
    replays: Meter & { policy: ReplayPolicy };
  } | null;
  credits: UsageCredits | null;
  credits_note?: string;
  tool_answers: {
    today: { calls: number; tokens: number };
    this_month: { calls: number; tokens: number };
    by_tool: Array<{ tool: string; calls: number; tokens: number }>;
    tokens_note: string;
  };
}

export const CREDITS_OWNER_ONLY =
  'The credit balance is shown to the account owner, or a seat with the billing right, only.';

export const TOKENS_NOTE =
  'tokens is an estimate of each answer’s size (about 4 characters a token), counted when the answer was sent. It is not a charge.';

const BY_TOOL_LIMIT = 30;

export async function readUsage(
  db: MemberStore,
  workspaceId: string,
  opts: { credits: boolean; now?: Date },
): Promise<Usage> {
  const now = opts.now ?? new Date();
  const day = utcDay(now);
  const month = utcMonth(now);
  const monthStart = `${month}-01`;

  const [spentRows, cap, paused, research, answers, byTool] = await Promise.all([
    // 0276: today's spend for this site in its own zone, off the vendor ledger
    // (greatest of operator_runs and vendor_calls) — the panel used to sum
    // operator_runs alone and missed everything only the ledger records.
    db.query<{ spend: string; resets_at: string | Date }>(
      `select cvl_site_day_spend($1)::text as spend,
              (((now() at time zone t.tz)::date + 1)::timestamp at time zone t.tz) as resets_at
         from (select coalesce(nullif(trim(timezone), ''), 'UTC') as tz from workspaces where id = $1) t`,
      [workspaceId],
    ),
    operatorCostCap(db as never, workspaceId),
    spendBlock(db, workspaceId),
    db.query<{ stored: string; bought: string }>(
      `select count(*)::text as stored,
              count(*) filter (where fetched_at >= $2::date)::text as bought
         from seo_research_results where workspace_id = $1`,
      [workspaceId, monthStart],
    ),
    db.query<{ today_calls: string; today_tokens: string; month_calls: string; month_tokens: string }>(
      `select coalesce(sum(calls) filter (where day = $2::date), 0)::text as today_calls,
              coalesce(sum(tokens) filter (where day = $2::date), 0)::text as today_tokens,
              coalesce(sum(calls), 0)::text as month_calls,
              coalesce(sum(tokens), 0)::text as month_tokens
         from api_tool_usage where workspace_id = $1 and day >= $3::date`,
      [workspaceId, day, monthStart],
    ),
    db.query<{ tool: string; calls: string; tokens: string }>(
      `select tool, sum(calls)::text as calls, sum(tokens)::text as tokens
         from api_tool_usage where workspace_id = $1 and day >= $2::date
        group by tool order by sum(tokens) desc, tool limit ${BY_TOOL_LIMIT}`,
      [workspaceId, monthStart],
    ),
  ]);

  let credits: UsageCredits | null = null;
  if (opts.credits) {
    const summary = await billingSummary(db, workspaceId, { now });
    const actions = await db.query<{ action: string | null; credits: string }>(
      `select action, (-sum(amount))::text as credits from credit_ledger
        where billing_account_id = (select billing_account_id from workspaces where id = $1)
          and workspace_id = $1 and period = $2 and entry_type in ('spend', 'refund')
        group by action having sum(amount) < 0 order by sum(amount) asc, action`,
      [workspaceId, summary.period],
    );
    credits = {
      plan: summary.plan,
      balance: summary.balance,
      granted_this_month: summary.grantedThisPeriod,
      topped_up_this_month: summary.toppedUpThisPeriod,
      spent_this_month: summary.spentThisPeriod,
      spent_by_action: actions.map((r) => ({ action: publicLedgerAction(r.action ?? 'unnamed'), credits: Number(r.credits) })),
    };
  }

  // S9 (#872): the day's calls the account pays for, so a developer can see what each one drew (credits = 0245's rule).
  // CVL-388 S2: what Convertlyft absorbs (Check now, a brief's calls before WORD) is not the account's to pay.
  const paid = await db.query<{ at: string | Date; feature: string; cost: string }>(
    `select created_at as at, feature, cost_usd::text as cost from vendor_calls
      where workspace_id = $1 and created_at >= $2::date and cost_usd > 0 and billed_to = 'account'
      order by created_at desc limit 20`,
    [workspaceId, day],
  );
  const a = answers[0];
  const r = research[0];
  const spent = Number(spentRows[0]?.spend ?? 0);
  const meters = await readAccountMeters(db, workspaceId, now);
  return {
    evidence: 'measured',
    as_of: now.toISOString(),
    month,
    daily_limit: {
      // CVL-446 #7: rounded, never the exact share or any credit figure (reads before and after a call would give it).
      ...limitStep(spent, cap.capUsd, { paused: paused ?? (spent >= cap.capUsd ? 'site_limit' : null) }),
      limit_credits: null,
      used_credits: null,
      paused: paused ?? (spent >= cap.capUsd ? 'site_limit' : null),
      // 0276: the day is the site's own (D21), so the reset is its next midnight; UTC only for a site we cannot find.
      resets_at: spentRows[0]?.resets_at ? new Date(spentRows[0].resets_at).toISOString() : nextUtcMidnight(now),
    },
    research: {
      stored_answers: Number(r?.stored ?? 0),
      bought_this_month: Number(r?.bought ?? 0),
    },
    // CVL-446 #7: what and when, never what each drew (two calls' figures would give the limit).
    paid_today: paid.map((p) => ({ at: new Date(p.at).toISOString(), what: p.feature.replace(/^run:/, ''), credits: null })),
    meters,
    credits,
    ...(credits === null ? { credits_note: CREDITS_OWNER_ONLY } : {}),
    tool_answers: {
      today: { calls: Number(a?.today_calls ?? 0), tokens: Number(a?.today_tokens ?? 0) },
      this_month: { calls: Number(a?.month_calls ?? 0), tokens: Number(a?.month_tokens ?? 0) },
      by_tool: byTool.map((t) => ({ tool: t.tool, calls: Number(t.calls), tokens: Number(t.tokens) })),
      tokens_note: TOKENS_NOTE,
    },
  };
}

/** A stored month older than this is recounted on the read — an owner who just crawled forty pages
 *  sees them within minutes; the daily job keeps the rows fresh for the tracker and the replay door. */
const METERS_STALE_MS = 5 * 60 * 1000;

/** The month's three meters for the account this site belongs to — the usage read's and the plan page's (billing-page.ts). */
export async function readAccountMeters(
  db: MemberStore,
  workspaceId: string,
  now: Date,
  /** Tests pass the flag; production reads the one switch (paid-plans.ts). */
  opts: { enforce?: boolean; env?: Record<string, string | undefined> } = {},
): Promise<Usage['meters']> {
  const enforce = opts.enforce ?? PAID_PLANS_OPEN;
  const plan = await getWorkspacePlan(db, workspaceId);
  const [acct] = await db.query<{ id: string | null }>('select billing_account_id::text as id from workspaces where id = $1', [workspaceId]);
  if (!acct?.id) return null;
  const month = monthStart(now);
  // `refreshAccountUsage` and `accountUsageMonth` need only `query`, which is all a MemberStore has.
  const counters = db as unknown as Parameters<typeof refreshAccountUsage>[0];
  let current = await accountUsageMonth(counters, acct.id, month);
  if (!current || now.getTime() - new Date(current.computed_at).getTime() > METERS_STALE_MS) {
    current = await refreshAccountUsage(counters, acct.id, month);
  }
  const previous = await accountUsageMonth(counters, acct.id, previousMonth(month));
  // V4: this site's recording under PRICING_V2 (the same check as pricing-v2.ts pricingV2On).
  const v2 = { on: (opts.env ?? globalThis.process?.env)?.CVL_PRICING_V2 === '1', workspaceId, siteVisits: current.site_visits ?? {} };
  const input = { plan: plan.entitlements, usage: current, prevMonthVisits: previous?.visits ?? 0, enforce, v2 };
  let m = usageMeters(input);
  // Owner Q74: the panel says what the replay door does (usage-counters.ts replayAdmission), read only when it would pause.
  if (m.replays.policy.state === 'paused' && (await onExtraVisits(counters, workspaceId))) m = usageMeters({ ...input, extraVisits: true });
  return { month, as_of: current.computed_at, enforced: enforce, visits: m.visits, pages: m.pages, replays: m.replays };
}

/**
 * CVL-446 #17 (own SEO run 2026-10-22: "keywords 250" read as research): what each allowance counts, as
 * cvl_account_allowances (0404) counts it, and that research has none. Words only, never a credit figure.
 */
export const ALLOWANCE_MEANINGS = {
  page_plans: 'SEO content briefs made this month (Ready), across every site on the account; a brief still being made holds its place too. Resets on the 1st.',
  keywords: 'Searches tracked in rank tracking at once, summed over every market of every site on the account; untracking one frees its place. Starting new searches is also capped each month at the same number (resets on the 1st): every search started this month counts, even one untracked since, and the same search tracked again in the month counts once. cadence is how often they are checked.',
  competitors: 'Competitors in use right now (pinned, or picked by the chain), across every site on the account.',
  granted: 'Extra from a support grant in force now, already included in limit.',
  research: 'Research tools (keyword ideas and metrics, results pages, domain and backlink reads) have no allowance: they run inside today’s limit for paid search data, shown rounded as daily_limit.used_step and used_percent (one of 0, 5, 10, 25, 50, 75, 90, 100; never exact, on purpose).',
} as const;

/**
 * PRICING V2 (V2): what the usage panel and the machine doors (cvl_usage, /connect/usage) show.
 * There is no credit block; the month's named allowances (used / left, refilled on the 1st) take its place.
 *
 * Owner Q9, and CVL-448 (a) switch or not (credits are a hidden cost meter): no figure is in credits.
 * Today's limit is its share only, today's paid calls say what they were and when (not what each drew),
 * and the credit block and its sentence go. `opts.credits` is the seat's billing right: it decides the
 * upgrade link, nothing else.
 */
export type ShownUsage = Omit<Usage, 'daily_limit' | 'paid_today' | 'credits' | 'credits_note'> & {
  daily_limit: Omit<Usage['daily_limit'], 'limit_credits' | 'used_credits'>;
  paid_today: Array<{ at: string; what: string }>;
  allowances: Allowances | null;
} & UpgradeFacts;

export async function readShownUsage(
  db: MemberStore,
  workspaceId: string,
  opts: { credits: boolean; now?: Date },
): Promise<ShownUsage> {
  const usage = await readUsage(db, workspaceId, { ...opts, credits: false });
  // Launch leak 1 (Q9): no credit field or note reaches an owner. The day's limit stays as a share.
  const { credits: _c, credits_note: _note, paid_today, ...rest } = usage as Usage & { credits_note?: string };
  const { limit_credits: _l, used_credits: _u, ...day } = usage.daily_limit as Usage['daily_limit'] & { limit_credits?: number; used_credits?: number };
  return {
    ...rest,
    daily_limit: day as never,
    // S9 (#872): what today's paid calls were and when, never what each drew.
    paid_today: paid_today.map(({ at, what }) => ({ at, what })),
    allowances: await accountAllowances(db as never, workspaceId),
    allowance_meanings: ALLOWANCE_MEANINGS,
    // CVL-388 S38: what the upgrade prompts need (plan, next step, where Upgrade goes); the seat's billing right decides the link.
    ...(await readUpgrade(db, workspaceId, { billing: opts.credits })),
  } as never;
}
