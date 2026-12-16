import { clientStore } from './admin-credits.mjs';
import { audit, inTransaction } from './admin-store.mjs';

/**
 * Admin module A4 — tab 11, Pricing (decisions §6.1, Q6, Q7, R7–R9, R15, D).
 *
 * The record logic is packages/db/src/{price-book,price-book-admin,price-book-notices}.ts
 * and the Stripe schedule calls are apps/connect-server/lib/stripe-schedule.ts,
 * vendored to staging/vendor/ by scripts/build-staging.mjs. This file runs
 * them as cvl_admin with the audit row in the same transaction.
 *
 * GUARDS: every write needs the tick and is audited. Publish needs the tick,
 * an impact preview whose hash it repeats, and a TOTP step-up (the pending
 * action is held server-side, so what runs is what was previewed). The Stripe
 * schedules are made after the publish commits: an intent row, the call with
 * the move id as its idempotency key, an outcome row. Sandbox only — stripeEnv
 * refuses a live key. PAID_PLANS_OPEN and the Stripe mode are shown, never set.
 */

let libsOverride = null;
let runtimeOverride = null;
let libs = null;
let runtime = null;

/** Test seam: { priceBook, priceBookAdmin, priceBookNotices } source modules; null restores. */
export function setPricingLibsForTesting(injected) {
  libsOverride = injected;
}
/** Test seam: { PAID_PLANS_OPEN, stripeEnv, getSubscription, scheduleDowngrade, fetchImpl? }; null restores. */
export function setPricingRuntimeForTesting(injected) {
  runtimeOverride = injected;
}

export async function pricingLibs() {
  if (libsOverride) return libsOverride;
  if (!libs) {
    const [priceBook, priceBookAdmin, priceBookNotices] = await Promise.all([
      import('../../vendor/db/price-book.mjs'),
      import('../../vendor/db/price-book-admin.mjs'),
      import('../../vendor/db/price-book-notices.mjs'),
    ]);
    libs = { priceBook, priceBookAdmin, priceBookNotices };
  }
  return libs;
}

async function pricingRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!runtime) {
    const [early, env, schedule] = await Promise.all([
      import('../../vendor/connect/lib/early-access.mjs'),
      import('../../vendor/connect/lib/stripe-env.mjs'),
      import('../../vendor/connect/lib/stripe-subscription.mjs'),
    ]);
    runtime = {
      PAID_PLANS_OPEN: early.PAID_PLANS_OPEN,
      stripeEnv: env.stripeEnv,
      testKeyInProduction: env.testKeyInProduction,
      getSubscription: schedule.getSubscription,
      scheduleDowngrade: schedule.scheduleDowngrade,
    };
  }
  return runtime;
}

/** The Stripe side as a fact, never a secret: live, sandbox, a refused live key, or a test key in production. */
function stripeStatus(rt) {
  try {
    // CVL-400 row 28: a sandbox key in production (paid plans open) switches payments off — said as itself.
    if (rt.testKeyInProduction?.(process.env, rt.PAID_PLANS_OPEN)) return { mode: 'test_key_in_production', test_key: true, webhook_secret: false };
    const s = rt.stripeEnv(process.env);
    if (s?.secretKey.startsWith('sk_live_')) return { mode: 'live', test_key: false, webhook_secret: Boolean(s.webhookSecret) };
    return { mode: 'sandbox_only', test_key: s !== null, webhook_secret: Boolean(s?.webhookSecret) };
  } catch {
    // stripeEnv throws on a live key only while paid plans are closed.
    return { mode: 'live_key_refused', test_key: false, webhook_secret: false };
  }
}

/**
 * CVL-400 row 11 (0447): the account's one-change marker, claimed for a price move only when free
 * (connect-server/lib/plan-change-marker.ts holds the full rules). Returns the claim time, null when
 * another change holds it (or this database has no marker yet: 0447 not applied — fail closed), or 0
 * when no account row carries the subscription.
 */
