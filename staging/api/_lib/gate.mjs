import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { makePool } from './db.mjs'; // B2: one shared request pool (pinned CA, timeouts) per instance
import { isProduction } from './sinks.mjs';

/**
 * Sign-in doors, held at the OAuth callback BEFORE the account cookie is
 * minted — GoTrue has already created the user by the time we run; denial
 * means the row stays inert: no cookie, nothing it can do.
 *
 * Two doors on staging (trimmed from the archive's five — no invite flow):
 *  1. OWNER_EMAIL (case-insensitive) — the owner, all-workspace access by
 * [removed when published: a note that named a real site or a private business detail]
 *     code-only rule beats a prod DB write).
 *  2. An existing `workspace_members` row for the GoTrue user id.
 * Both need an address the provider confirmed (H4, SPEED-SCALE-BUILD).
 * Anything else — and any database failure — is a refusal. Fail closed.
 */

const POOL_KEY = '__cvlStagingGatePool__';
const g = globalThis;

/** Test seam: inject a fake pg pool ({ query }) — pass null to restore. */
export function setGatePoolForTesting(pool) {
  if (pool) g[POOL_KEY] = pool;
  else delete g[POOL_KEY];
}

/** Lazy singleton — Supabase transaction pooler (:6543), max 1 connection:
 *  the serverless shape (many instances × 1 conn each). */
/** The same pool, for account.mjs's session check. */
export function gatePool() {
  return getPool();
}

function getPool() {
  if (!g[POOL_KEY]) {
    const password = process.env.CONVERTLYFT_DB_PASSWORD;
    if (!password) return null;
    // B2: the instance's one shared request pool (db.mjs makePool), not a second max-1 pool.
    g[POOL_KEY] = makePool(pg, password);
  }
  return g[POOL_KEY];
}

export function isOwnerEmail(email) {
  const owner = process.env.OWNER_EMAIL;
  if (!owner || typeof email !== 'string') return false;
  return owner.trim().toLowerCase() === email.trim().toLowerCase();
}

/**
 * Whether a workspace_members row exists for this GoTrue user — any workspace
 * when workspaceId is null, else that one. Missing pool config and query
 * errors both read as "no" (fail closed).
 */
export async function hasMembership(userId, workspaceId = null) {
  const pool = getPool();
  if (!pool) {
    console.error('membership check skipped: CONVERTLYFT_DB_PASSWORD unset (fail closed)');
    return false;
  }
  try {
    const result = workspaceId
      ? await pool.query(
          'SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND removed_at IS NULL LIMIT 1',
          [workspaceId, userId],
        )
      : // A removed seat is no seat (TEAM-INVITES Q5): it neither signs in nor opens a workspace.
        await pool.query('SELECT 1 FROM workspace_members WHERE user_id = $1 AND removed_at IS NULL LIMIT 1', [
          userId,
        ]);
    return (result.rows?.length ?? 0) > 0;
  } catch (error) {
    console.error('membership check failed (fail closed):', error);
    return false;
  }
}

/**
 * Which screen a signed-in person opened — one api_audit row under
 * `session:<user>`, the shape the archived dashboard wrote until it was retired
 * on 2026-08-24. The invited-users experiment is measured by these rows.
 *
 * At most one row per person, workspace and screen in five minutes: the
 * dashboard polls (5 s live, 15 s home), and a poll is not an open.
 * `duration_ms` is the wait up to the authorization decision, as on the
 * archived door. Never throws: a read must not fail because its trail did.
 */
export async function recordScreenRead({ userId, workspaceId, operation, durationMs }) {
  // ponytail: bounded by SHAPE, not by a route list — the path is the caller's,
  // so a signed-in member can still add one row per invented slug per five
  // minutes. Upgrade: record only reads the delegate answered 2xx, once the
  // wrapper can do work after the response (waitUntil).
  if (operation.length > 48 || !/^GET \/[a-z]+(?:[-/][a-z]+){0,4}$/.test(operation)) return;
  const pool = getPool();
  if (!pool || !userId) return;
  try {
    await pool.query(
      `INSERT INTO api_audit (id, credential, workspace_id, surface, operation, status, duration_ms)
       SELECT $1::uuid, $2::text, $3::uuid, 'http', $4::text, 200, $5::int
        WHERE NOT EXISTS (
          SELECT 1 FROM api_audit
           WHERE credential = $2::text AND operation = $4::text
             AND workspace_id IS NOT DISTINCT FROM $3::uuid
             AND at > now() - interval '5 minutes')`,
      [randomUUID(), `session:${userId}`, workspaceId, operation, durationMs],
    );
  } catch (error) {
    console.error(`screen read not recorded for ${operation}:`, error);
  }
}

