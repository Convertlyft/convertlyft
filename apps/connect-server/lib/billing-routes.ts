/**
 * THE BILLING METER — the credit ledger's read, the receipts, checkout and prices. (Auto top-up, the one
 * setting an owner could change about how they are charged, was removed: CVL-388 S30, 2026-10-20.)
 *
 *   GET  /connect/billing?ws=…                      owner  -> the meter
 *   GET  /connect/billing/ledger?ws=&from=&to=      owner  -> 404 (CVL-448: the credit receipts are internal)
 *   POST /connect/billing/checkout {ws, kind, …, promo?}  owner -> a Stripe URL (promo: 0255)
 *   GET  /connect/billing/checkout-session?ws=&id=cs_…  owner  -> what a paid Checkout charged (Google Ads Purchase)
 *   GET  /connect/billing/prices?ws=…               MEMBER -> 404 (no credit price list; plan prices are on /connect/billing)
 *   POST /connect/billing/trial-reoffer {ws}        owner  -> 14 more days of Pro (S36b), when offered
 *
 * THE WEBHOOK IS NOT IN THIS FILE. `POST /connect/billing/stripe/webhook` is
 * called by api.stripe.com, which holds no cookie, so it is mounted above the
 * role gate in `stripe-routes.ts` with its own HMAC gate — the same separation,
 * for the same reason, as `github-routes.ts`. Nothing in this file may lose its
 * `requireRole` call and nothing in that one may gain one.
 *
 * THE MONEY IS OWNER-ONLY, INCLUDING ITS READS, and that is a deliberate
 * departure from this service's usual "writes at owner, reads at member".
 * `docs/DESIGN.md` §7.2 puts billing on the owner side beside Ask. A read-only
 * member is somebody the owner invited to look at their WEBSITE'S numbers; the
 * balance, the receipts and the spending ceiling are the owner's commercial
 * relationship with us. So a member gets 403 on those three where they get 200
 * on `/connect/funnels`, and `tests/billing-authz.test.ts` pins the difference
 * so nobody "fixes" it.
 *
 * EVERY MONEY ACTION IS THE OWNER'S, AND THE BILLING RIGHT ONLY READS (owner
 * decision 2026-10-16). Since 0245 the plan, the Stripe customer, the pool and
 * the ceiling belong to the billing ACCOUNT, which all of one owner's sites
 * share — so a seat ticked on one site that could pay, open the portal or set
 * the ceiling would be doing it for every site. The writes here, and in
 * `billing-change-route.ts`, `billing-downgrade-route.ts` and `promo-routes.ts`,
 * require `owner`. A seat with the right reads the meter and THIS SITE'S
 * receipts: never another site's spending, nor the people who spent it.
 *
 * THE PRICE LIST IS THE ONE EXCEPTION and is argued where it is defined below:
 * §11.3 publishes those figures on the marketing site to anyone with a browser,
 * and a member who can see a button has to be able to see its price.
 *
 * THE WIRE SHAPE IS `lib/billing-payload.ts`, and it is deliberately the shape
 * `apps/web-w7/lib/api/endpoints/billing.ts` had already declared — read that
 * file's header for why this side moved rather than that one.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE. `X-Owner-Token` is
 * deleted (§7.2), and every route below carries its OWN `requireRole`. A NEW
 * ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases belong in this
 * family's `*-authz.test.ts`.
 *
 * WHAT IS DELIBERATELY NOT HERE, and each absence is a decision:
 *
 *  - STILL NO PLAN-CHANGE WRITE, even now that payment exists. Phase 6 refused
 *    one because "a self-service write with no payment behind it hands any
 *    owner the Agency entitlements for nothing — a paywall with the gate left
 *    open". `POST /checkout` does not change the plan: it asks Stripe for a
 *    payment page and returns a URL. `POST /connect/billing/change`
 *    (`billing-change-route.ts`) asks Stripe to re-price the subscription on
 *    file and ALSO writes nothing. The tier is written in the WEBHOOK, after
 *    Stripe has signed a completed payment or a completed change for it, and
 *    `setWorkspacePlan` still has no HTTP handler in front of it.
 *  - NO SPEND ROUTE. Credits are taken by the action that spends them, at the
 *    moment it spends them, inside `spendCredits`' single guarded statement.
 *    An HTTP "take 250 credits" would be a second way to move money that
 *    nothing forces to line up with the work actually done.
 *  - NO CREDIT-GRANTING ROUTE. `POST /checkout` grants nothing. The only thing
 *    in this service that adds credits is the webhook, and it does so only for
 *    a payment Stripe has signed.
 *
 * Same contract as the other route modules: `true` when it handled the request,
 * `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import {
  billingSummary,
} from '../../../packages/db/src/credit-ledger.ts';
import { readPlanPage } from '../../../packages/db/src/billing-page.ts';
import { checkoutBook, pinnedBook } from './price-book-routes.ts';
import { rawBilling } from './billing-payload.ts';
import { shownBilling } from './billing-shown.ts';
import { canTakePayment, type StripeEnv } from './stripe-env.ts';
import {
  createCheckoutSession,
  createPortalSession,
  getActiveSubscription,
  readPurchase,
  stripeCall,
  tagAffiliateCustomer,
} from './stripe-client.ts';
import { billedByShopify, getStripeCustomer, getSubscriptionState } from '../../../packages/db/src/workspace-plan.ts';
import { reofferOpen, reverseTrialOn, startReoffer } from '../../../packages/db/src/plan-overrides.ts';
import { attachCheckoutSession, releaseReservation } from '../../../packages/db/src/promo.ts';
import { prepareCheckoutDiscount } from './promo-routes.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { limitForPlan } from './billing-monthly-limit.ts';
import { storedAffiliate } from './plan-metadata.ts';

/** CVL-540: the runtime flag that opens SEO reports and, with them, credit packs. */
export const SEO_REPORTS_FLAG = 'seo_reports';