async function claimForMove(subscriptionId) {
  try {
    const { rows } = await inTransaction((c) => c.query(
      `UPDATE billing_accounts SET plan_change_at = clock_timestamp()
        WHERE stripe_subscription_id = $1 AND plan_change_at IS NULL
        RETURNING (extract(epoch FROM plan_change_at) * 1000)::bigint::text AS at`, [subscriptionId]));
    if (rows.length === 0) {
      const { rows: any } = await inTransaction((c) => c.query('SELECT 1 FROM billing_accounts WHERE stripe_subscription_id = $1', [subscriptionId]));
      return any.length === 0 ? 0 : null; // no account row for it: nothing to hold
    }
    return Number(rows[0].at);
  } catch (error) {
    if (error?.code !== '42703') throw error;
    // Fail closed: without the marker a move could race an owner's change. 0447 lands before this code.
    console.error('[admin-pricing] plan_change_at missing (0447 not applied): move not scheduled');
    return null;
  }
}

async function leaveMove(subscriptionId, at) {
  if (!at) return;
  await inTransaction((c) => c.query(
    `UPDATE billing_accounts SET plan_change_at = NULL
      WHERE stripe_subscription_id = $1 AND (extract(epoch FROM plan_change_at) * 1000)::bigint = $2`, [subscriptionId, at]));
}

/** Where a subscription is in its cycle, read from Stripe (sandbox), for the impact preview. */
function periodReader(rt) {
  let stripe = null;
  try {
    stripe = rt.stripeEnv(process.env);
  } catch {
    stripe = null;
  }
  return async (subscriptionId) => {
    if (stripe === null) return null;
    const got = await rt.getSubscription(stripe, subscriptionId, rt.fetchImpl ?? fetch);
    const sub = got.ok ? got.subscription : null;
    return sub && sub.periodEnd ? { currentPeriodEnd: sub.periodEnd, interval: sub.interval } : null;
  };
}

const who = (ctx, req) => ({ actorId: ctx.session.actorId, actorEmail: ctx.session.email, ip: ctx.ip, userAgent: req?.headers?.['user-agent'] ?? null });

// --- reads -----------------------------------------------------------------------

export async function pricingState() {
  const { priceBook, priceBookAdmin, priceBookNotices } = await pricingLibs();
  const rt = await pricingRuntime();
  return inTransaction(async (c) => {
    const s = clientStore(c);
    // Moves without a subscription whose date has come are materialised on read.
    await c.query('select public.cvl_apply_due_price_moves()');
    const kept = await priceBook.readRetentionKept(s);
    const versions = (await priceBook.listVersions(s)).map((v) => ({
      ...v,
      retention_violations: priceBook.retentionViolations(v, kept).map((r) => ({ plan: r.plan, step_visits: r.step_visits, event_retention_months: r.event_retention_months })),
    }));
    const { rows: moves } = await c.query(
      `select id::text, billing_account_id::text as account_id, kind, from_version, to_version, from_plan, to_plan,
              to_char(effective_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as effective_at,
              stripe_subscription_id, stripe_schedule_id, status, detail
         from price_book_moves order by created_at desc limit 200`);
    const { rows: notices } = await c.query(`select kind, status, count(*)::int as n from price_book_notices group by 1, 2 order by 1, 2`);
    const { rows: pins } = await c.query(`select price_version as version, count(*)::int as accounts from public.cvl_price_book_accounts() group by 1 order by 1`);
    return {
      versions,
      notice_days: await priceBookAdmin.getNoticeDays(s),
      retention: kept,
      paid_plans_open: rt.PAID_PLANS_OPEN === true,
      stripe: stripeStatus(rt),
      notices_signed_off: priceBookNotices.PRICE_NOTICE_SIGNED_OFF === true,
      field_modes: priceBook.FIELD_MODES,
      pins,
      moves,
      notices,
    };
  });
}

// --- writes (each with its audit row, in one transaction) --------------------------