/**
 * Claim an invite link for an account that just signed in (TEAM-INVITES S4).
 *
 * THE SAME RULE AS packages/db `claimInvite`, which this plain .mjs function
 * cannot import: the link's token (matched by its SHA-256, or the legacy uuid)
 * AND the verified address must name the same open invite. Returns
 *   { ok: true, workspaceId } · { ok: false, reason: 'wrong_email', invitedEmail }
 *   { ok: false, reason: 'expired' | 'not_found' | 'error' }
 * The seat is written with the invite's role and rights in ONE statement that
 * also stamps the invite accepted, so a crash cannot leave one without the
 * other. A live seat is left untouched; a removed one comes back. Any database
 * failure is `error` — the gate that follows then decides on its own terms.
 */
export async function claimInviteAtSignIn({ userId, email, token, emailConfirmed }) {
  const pool = getPool();
  if (!pool || !token) return { ok: false, reason: 'not_found' };
  // CVL-462 row 2: a seat goes only to a CONFIRMED address (packages/db claimInvite's rule). The callback
  // has GoTrue's answer; whether the provider lets an unverified address sign in at all must not decide it.
  if (emailConfirmed !== true) return { ok: false, reason: 'not_found' };
  try {
    const hash = createHash('sha256').update(token).digest('hex');
    const found = await pool.query(
      `SELECT id, email, (expires_at <= now()) AS expired
         FROM invites
        WHERE (token_hash = $1 OR share_token_hash = $1 OR token::text = $2) AND accepted_at IS NULL AND revoked_at IS NULL
        LIMIT 1`,
      [hash, token],
    );
    const invite = found.rows?.[0];
    if (!invite) return { ok: false, reason: 'not_found' };
    if (invite.expired) return { ok: false, reason: 'expired' };
    if (String(invite.email).trim().toLowerCase() !== String(email ?? '').trim().toLowerCase()) {
      return { ok: false, reason: 'wrong_email', invitedEmail: invite.email };
    }
    const claimed = await pool.query(
      `WITH inv AS (
         UPDATE invites SET accepted_at = now()
          WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
          RETURNING workspace_id, role, rights
       ), seat AS (
         INSERT INTO workspace_members (workspace_id, user_id, role, rights, created_at)
         SELECT workspace_id, $2, role, rights, now() FROM inv
         ON CONFLICT (workspace_id, user_id) WHERE user_id IS NOT NULL
         DO UPDATE SET role = EXCLUDED.role, rights = EXCLUDED.rights, removed_at = NULL, created_at = now()
           WHERE workspace_members.removed_at IS NOT NULL
       )
       SELECT workspace_id FROM inv`,
      [invite.id, userId],
    );
    const workspaceId = claimed.rows?.[0]?.workspace_id;
    return workspaceId ? { ok: true, workspaceId } : { ok: false, reason: 'not_found' };
  } catch (error) {
    console.error('invite claim at sign-in failed:', error);
    return { ok: false, reason: 'error' };
  }
}

// --- sign-up at the callback (MVP-LAUNCH S4) ---------------------------------

let provisionOverride = null;
let provisionModules = null;

/** Test seam: inject { provisionWorkspace, sendWelcomeEmail,
 *  DEFAULT_WORKSPACE_NAME, driver } — null to restore. */
export function setProvisionRuntimeForTesting(injected) {
  provisionOverride = injected;
}

/**
 * `packages/db`'s own `provisionWorkspace` and `sendWelcomeEmail` — the pair
 * the email path's verify route calls — never a second copy of either. A Vercel
 * deploy uploads only `staging/`, so they are the bundles
 * `scripts/build-staging.mjs` emits into `staging/vendor/db/` (its `dbModules`
 * list; `scripts/tests/staging-delegates.test.ts` holds the two in step).
 * Loaded lazily: a sign-in by somebody who already has a seat never pays for it.
 */