export interface BillingRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
  /** `null` when no Stripe test key is configured — `/checkout` then answers a
   *  typed 503 and nothing pretends to be able to take money. */
  stripe: StripeEnv | null;
  fetchImpl: typeof fetch;
  /**
   * The dashboard's own origin. Stripe returns the browser to a URL BUILT HERE
   * from this value; a client-supplied return address would be an open redirect
   * wearing a payment flow's clothes.
   *
   * IT COMES FROM `PREVIEW_BASE_URL`, WHICH DEFAULTS TO `http://localhost:3000`.
   * That default is right on a developer's machine and WRONG on a deployed one:
   * a person who paid would be returned to their own laptop. The destinations
   * lane already depends on the same variable for the same reason (a link
   * inside a delivered message), so this adds no new deploy requirement — but
   * on a payment path the consequence is worse, and `docs/blocking.md` §4a
   * names it as a gate before payment is switched on anywhere real.
   */
  appBaseUrl: string;
  /** The early-access switch (`early-access.ts`). False = everything is free
   *  for now: no tier is purchasable and nothing here starts a charge. */
  paidPlansOpen: boolean;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The page's counted reads (meters, draws, the fit), or null when they could
 * not be read: the ledger and the plan on file still answer, and the payload
 * says the counted blocks are absent rather than taking the whole room down.
 */
/** Q43: the workspace's billing account id, for a pack's invoice metadata; null when it has none. */
async function billingAccountOf(store: PgDriver, ws: string): Promise<string | null> {
  const [row] = await store.query<{ id: string | null }>('SELECT billing_account_id::text AS id FROM workspaces WHERE id = $1', [ws]);
  return row?.id ?? null;
}

async function pageReads(store: PgDriver, ws: string): Promise<Awaited<ReturnType<typeof readPlanPage>> | null> {
  try {
    return await readPlanPage(store, ws);
  } catch (error) {
    console.error('[billing] the plan page reads failed:', (error as Error).message);
    return null;
  }
}

/** The meter, as `GET /connect/billing` and the ceiling write both answer it. */
async function meterOf(deps: BillingRouteDeps, ws: string) {
  return shownBilling(deps.store, ws, rawBilling(
    await billingSummary(deps.store, ws),
    canTakePayment(deps.stripe),
    (await getStripeCustomer(deps.store, ws)) !== null,
    deps.paidPlansOpen,
    await pageReads(deps.store, ws),
    await getSubscriptionState(deps.store, ws),
    await pinnedBook(deps.store, ws),
  ));
}