export async function setNoticeAudited(days, reason, ctx, req) {
  const { priceBookAdmin } = await pricingLibs();
  return inTransaction(async (c) => {
    const out = await priceBookAdmin.setNoticeDays(clientStore(c), days, ctx.session.actorId);
    await audit({ ...who(ctx, req), action: 'admin.pricing.notice_period', targetType: 'price_book_settings',
      before: { notice_days: out.before }, after: { notice_days: out.after }, reason }, c);
    return out;
  });
}

export async function createDraftAudited(basedOn, label, ctx, req) {
  const { priceBookAdmin } = await pricingLibs();
  return inTransaction(async (c) => {
    const made = await priceBookAdmin.createDraft(clientStore(c), { basedOn, label, actorId: ctx.session.actorId });
    if (!made.ok) return made;
    await audit({ ...who(ctx, req), action: 'admin.pricing.draft_create', targetType: 'price_book_version',
      targetId: null, after: { version: made.version, based_on: basedOn, label } }, c);
    return made;
  });
}

export async function updateDraftAudited(version, edit, ctx, req) {
  const { priceBook, priceBookAdmin } = await pricingLibs();
  return inTransaction(async (c) => {
    const s = clientStore(c);
    const before = await priceBook.loadVersion(s, version);
    const done = await priceBookAdmin.updateDraft(s, version, edit);
    if (!done.ok) return done;
    await audit({ ...who(ctx, req), action: 'admin.pricing.draft_update', targetType: 'price_book_version',
      before: before ? { version, label: before.label, credit_multiplier: before.creditMultiplier, pack_usd: before.packUsd } : null,
      after: { version, edit } }, c);
    return done;
  });
}

export async function deleteDraftAudited(version, ctx, req) {
  const { priceBookAdmin } = await pricingLibs();
  return inTransaction(async (c) => {
    const gone = await priceBookAdmin.deleteDraft(clientStore(c), version);
    if (!gone) return { ok: false, reason: 'not_draft' };
    await audit({ ...who(ctx, req), action: 'admin.pricing.draft_delete', targetType: 'price_book_version', before: { version } }, c);
    return { ok: true };
  });
}

/** The impact preview (read-only): what a publish would do, and its hash. */
export async function previewImpact({ version, grandfather, tierMap }) {
  const { priceBookAdmin } = await pricingLibs();
  const rt = await pricingRuntime();
  return inTransaction(async (c) =>
    priceBookAdmin.previewPublish(clientStore(c), { version, grandfather, tierMap, now: new Date(), periodOf: periodReader(rt) }));
}

/**
 * The step-up'd publish: re-preview, require the same hash, publish with its
 * audit row; then one Stripe schedule per moving subscriber (intent → call →
 * outcome), then the notices, which stay held for the lifecycle sweep to send.
 */