async function loadProvisionRuntime() {
  if (provisionOverride) return provisionOverride;
  if (!provisionModules) {
    const [provision, mail] = await Promise.all([
      import('../../vendor/db/workspace-provision.mjs'),
      import('../../vendor/db/lifecycle-email-send.mjs'),
    ]);
    provisionModules = {
      provisionWorkspace: provision.provisionWorkspace,
      DEFAULT_WORKSPACE_NAME: provision.DEFAULT_WORKSPACE_NAME,
      sendWelcomeEmail: mail.sendWelcomeEmail,
    };
  }
  const pool = getPool();
  if (!pool) throw new Error('CONVERTLYFT_DB_PASSWORD unset');
  return { ...provisionModules, driver: pgDriver(pool) };
}

/** The `PgDriver` shape `packages/db` writes against, over a `pg` pool — the
 *  same one the two ingest lanes build. `createWorkspace` needs `transaction`. */
function pgDriver(pool) {
  const over = (client) => ({
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => {
      await client.query(sql, params);
    },
    transaction: () => {
      throw new Error('nested transactions are not supported');
    },
  });
  return {
    ...over(pool),
    async transaction(fn) {
      const client = await pool.connect();
      let broken;
      try {
        await client.query('BEGIN');
        const out = await fn(over(client));
        await client.query('COMMIT');
        return out;
      } catch (error) {
        // A failed transaction may leave the connection mid-transaction (a client-side
        // query_timeout does not end it): destroy it, never hand it back to the pool.
        // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
        broken = error;
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release(broken);
      }
    },
  };
}

/**
 * Give a confirmed new identity somewhere to be, BEFORE the gate — the gate
 * then passes on the membership this wrote. The caller decides who qualifies.
 * Returns { ok: true, created } | { ok: false }; the cause stays in the log.
 *
 * `provisionWorkspace` is idempotent on the account and deletes its own
 * workspace when the owner seat cannot be written, so a failure here leaves
 * nothing behind and a retry is safe.
 *
 * The welcome mail goes out under the verify route's two conditions: only when
 * a workspace was `created` (which, on an idempotent call, is once per
 * account), and best-effort — a mail failure never costs the sign-in.
 */
export async function provisionAtSignIn({ userId, email, origin }) {
  let runtime;
  let workspace;
  try {
    runtime = await loadProvisionRuntime();
    workspace = await runtime.provisionWorkspace(runtime.driver, { userId });
  } catch (error) {
    console.error('sign-up provisioning failed:', error);
    await alarm(error, 'oauth_provision');
    return { ok: false };
  }
  if (workspace.created) {
    try {
      const sent = await runtime.sendWelcomeEmail({
        to: email,
        origin,
        workspaceId: workspace.workspace_id,
        userId,
        workspaceName: runtime.DEFAULT_WORKSPACE_NAME,
        publicKey: workspace.public_key,
      });
      // The address is logged, the key never is.
      if (!sent.ok) {
        console.error(`welcome email not sent to ${email}: ${sent.error}`);
        await alarm(new Error(`welcome email not sent: ${sent.error}`), 'welcome_email');
      }
    } catch (error) {
      console.error('welcome email threw (sign-up stands):', error);
      await alarm(error, 'welcome_email');
    }
  }
  // S34: the workspace id rides back so the signup stitch can name it.
  return { ok: true, created: workspace.created, workspaceId: workspace.workspace_id };
}

// --- the signup stitch at the callback (S34) ---------------------------------

/** CVL-587: the affiliate tool's call runs inside the callback's redirect, so it gets this long, never more. */
export const INLINE_TOOL_TIMEOUT_MS = 2_000;

/**
 * How long the callback waits on the free-scan claim before it lets the person
 * in. The claim reads the scan back from the spider and starts the follow-up
 * crawl — normally well under a second for a free scan (FREE_SCAN_PAGES pages) — but each spider
 * call carries its own 30 s timeout, and a person standing on the callback URL
 * must not wait out three of them.
 *
 * NO HALF-CLAIMS. Staging has no after-response work (no `waitUntil`), so a
 * claim abandoned mid-write could freeze between the copy and the follow-up
 * crawl, and the room's later claim would then find the copy and start
 * nothing. So the budget only ever abandons a claim that has not written yet:
 * claim-scan asks `beforeWrite()` just before its first write. Past the budget
 * and still reading, the claim stands down and writes NOTHING (the row says
 * `timed_out`, the sign-in goes ahead, and the SEO room's own first-load claim
 * in that browser does the whole claim later). Already writing when the budget
 * runs out, the callback waits for it to finish — the copy, one crawl start
 * (its own 30 s timeout) and one insert. A second claimer can never start a
 * second free crawl either way: claim-scan's copy is guarded by the unique
 * index.
 */