export async function handleBillingRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BillingRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';

  /**
   * THE PUBLISHED PRICE LIST — and it is a MEMBER read, unlike everything else
   * in this file.
   *
   * WHY IT IS A SEPARATE ROUTE. `apps/web-w7/lib/seo/actions.ts` gives every
   * spending action a `priceKey` naming an entry in this list, and the SEO room
   * those buttons live in is readable by a member. An owner-only price list
   * would leave a member looking at a button with no figure beside it, which is
   * the one thing §9 says a press may never be.
   *
   * WHY THAT IS NOT A LEAK. §11.3 publishes this identical table on the
   * marketing site, verbatim, to anyone with a browser — the prices are the
   * least secret thing this product has. What is private is the BALANCE, and it
   * is not here: no balance, no ceiling, no receipts. The route is checked at
   * `member` rather than left open only because it names a workspace, and every
   * workspace-shaped route in this service answers to membership.
   */
  if (url.pathname === '/connect/billing/prices' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    // Pricing v2 (Q9, launch leak 3) and CVL-448 (a), switch or not: there is no credit price list;
    // plan prices are on /connect/billing.
    json(res, 404, { error: 'not_found' });
    return true;
  }

  /**
   * THE RECEIPTS — retired (CVL-448 (a), owner 2026-10-22): credits are a hidden cost meter, so the credit
   * ledger is never handed to a customer. The role gate still answers first (a member is 403, not 404), so
   * nobody learns more from a missing route than from a refused one. Admin keeps the ledger.
   */
  if (url.pathname === '/connect/billing/ledger' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'billing');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    json(res, 404, { error: 'not_found' });
    return true;
  }

  /**
   * CVL-388 S36b — THE RE-OFFER, TAKEN: "Start the free trial" at a limit. Owner only (a seat is told so), and the
   * rule (reoffer-sql.mjs) is checked again under the account lock: no card, no Stripe call, 14 days of Pro 10k.
   */
  if (url.pathname === '/connect/billing/trial-reoffer' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'owner');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    const acct = await billingAccountOf(deps.store, ws);
    const out = acct === null ? { started: false as const, reason: 'unknown_account' as const } : await startReoffer(deps.store as never, acct);
    if (!out.started) {
      json(res, 409, { error: 'reoffer_unavailable', reason: 'This offer is not open for this account right now.' });
      return true;
    }
    json(res, 200, { ok: true, trial: { plan: 'pro', ends_at: out.endsAt } });
    return true;
  }

  if (url.pathname === '/connect/billing' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'billing');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    // `may_change`: whether this seat may press the money buttons — the Owner only (2026-10-16).
    // CVL-388 S36b/S37: `reoffer.available` — 14 more days of Pro may be taken now (reoffer-sql.mjs), for the
    // Billing offer card the re-offer email links to. The press is POST /connect/billing/trial-reoffer (owner).
    // Dark (CVL_REVERSE_TRIAL unset): no offer, and no read for it on every Billing GET (Pane 18).
    const acct = reverseTrialOn() ? await billingAccountOf(deps.store, ws) : null;
    const reoffer = acct !== null && (await reofferOpen(deps.store as never, acct));
    json(res, 200, { ...(await meterOf(deps, ws)), may_change: authz.role === 'owner', reoffer: { available: reoffer } });
    return true;
  }

  /**
   * BUY A TIER, OR BUY CREDITS. Answers a Stripe Checkout URL; it moves no
   * money and grants nothing.
   *
   * OWNER, NOT MEMBER. The rest of this file is owner-only because the balance
   * is the owner's commercial relationship with us (§7.2). This one is
   * owner-only for a harder reason: it starts a purchase. A read-only member is
   * somebody invited to look at a website's numbers, and they may not commit
   * the owner to a monthly charge.
   *
   * THE CALLER NAMES A TIER OR A NUMBER OF PACKS — NEVER A PRICE. There is no
   * field on this wire that a dollar figure could arrive in;
   * `expectedAmountCents` derives it from `PLANS`, and the webhook re-derives
   * it and refuses a completed session whose total disagrees. That is what
   * makes trusting the session metadata safe.
   *
   * THE RETURN URLS ARE BUILT HERE from the dashboard's own origin, with the
   * workspace carried through so the owner lands back on the room they left.
   * Accepting a `return_to` from the body would be an open redirect on the one
   * route people arrive at from a payment page.
   */
  if (url.pathname === '/connect/billing/checkout' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    // OWNER FIRST, before anything is read out of the body — a refused caller
    // learns nothing about the workspace, not even whether their purchase was
    // one we sell. The Owner itself, not the Billing right (2026-10-16).
    const authz = await deps.requireRole(req, ws, 'owner');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    // Billed through Shopify (App Store rule 1.2.1): Stripe is never asked.
    if (await billedByShopify(deps.store, ws)) {
      json(res, 409, { error: 'billed_by_shopify' });
      return true;
    }
    /**
     * BOTH HALVES OR NEITHER — `canTakePayment` argues it at length. A secret
     * key with no webhook secret can collect a card and can never turn the
     * payment into credits, so offering the button would take money and give
     * nothing. This is the same fact the room's `payment.connected` renders,
     * answered here as a status rather than as a crash.
     */
    if (!canTakePayment(deps.stripe)) {
      json(res, 503, { error: 'payment_not_configured' });
      return true;
    }
    // EARLY ACCESS: nothing is for sale yet, a tier or a pack. Refused in
    // words, after the owner gate and before Stripe is asked for anything.
    if (!deps.paidPlansOpen) {
      json(res, 409, { error: 'paid_plans_not_open' });
      return true;
    }
    const purchase = readPurchase(body);
    if (purchase === null) {
      json(res, 400, { error: 'bad_purchase' });
      return true;
    }
    // Pricing v2 (decisions Q9) and CVL-448 (a), switch or not: no packs are sold; refused before Stripe is asked.
    // CVL-540: SEO reports spend credits a page at a time, so packs are sold while seo_reports is on (default off).
    if (purchase.kind === 'topup' && !(await isFlagOn(deps.store as never, SEO_REPORTS_FLAG))) {
      json(res, 409, { error: 'packs_not_sold' });
      return true;
    }
    // CVL-588 S7 (extra_visits on): the top step on monthly billing needs a monthly limit. It rides on the Checkout
    // metadata and the webhook stores it on completion, never here: an abandoned checkout sets nothing.
    const limit = purchase.kind === 'plan' ? await limitForPlan(deps.store, ws, purchase, body?.monthly_cap_usd) : { ok: true as const, capUsd: null };
    if (!limit.ok) {
      json(res, 409, limit.body);
      return true;
    }
    // Admin A4 (R7 A+D): priced at the pinned version the room displayed, or 409 price_changed.
    const priced = await checkoutBook(deps.store, ws, body?.price_version, purchase);
    if (!priced.ok) {
      json(res, priced.status, priced.body);
      return true;
    }
    const { book } = priced;
    /**
     * ONE SUBSCRIPTION PER WORKSPACE. Measured 2026-09-02: with a plan on file
     * a second "Choose" opened a second Checkout, and Stripe would have billed
     * both. A tier while one is active is a CHANGE (`/connect/billing/change`),
     * not a purchase; packs are still one-off and still sold here.
     */
    // The account's one Stripe customer, named on every Checkout (stripe-client.ts).
    const customer = await getStripeCustomer(deps.store, ws);
    if (purchase.kind === 'plan') {
      if (customer !== null) {
        const onFile = await getActiveSubscription(deps.stripe, customer, deps.fetchImpl);
        if (!onFile.ok) {
          json(res, 502, { error: 'checkout_failed', detail: onFile.detail });
          return true;
        }
        if (onFile.subscription !== null) {
          json(res, 409, { error: 'plan_on_file' });
          return true;
        }
      }
    }

    // CVL-586: an account with an affiliate kept on it (never one that paid before its sign-up) checks out as a Stripe
    // Customer that carries its id, so OpenPartner credits the payments. Before the promo reservation: a refusal here
    // leaves nothing reserved.
    const affiliate = await storedAffiliate(deps.store as never, ws);
    let customerId = customer;
    if (affiliate !== null) {
      const tagged = await tagAffiliateCustomer(deps.stripe, { customerId: customer, email: authz.account.email, billingAccountId: affiliate.billingAccountId }, deps.fetchImpl);
      if (!tagged.ok) {
        json(res, 502, { error: 'checkout_failed', detail: tagged.detail });
        return true;
      }
      customerId = tagged.customerId;
    }

    const base = deps.appBaseUrl.replace(/\/+$/, '');
    /**
     * THE DASHBOARD IS HASH-ROUTED, so the room is `/app/#/billing?…` and not
     * `/app/billing?…`. The second spelling is a path the SPA's server rewrites
     * to `index.html`, which boots the app at `home` — the buyer came back from
     * Stripe to the wrong room and no confirmation at all.
     *
     * `checkout_session` RATHER THAN `session`, and that one is not cosmetic:
     * `internals/auth.js` reads a `session` param off the raw hash and treats
     * it as the OAuth token to sign in with. A Stripe `cs_…` id parked under
     * that name is handed to the sign-in gate as a credential.
     */
    const room = `${base}/app/#/billing?ws=${encodeURIComponent(ws)}`;
    // 0255 (R6 A): a discount code is validated and reserved by us, then attached
    // as the session's coupon. Never Stripe's open promotion-code box.
    const promo = await prepareCheckoutDiscount(deps, deps.stripe, { ws, code: body?.promo, purchase, actorUserId: authz.account.userId });
    if (!promo.ok) {
      json(res, promo.status, { error: promo.error });
      return true;
    }
    const session = await createCheckoutSession(
      deps.stripe,
      {
        purchase,
        workspaceId: ws,
        actorUserId: authz.account.userId,
        // CVL-589: the affiliate kept on the account at sign-up, never anything this request carries.
        referralCode: affiliate?.code ?? null,
        // `{CHECKOUT_SESSION_ID}` is Stripe's own placeholder, substituted by
        // Stripe on the redirect. It is carried so the room can say WHICH
        // purchase it is waiting for rather than a generic "thanks".
        successUrl: `${room}&checkout=done&checkout_session={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${room}&checkout=cancelled`,
        customerId,
        customerEmail: authz.account.email,
        ...(promo.discount ? { discount: promo.discount } : {}),
        ...(limit.capUsd !== null ? { monthlyLimitUsd: limit.capUsd } : {}),
        book,
      },
      deps.fetchImpl,
    );
    if (promo.discount) {
      if (session.ok) await attachCheckoutSession(deps.store, promo.discount.redemptionId, session.id);
      else await releaseReservation(deps.store, promo.discount.redemptionId);
    }
    if (!session.ok) {
      // 502: the refusal came from upstream, not from the caller. The detail is
      // Stripe's own message — never the request, which carried the key.
      json(res, 502, { error: 'checkout_failed', detail: session.detail });
      return true;
    }
    json(res, 200, { ok: true, url: session.url, session_id: session.id });
    return true;
  }

  /**
   * OPEN STRIPE'S BILLING PAGE — invoices, the card, cancelling. The second
   * half of "cancel anytime": the first half is that a subscription is what
   * we sold. OWNER-only, like every billing write. 503 when this deployment
   * cannot take payment; 409 when no Checkout has ever completed for the
   * workspace, because there is no customer to open a page for — and the
   * payload said so in advance as `payment.customer_on_file`, so the room
   * never shows a door onto this refusal.
   */
  /**
   * WHAT A COMPLETED CHECKOUT CHARGED (owner, 2026-10-23): the room, back from Stripe, hands Google Ads the
   * real Purchase value. Read from Stripe, never from the redirect. Owner only, like the checkout it reads
   * back; a session that is unpaid or not THIS workspace's is 404, the same answer as one that does not exist.
   */
  if (url.pathname === '/connect/billing/checkout-session' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'owner');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    const id = url.searchParams.get('id') ?? '';
    if (!/^cs_[A-Za-z0-9_]{1,200}$/.test(id)) {
      json(res, 400, { error: 'bad_session' });
      return true;
    }
    if (!canTakePayment(deps.stripe)) {
      json(res, 503, { error: 'payment_not_configured' });
      return true;
    }
    const got = await stripeCall(deps.stripe, `/checkout/sessions/${id}`, { method: 'GET' }, deps.fetchImpl);
    const s = got.ok ? got.body : null;
    const paid = s !== null && s.status === 'complete' && s.payment_status === 'paid'
      && (s.metadata as Record<string, unknown> | undefined)?.workspace_id === ws
      && typeof s.amount_total === 'number' && typeof s.currency === 'string';
    if (!paid) {
      json(res, 404, { error: 'no_paid_session' });
      return true;
    }
    json(res, 200, { ok: true, id, amount_total: s.amount_total, currency: s.currency });
    return true;
  }

  if (url.pathname === '/connect/billing/portal' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    // The account's one Stripe customer: the Owner's, not a seat's (2026-10-16).
    const authz = await deps.requireRole(req, ws, 'owner');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    // Billed through Shopify (App Store rule 1.2.1): Stripe is never asked.
    if (await billedByShopify(deps.store, ws)) {
      json(res, 409, { error: 'billed_by_shopify' });
      return true;
    }
    if (!canTakePayment(deps.stripe)) {
      json(res, 503, { error: 'payment_not_configured' });
      return true;
    }
    const customer = await getStripeCustomer(deps.store, ws);
    if (customer === null) {
      json(res, 409, { error: 'no_customer' });
      return true;
    }
    const base = deps.appBaseUrl.replace(/\/+$/, '');
    const session = await createPortalSession(
      deps.stripe,
      { customerId: customer, returnUrl: `${base}/app/#/billing?ws=${encodeURIComponent(ws)}` },
      deps.fetchImpl,
    );
    if (!session.ok) {
      json(res, 502, { error: 'portal_failed', detail: session.detail });
      return true;
    }
    json(res, 200, { ok: true, url: session.url });
    return true;
  }

  return false;
}