export async function publishRun(payload, ctx, req) {
  const { priceBookAdmin, priceBookNotices } = await pricingLibs();
  const rt = await pricingRuntime();
  const now = new Date();
  const done = await inTransaction(async (c) => {
    const s = clientStore(c);
    const again = await priceBookAdmin.previewPublish(s, { version: payload.version, grandfather: payload.grandfather, tierMap: payload.tierMap, now, periodOf: periodReader(rt) });
    if (!again.ok) return { ok: false, reason: again.reason };
    if (again.impact.hash !== payload.hash) return { ok: false, reason: 'preview_stale' };
    const out = await priceBookAdmin.publishVersion(s, { impact: again.impact, actorId: ctx.session.actorId, now });
    if (!out.ok) return out;
    await audit({ ...who(ctx, req), action: 'admin.pricing.publish', targetType: 'price_book_version',
      after: { version: payload.version, grandfather: payload.grandfather, tier_map: again.impact.tierMap, affected: again.impact.affected,
        notice_days: again.impact.noticeDays, mrr_delta_cents: again.impact.mrrDeltaCents, mrr_basis: again.impact.mrrBasis,
        schedules: out.scheduled.length, notices_held: out.notices } }, c);
    return { ok: true, impact: again.impact, scheduled: out.scheduled };
  });
  if (!done.ok) return done;

  let stripe = null;
  try {
    stripe = rt.stripeEnv(process.env);
  } catch {
    stripe = null;
  }
  const schedules = [];
  for (const m of done.scheduled) {
    const intent = await audit({ ...who(ctx, req), action: 'admin.pricing.schedule', targetType: 'price_book_move', outcome: 'intent',
      after: { move: m.moveId, subscription: m.subscriptionId, at: m.effectiveAt, version: m.toVersion } });
    let result;
    // CVL-400 row 11 (0447): the account's one-change marker is claimed FIRST, before the subscription
    // is read, and released in a finally; an owner's change in flight (a stale one is settled by the
    // daily billing sweep) means this move is not scheduled now.
    const held = stripe === null ? 0 : await claimForMove(m.subscriptionId);
    if (stripe === null) {
      result = { ok: false, detail: 'stripe_not_configured' };
    } else if (held === null) {
      result = { ok: false, detail: 'a plan change is in flight on this account; schedule it again' };
    } else {
      try {
        const got = await rt.getSubscription(stripe, m.subscriptionId, rt.fetchImpl ?? fetch);
        const sub = got.ok ? got.subscription : null;
        if (!got.ok || !sub) {
          result = { ok: false, detail: got.ok ? 'subscription_not_found' : got.detail };
        } else if (sub.scheduleId !== null) {
          // One schedule per subscription (0270): a pending downgrade or an earlier move holds it.
          result = { ok: false, detail: 'a scheduled change is already pending on this subscription' };
        } else {
          // 0270's schedule path, extended by A4: phase 1 at the first renewal after the notice,
          // priced from the new version, cvl_price_version on its metadata, idempotent on the move id.
          const { priceBook } = await pricingLibs();
          const book = await inTransaction(async (c) => priceBook.loadPublishedVersion(clientStore(c), m.toVersion));
          result = await rt.scheduleDowngrade(stripe, {
            subscriptionId: sub.id,
            current: { plan: sub.plan, interval: sub.interval, visits: sub.visits },
            to: { plan: m.toPlan, interval: m.toInterval, visits: m.toVisits },
            workspaceId: got.workspaceId ?? '', actorUserId: null,
            // CVL-589: both phases carry the affiliate the subscription already carries, as every plan writer does.
            referralCode: sub.referralCode ?? null,
            book, at: new Date(m.effectiveAt), key: m.moveId,
          }, rt.fetchImpl ?? fetch);
          if (!result.ok) result = { ok: false, detail: result.detail };
        }
      } finally {
        await leaveMove(m.subscriptionId, held);
      }
    }
    await inTransaction(async (c) => {
      await priceBookAdmin.recordScheduleOutcome(clientStore(c), m.moveId, result.ok ? { scheduleId: result.scheduleId } : { error: result.detail });
      await audit({ ...who(ctx, req), action: 'admin.pricing.schedule', targetType: 'price_book_move', relatedId: intent,
        outcome: result.ok ? 'ok' : 'failed', after: result.ok ? { schedule: result.scheduleId } : { error: result.detail } }, c);
    });
    schedules.push({ move: m.moveId, ok: result.ok, ...(result.ok ? { schedule: result.scheduleId } : { error: result.detail }) });
  }
  // The notices are recorded and stay held here: the lifecycle sweep sends each one when it is
  // due (signed off 2026-10-14). This only counts them; `send` is never called.
  const notices = await inTransaction(async (c) => priceBookNotices.sendDuePriceNotices(clientStore(c), {
    now, signedOff: false, send: async () => ({ ok: false, error: 'publish never sends a notice' }),
  }));
  return { ok: true, version: payload.version, affected: done.impact.affected, schedules, notices };
}