const CLAIM_BUDGET_MS = 8_000;

let stitchOverride = null;
let stitchModule = null;
let auditModules = null;

/** Test seam: inject { stitch, createAuditActions, resolveEnv, claimBudgetMs?, alarm? } — null to restore. */
export function setStitchRuntimeForTesting(injected) {
  stitchOverride = injected;
}

/**
 * `packages/db`'s signup-stitch, bundled into vendor/db like provisioning — the
 * same module the password login imports through @convertlyft/db. Loaded on
 * every sign-in (the internal tag runs on every one); the claim's modules only
 * when there is a scan to claim.
 */
async function loadStitch() {
  if (stitchOverride) return stitchOverride.stitch;
  if (!stitchModule) stitchModule = await import('../../vendor/db/signup-stitch.mjs');
  return stitchModule;
}

/** The SEO room's own claim handler and env resolution, vendored for the SEO wrapper already. */
async function loadAudit() {
  if (stitchOverride) return stitchOverride;
  if (!auditModules) {
    const [audit, guards] = await Promise.all([
      import('../../vendor/web/seo-actions-audit.mjs'),
      import('../../vendor/web/seo-guards.mjs'),
    ]);
    auditModules = { createAuditActions: audit.createAuditActions, resolveEnv: guards.resolveEnv };
  }
  return auditModules;
}

/**
 * Claim the free scan into the workspace this signup was just given — the SAME
 * `claim-scan` the SEO room calls (seo-actions-audit.mjs), never a second copy:
 * it copies the scan in under `claimed_scan_id` and starts the follow-up crawl
 * on the house. The role gate the room's POST passes is not needed here: the
 * workspace was provisioned for this account a moment ago, so its owner is the
 * person in hand. `bust` is a no-op because the SEO service's read cache lives
 * in another function instance, and a workspace nobody has opened yet has
 * nothing cached. Resolves (never rejects) to the handler's status word and the
 * follow-up run id.
 */
function claimScan(pool, workspaceId, scanId, beforeWrite) {
  return (async () => {
    const { createAuditActions, resolveEnv } = await loadAudit();
    const { isFlagOn } = await import('./flags.mjs'); // CVL-461 S18: seo_one_crawl_config
    const actions = createAuditActions({ pool, env: resolveEnv(), bust: () => {}, beforeWrite, isFlagOn });
    const result = await actions['claim-scan'](workspaceId, { scan_id: scanId });
    return {
      status: typeof result?.status === 'string' ? result.status : 'error',
      taskId: typeof result?.taskId === 'string' ? result.taskId : null,
    };
  })().catch((error) => {
    console.error('free-scan claim at sign-up failed (sign-in stands):', error);
    return { status: 'error', taskId: null };
  });
}

/**
 * The claim's outcome within the budget (see CLAIM_BUDGET_MS): when the budget
 * runs out, a claim that has not reached its first write is abandoned (and
 * told so by `beforeWrite`), and one that has is waited for.
 */
async function claimWithinBudget(pool, workspaceId, scanId) {
  let committed = false;
  let abandoned = false;
  const claim = claimScan(pool, workspaceId, scanId, () => {
    if (abandoned) return false;
    committed = true;
    return true;
  });
  let timer;
  const budget = new Promise((resolve) => {
    timer = setTimeout(resolve, stitchOverride?.claimBudgetMs ?? CLAIM_BUDGET_MS);
  });
  try {
    return await Promise.race([
      claim,
      budget.then(() => {
        if (committed) return claim;
        abandoned = true;
        return { status: 'timed_out', taskId: null };
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * CRO-1 (review cro-sitewide-1103 #2, the return half): how a provider trip ended, on the marketing visitor and its
 * open visit (packages/db/src/signup-conversion.ts sendSigninReturn): a new account, an existing one, or an error and
 * one of our reason codes. The callback calls it only for a trip this browser began here and within its per-sender
 * limit (callback.mjs `returned`). Nothing personal rides. Never throws.
 *
 * It never slows the sign-in (the Orch, on review): it gets RETURN_WAIT_MS, then the redirect goes on. Staging has no
 * after-response work (no `waitUntil`, see above), so a send still under way when the function answers may be lost:
 * a measured stand-in for the ingest round trip ran p50 86 ms, p95 321 ms (10 POSTs from outside, 3 Nov 2026), so
 * the slow tail is what can go missing. Upgrade: send after the response once the wrapper has waitUntil.
 */
const RETURN_WAIT_MS = 300;
export async function recordSigninReturn({ req, provider, outcome, reason, origin, trip, userId = null }) {
  if (!origin) return;
  let timer;
  const cap = new Promise((resolve) => { timer = setTimeout(resolve, RETURN_WAIT_MS); });
  try {
    await Promise.race([sendReturn({ req, provider, outcome, reason, origin, trip, userId }), cap]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendReturn({ req, provider, outcome, reason, origin, trip, userId }) {
  try {
    const stitch = await loadStitch();
    const cookie = req.headers?.cookie ?? '';
    const pool = getPool();
    await stitch.sendSigninReturn({
      env: process.env,
      origin,
      trip,
      anonymousId: stitch.anonymousIdFrom(cookie),
      sessionId: stitch.sessionIdFrom(cookie),
      door: provider,
      outcome,
      reason,
      // The owner's own browser or account stays out, as with the conversion.
      ...(pool ? { db: pgDriver(pool), userId } : {}),
    });
  } catch (error) {
    console.error('sign-in return not recorded (sign-in stands):', error);
  }
}

/**
 * THE SIGNUP STITCH (SEO-1 story 34; I4 §3 S7, S10), after the gate admitted
 * this sign-in and before the account cookie is minted.
 *
 *  1. Every sign-in: an account on the committed internal list (Q20) tags this
 *     browser's `cvl_visitor` internal, from this sign-in on.
 *  2. A signup (the callback provisioned a workspace for a new account): the
 *     attribution row — visitor, first touch, pending scan, cohort.
 *  3. A signup: the dogfood workspace's conversion (signup-conversion.ts).
 *  4. A signup that carried a free scan: the claim, into the new workspace,
 *     and its outcome on the row.
 *
 * NEVER COSTS THE SIGN-IN. Each step fails alone, to the log and (for the
 * writes that cannot be redone later) to Sentry; the person always lands.
 */
export async function stitchAtSignIn({ req, provider, userId, email = '', signedUpWorkspaceId, pendingScanId, promo = null, origin }) {
  const pool = getPool();
  if (!pool) return null;
  const driver = pgDriver(pool);
  let stitch;
  try {
    stitch = await loadStitch();
  } catch (error) {
    console.error('signup stitch could not load (sign-in stands):', error);
    await alarm(error, 'signup_stitch');
    return null;
  }
  const cookie = req.headers?.cookie ?? '';
  const anonymousId = stitch.anonymousIdFrom(cookie);

  try {
    await stitch.tagInternalVisitor(driver, { userId, anonymousId });
  } catch (error) {
    console.error('internal browser tag failed (sign-in stands):', error);
  }

  if (!signedUpWorkspaceId) return null;
  // CVL-617: the cohort this sign-up was written with, for the callback's first-landing mark (the attribution row is
  // written once per account, so a retried callback gets null and marks nothing).
  // CVL-587: THE ONE SIGN-UP MODULE (signup-stitch.ts onSignedUp), the email door's too: the attribution row, a
  // ?promo= code through the one validator, and the affiliate the visitor came from. The cookies are gone after this
  // request, so each step's failure is loud, but the person still lands.
  let cohort = null;
  let promoStatus = null;
  try {
    const promoLib = promo ? (promoOverride ?? (await import('../../vendor/db/promo.mjs'))) : null;
    const done = await stitch.onSignedUp(driver, {
      door: provider,
      userId,
      email,
      workspaceId: signedUpWorkspaceId,
      cookie,
      pendingScanId,
      promo,
    }, {
      redeemPromo: promoLib ? async (p) => {
        const r = await promoLib.redeemPromo(driver, p);
        return r.ok ? 'applied' : r.reason;
      } : undefined,
      // Inline in the sign-in redirect, so held to 2 s (review of #1842, M4); its failure is alarmed, the sign-in stands.
      tool: await stitch.affiliateToolFor(driver, process.env, fetch, INLINE_TOOL_TIMEOUT_MS),
      onError: async (error, step) => {
        console.error(`sign-up ${step} not done (sign-in stands):`, error);
        await alarm(error, step === 'attribution' ? 'signup_stitch' : `signup_${step}`);
      },
    });
    cohort = done.cohort;
    promoStatus = done.promoStatus;
  } catch (error) {
    console.error('sign-up module failed (sign-in stands):', error);
    await alarm(error, 'signup_stitch');
  }

  // The dogfood funnel's conversion (packages/db/src/signup-conversion.ts), in
  // the visit the tag has open (GRW-2). Never throws. A sign-up that is not
  // counted is loud: ingest refused anywhere, no key in production only
  // (staging and previews carry none by design). The owner's own stays quiet.
  if (origin) {
    const sessionId = stitch.sessionIdFrom(cookie);
    const counted = await stitch.sendSignupConversion({ env: process.env, origin, userId, anonymousId, sessionId, provider, db: driver });
    if (counted === 'failed' || (counted === 'no_key' && isProduction())) {
      await alarm(new Error(`signup conversion not recorded: ${counted}`), 'signup_conversion');
    }
  }

  if (!pendingScanId) return { cohort, promoStatus };
  const outcome = await claimWithinBudget(pool, signedUpWorkspaceId, pendingScanId);
  try {
    await stitch.recordClaimOutcome(driver, { userId, status: outcome.status, taskId: outcome.taskId });
  } catch (error) {
    console.error('claim outcome not recorded (sign-in stands):', error);
  }
  return { cohort, promoStatus };
}

/** CVL-617 (owner 2026-10-30, "count once on first landing"): the mark a new Google or GitHub account lands with. The
 *  app spends it on its first signed-in landing and sends the Google Ads Sign-up conversion once
 *  (apps/web/src/dashboard/internals/signup-event.js sendFirstLandingSignup, same name). Not HttpOnly: the app's own
 *  script reads and clears it; it carries no identity, only "this browser just created its account". `__Host-` (Path=/,
 *  Secure, no Domain): a subdomain cannot plant one the app's clear would miss. 30 days, Ads' click window: a sign-up
 *  begun from an app connect (/oauth/authorize, /app/device, /shopify/link) still counts when it first opens /app. */
export const ADS_SIGNUP_COOKIE = '__Host-cvl_ads_signup';
export const adsSignupCookieHeader = () => `${ADS_SIGNUP_COOKIE}=1; Path=/; Max-Age=2592000; SameSite=Lax; Secure`;

// --- a ?promo= link, redeemed at the callback (admin A3, 0255) ---------------

let promoOverride = null;

/** Test seam: inject the promo module ({ redeemPromo }) — null to restore. */
export function setPromoRuntimeForTesting(injected) {
  promoOverride = injected;
}

/**
 * Redeem a parked `?promo=` code for the account this person owns, through the
 * ONE validator (`packages/db/src/promo.ts`, vendored). Door 'link': a vanity
 * code is refused here (only a signed-in owner may type one in Billing).
 * Returns 'applied' or the refusal's word; never throws, never blocks sign-in.
 */
export async function redeemPromoAtSignIn({ userId, code }) {
  const pool = getPool();
  if (!pool) return 'unavailable';
  try {
    const lib = promoOverride ?? (await import('../../vendor/db/promo.mjs'));
    const driver = pgDriver(pool);
    const [acct] = await driver.query('select id from billing_accounts where owner_user_id = $1', [userId]);
    if (!acct) return 'no_account';
    const done = await lib.redeemPromo(driver, { code, billingAccountId: acct.id, via: 'link', actorUserId: userId });
    return done.ok ? 'applied' : done.reason;
  } catch (error) {
    console.error('promo at sign-in failed (sign-in stands):', error);
    await alarm(error, 'promo_link');
    return 'failed';
  }
}

/** MVP launch S9: the same failure, to Sentry. Lazy for the reason above; never throws. */
async function alarm(error, lane) {
  try {
    if (stitchOverride?.alarm) return await stitchOverride.alarm(error, lane);
    const { captureAndSend } = await import('../../vendor/db/server-errors.mjs');
    await captureAndSend('web', error, { lane });
  } catch { /* the reporter must never be the second outage */ }
}

/**
 * The sign-in gate. Returns { allowed: boolean }.
 * H4 (SPEED-SCALE-BUILD): no door opens on an address the provider has not
 * confirmed — OWNER_EMAIL included, since its door is the address itself.
 * `member` (CVL-716(g)): this request's own hasMembership answer for userId, when the caller already read it (the
 * callback's sign-up check); omitted, the gate reads it. Server-side only, never anything the browser sent.
 */
export async function gateSignIn({ userId, email, emailConfirmed, member }) {
  if (emailConfirmed !== true) return { allowed: false };
  if (isOwnerEmail(email)) return { allowed: true };
  if (typeof member === 'boolean' ? member : await hasMembership(userId)) return { allowed: true };
  return { allowed: false };
}
