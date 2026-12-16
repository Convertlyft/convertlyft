/**
 * THE SIGNUP STITCH (SEO-1 story 34; I4 §3 seams S7 and S10; migration 0186).
 *
 * The OAuth callback is same-origin on convertlyft.example, and the tag writes its
 * identity cookies on the registrable domain with SameSite=Lax (tracker.ts
 * writeCookie), so the top-level GET that lands on the callback carries them.
 * That one request is the only moment an anonymous browser and the account it
 * just created are both in hand. Missing it is permanent: nothing afterwards
 * can say which visitor became which account.
 *
 * What lives here, and why in packages/db rather than beside the callback:
 * two doors call it — the OAuth callback (staging/api/_lib/gate.mjs, through
 * the bundle `scripts/build-staging.mjs` emits into staging/vendor/db) and the
 * password login (.archive/web/app/api/auth/login/route.ts, through
 * @convertlyft/db). One cookie reader and one SQL statement each, never a copy
 * per door — the copy is where the drift that made the archived heatmap route
 * drop four columns came from.
 *
 * NOTHING THE BROWSER SENDS IS BELIEVED BEYOND ITS SHAPE. A cookie is the
 * visitor's to write; these readers only refuse what our tag could not have
 * written. The value is a pseudonymous browser id (I3 class C1) that this row
 * links to an account (C2) — that link is the whole purpose, and it is stored
 * in `public`, never in the corpus, which holds no person-level data (I4 C1).
 */
import type { PgDriver } from './driver';
import { isFlagOn } from './runtime-flags';

// Both doors already load this module, so the sign-up conversion rides it.
export * from './signup-conversion';

/** The tag's names (packages/tracker/src/tracker.ts VISITOR_COOKIE, FIRST_TOUCH_COOKIE; SESSION_COOKIE below). */
const VISITOR_COOKIE = 'cvl_visitor';
const FIRST_TOUCH_COOKIE = 'cvl_ft';

/** crypto.randomUUID's shape — and the tag's fallback uuid() writes the same. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The first touch's limits. The tag writes at most the 5 UTM keys, the click
 * ids, `ft_referrer` and `ft_landing`, each value cut at 255 (paramsFrom,
 * scrubUrl). Anything past these bounds was not written by the tag, so it is
 * dropped rather than stored as if it were acquisition data.
 */
const FT_MAX_KEYS = 32;
const FT_MAX_VALUE = 512;
const FT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** One cookie's raw value from a Cookie header, by exact name; null when absent. */
function cookieValue(header: string | null | undefined, name: string): string | null {
  if (typeof header !== 'string' || header === '') return null;
  const prefix = `${name}=`;
  for (const part of header.split(';')) {
    const pair = part.trim();
    if (pair.startsWith(prefix)) return pair.slice(prefix.length);
  }
  return null;
}

/** The `cvl_visitor` id the tag minted, or null — never a value of any other shape. */
export function anonymousIdFrom(cookieHeader: string | null | undefined): string | null {
  const value = cookieValue(cookieHeader, VISITOR_COOKIE);
  return value !== null && UUID_RE.test(value) ? value : null;
}

/** The tag's session cookie and its limits (tracker.ts SESSION_COOKIE, SESSION_MAX_IDLE_MS, SESSION_MAX_AGE_MS). */
const SESSION_COOKIE = 'cvl_sid';
const SESSION_MAX_IDLE_MS = 30 * 60 * 1000;
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A browser clock this far ahead is believed; further ahead, the stamp is not one the tag wrote honestly. */
const SESSION_MAX_SKEW_MS = 5 * 60 * 1000;
/** `<sid>.<last>.<mint>`, or `<sid>.<last>` from an older tag (validate-ingest.ts SESSION_COOKIE_VALUE). */
const SESSION_VALUE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d+)(?:\.(\d+))?$/i;

/**
 * The visit the tag has open in this browser (GRW-2): the `cvl_sid` id while
 * the tag would still continue it — under 30 minutes idle and 24 hours from
 * mint, its own rules. Null for anything else, so a sign-up never lands in a
 * visit the tag had already closed. A stamp more than 5 minutes in the future
 * is refused, so a negative age cannot pass.
 */
export function sessionIdFrom(cookieHeader: string | null | undefined, now: number = Date.now()): string | null {
  const value = cookieValue(cookieHeader, SESSION_COOKIE);
  const m = value === null ? null : SESSION_VALUE_RE.exec(value);
  if (!m) return null;
  const last = Number(m[2]);
  const mint = m[3] === undefined ? last : Number(m[3]);
  if (last - now > SESSION_MAX_SKEW_MS || mint - now > SESSION_MAX_SKEW_MS) return null;
  return now - last < SESSION_MAX_IDLE_MS && now - mint < SESSION_MAX_AGE_MS ? m[1]! : null;
}

/**
 * The `cvl_ft` snapshot, decoded exactly as the tag encoded it
 * (`encodeURIComponent(JSON.stringify(ft))`), keeping only string entries the
 * tag could have written. Null for no cookie, garbage, or nothing left.
 */
export function firstTouchFrom(cookieHeader: string | null | undefined): Record<string, string> | null {
  const raw = cookieValue(cookieHeader, FIRST_TOUCH_COOKIE);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(raw));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out: Record<string, string> = {};
  let kept = 0;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (kept >= FT_MAX_KEYS) break;
    if (!FT_KEY_RE.test(key) || typeof value !== 'string' || value.length > FT_MAX_VALUE) continue;
    out[key] = value;
    kept += 1;
  }
  return kept > 0 ? out : null;
}

/**
 * "Any browser that ever logs in as one is internal from then on" (Q20).
 *
 * Called at EVERY sign-in by both doors. The membership test is in the
 * statement itself, through `is_internal_account()` (0186) over the committed
 * list (corpus.internal_users, 0177), so there is no second list in code to
 * drift from it. The first sign-in is kept; later ones change nothing. Returns
 * whether this call tagged the browser.
 */
export async function tagInternalVisitor(
  db: PgDriver,
  input: { userId: string; anonymousId: string | null },
): Promise<boolean> {
  if (!input.anonymousId || !UUID_RE.test(input.anonymousId)) return false;
  const rows = await db.query<{ anonymous_id: string }>(
    `insert into internal_visitors (anonymous_id, user_id)
     select $1, $2::uuid
      where public.is_internal_account($2::uuid)
     on conflict (anonymous_id) do nothing
     returning anonymous_id`,
    [input.anonymousId, input.userId],
  );
  return rows.length > 0;
}

/** CVL-587: every door that makes an account. MCP signs up through the app's sign-in, so it is Google or GitHub. */
export type SignupDoor = 'google' | 'github' | 'email';

export interface SignupAttributionInput {
  userId: string;
  workspaceId: string;
  provider: SignupDoor;
  anonymousId: string | null;
  firstTouch: Record<string, string> | null;
  pendingScanId: string | null;
}

/**
 * The attribution row, written once per account: the first write wins, and a
 * second call (a retried callback) changes nothing and returns null.
 *
 * The cohort is decided IN the insert, at write time, from the two facts that
 * exist at that moment: the account is on the committed list, or this browser
 * already signed in as an account that is.
 */
export async function recordSignupAttribution(
  db: PgDriver,
  input: SignupAttributionInput,
): Promise<{ cohort: 'internal' | 'external' } | null> {
  const rows = await db.query<{ cohort: 'internal' | 'external' }>(
    `insert into signup_attributions
       (user_id, workspace_id, provider, anonymous_id, first_touch, pending_scan_id, cohort)
     values ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6,
       case when public.is_internal_account($1::uuid)
              or exists (select 1 from internal_visitors where $4::text is not null and anonymous_id = $4::text)
            then 'internal' else 'external' end)
     on conflict (user_id) do nothing
     returning cohort`,
    [
      input.userId,
      input.workspaceId,
      input.provider,
      input.anonymousId,
      input.firstTouch === null ? null : JSON.stringify(input.firstTouch),
      input.pendingScanId,
    ],
  );
  return rows[0] ? { cohort: rows[0].cohort } : null;
}

/** The claim made in the callback: its status word and the follow-up crawl's run id. */
export async function recordClaimOutcome(
  db: PgDriver,
  input: { userId: string; status: string; taskId: string | null },
): Promise<void> {
  await db.exec(
    `update signup_attributions set claim_status = $2, claim_task_id = $3 where user_id = $1::uuid`,
    [input.userId, input.status, input.taskId],
  );
}

/**
 * CVL-586 (owner Q21, 2026-11-08: Refgrow out, OpenPartner in): the click the visitor came from. OpenPartner's router
 * (partners.convertlyft.example/r/<code>, where /go/<code> redirects, staging/vercel.json) sets `_cref` on .convertlyft.example
 * for 90 days; its value is the click's id. The 30-day window is OpenPartner's program setting (AFFILIATE_TERMS).
 */
export const AFFILIATE_COOKIE = '_cref';
/** A click id as the router mints it (a ULID: 26 Crockford base-32 capitals). Anything else was not written by it. */
const AFFILIATE_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The click id the visitor came with, or null — never a value of any other shape. */
export function affiliateCodeFrom(cookieHeader: string | null | undefined): string | null {
  const value = cookieValue(cookieHeader, AFFILIATE_COOKIE);
  return value !== null && AFFILIATE_CODE_RE.test(value) ? value : null;
}

/** What the tool did with a sign-up: credited it to its click, or refused (owner Q12 self-referral; a click it lacks). */
export type ToolAnswer = 'credited' | 'self_referral' | 'unknown_click';

/**
 * The affiliate tool, told of a sign-up it should credit (openPartnerTool; a fake in tests; null while it is off).
 * `userId` is the billing account's id: the one id OpenPartner knows the customer by, here and on the Stripe Customer.
 */
export interface AffiliateTool {
  signup(p: { email: string; code: string; userId: string }): Promise<ToolAnswer>;
}

export type AffiliateOutcome = 'attached' | 'none' | 'already' | 'previously_paid' | 'self_referral' | 'unknown_click';

/**
 * Keep the affiliate on the account: once (compare-and-set on null, so a retried call or a later click never moves
 * it) and never on an account that has paid before (Q8: an affiliate earns on new customers only).
 * ponytail: "paid before" is a paid invoice on file (last_paid_invoice_created, 0446); a Shopify-billed account has none.
 */
export async function attachAffiliate(db: PgDriver, workspaceId: string, code: string): Promise<AffiliateOutcome> {
  const set = await db.query<{ id: string }>(
    `update billing_accounts a set affiliate_code = $2, affiliate_code_at = now()
      where a.id = (select billing_account_id from workspaces where id = $1::uuid)
        and a.affiliate_code is null and a.last_paid_invoice_created is null
      returning a.id`,
    [workspaceId, code],
  );
  if (set.length > 0) return 'attached';
  const [a] = await db.query<{ code: string | null; paid: string | null }>(
    `select a.affiliate_code as code, a.last_paid_invoice_created::text as paid
       from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1::uuid`,
    [workspaceId],
  );
  return a?.code ? 'already' : a?.paid ? 'previously_paid' : 'none';
}

/**
 * CVL-586: the tool refused the sign-up, so the account keeps no affiliate: its Checkout then names none
 * (plan-metadata.ts, billing-routes.ts), and OpenPartner has no click to credit. Only the code this sign-up kept.
 */
async function detachAffiliate(db: PgDriver, billingAccountId: string, code: string): Promise<void> {
  await db.exec(
    `update billing_accounts set affiliate_code = null, affiliate_code_at = null where id = $1::uuid and affiliate_code = $2`,
    [billingAccountId, code],
  );
}

export interface SignedUp {
  door: SignupDoor;
  userId: string;
  email: string;
  /** The workspace this sign-up created. */
  workspaceId: string;
  /** The request's Cookie header (the browser that finished the sign-up). */
  cookie: string;
  pendingScanId: string | null;
  /** A ?promo= code the sign-up carried, or null. */
  promo: string | null;
  /**
   * The email door: the affiliate code the SIGN-UP browser carried, used only when the browser finishing the sign-up
   * has none of its own (the link opened on another device). Its own cookie wins (review of #1842, H1).
   */
  affiliateCode?: string | null;
}

export interface SignedUpDeps {
  /** The one promo validator (promo.ts redeemPromo, door 'link'), answering 'applied' or its refusal's word. */
  redeemPromo?: (p: { code: string; billingAccountId: string; via: 'link'; actorUserId: string }) => Promise<string>;
  tool?: AffiliateTool | null;
  /**
   * Run the tool's call after the answer instead of inside it (review of #1842, M4: the email route's afterResponse).
   * Without it the call runs inline, bounded by the tool's own timeout.
   */
  defer?: (task: () => Promise<void>) => void | Promise<void>;
  /** Where a step's failure goes (the door's alarm); it never costs the sign-up. */
  onError?: (error: unknown, step: 'attribution' | 'promo' | 'affiliate' | 'tool') => void | Promise<void>;
}

/**
 * CVL-587: THE ONE SIGN-UP MODULE. Every door calls it with what it has, once the account and its workspace exist:
 * the attribution row (the cohort is decided in it), a ?promo= code through the one validator, and the affiliate the
 * visitor came from — kept on the account and told to the tool. Each step fails alone (to `onError`); the person
 * always lands.
 */
export async function onSignedUp(
  db: PgDriver,
  input: SignedUp,
  deps: SignedUpDeps = {},
): Promise<{ cohort: 'internal' | 'external' | null; promoStatus: string | null; affiliate: AffiliateOutcome }> {
  const fail = async (error: unknown, step: Parameters<NonNullable<SignedUpDeps['onError']>>[1]) => {
    try { await deps.onError?.(error, step); } catch { /* the alarm itself never costs the sign-up */ }
  };
  let cohort: 'internal' | 'external' | null = null;
  try {
    cohort = (await recordSignupAttribution(db, {
      userId: input.userId,
      workspaceId: input.workspaceId,
      provider: input.door,
      anonymousId: anonymousIdFrom(input.cookie),
      firstTouch: firstTouchFrom(input.cookie),
      pendingScanId: input.pendingScanId,
    }))?.cohort ?? null;
  } catch (error) {
    await fail(error, 'attribution');
  }

  let promoStatus: string | null = null;
  if (input.promo) {
    try {
      const [acct] = await db.query<{ id: string }>('select billing_account_id as id from workspaces where id = $1::uuid', [input.workspaceId]);
      promoStatus = !acct?.id ? 'no_account' : deps.redeemPromo
        ? await deps.redeemPromo({ code: input.promo, billingAccountId: acct.id, via: 'link', actorUserId: input.userId })
        : 'unavailable';
    } catch (error) {
      promoStatus = 'failed';
      await fail(error, 'promo');
    }
  }

  const code = affiliateCodeFrom(input.cookie) ?? (input.affiliateCode && AFFILIATE_CODE_RE.test(input.affiliateCode) ? input.affiliateCode : null);
  let affiliate: AffiliateOutcome = 'none';
  if (code) {
    try {
      affiliate = await attachAffiliate(db, input.workspaceId, code);
    } catch (error) {
      await fail(error, 'affiliate');
    }
    // Told only of an account it may credit: kept now, never paid before (attachAffiliate), so an account that has
    // paid is never identified and OpenPartner can never commission it.
    if (affiliate === 'attached' && deps.tool) {
      const tool = deps.tool;
      const tell = async () => {
        try {
          const [acct] = await db.query<{ id: string }>('select billing_account_id as id from workspaces where id = $1::uuid', [input.workspaceId]);
          if (!acct?.id) return;
          const answer = await tool.signup({ email: input.email, code, userId: acct.id });
          if (answer !== 'credited') {
            await detachAffiliate(db, acct.id, code);
            affiliate = answer;
          }
        } catch (error) {
          await fail(error, 'tool');
        }
      };
      if (deps.defer) await deps.defer(tell);
      else await tell();
    }
  }
  return { cohort, promoStatus, affiliate };
}

/** CVL-587: telling the tool of each sign-up is off until the owner turns it on (runtime_flags, default off). */
export const AFFILIATE_SIGNUP_FLAG = 'affiliate_signups';
/** OpenPartner's API on our self-hosted partner portal (CVL-586: one host, path-routed; /api is the api service). */
export const OPENPARTNER_API = 'https://partners.convertlyft.example/api';
/** A call run after the answer may take this long; one inside a sign-in redirect is given less (the door says). */
export const AFFILIATE_TOOL_TIMEOUT_MS = 5_000;

/**
 * Free-mail domains: a shared one says nothing about who owns an address, so only the exact mailbox matches there.
 * ponytail: the big consumer providers only; a partner on a small free-mail host who refers themselves under another
 * address there is caught by the 30-day hold and the owner's review, not here.
 */
const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de', 'gmx.net',
  'mail.com', 'yandex.com', 'yandex.ru', 'zoho.com', 'hey.com', 'fastmail.com', 'tutanota.com', 'qq.com', '163.com', 'web.de',
]);

/** The mailbox an address reaches: lower case, `+tag` dropped, Gmail's dots dropped (as scan-report-email.ts mailbox). */
function mailboxOf(email: string): { local: string; domain: string } {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at <= 0) return { local: e, domain: '' };
  let domain = e.slice(at + 1);
  let local = e.slice(0, at).split('+')[0]!;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.split('.').join('');
  return { local, domain };
}

/**
 * CVL-586 (owner Q12): a sign-up refers itself when the person signing up is the click's partner: the same mailbox, or
 * the same domain when that domain is not free mail (a colleague's sign-up is the partner's own company).
 */
export function isSelfReferral(signerEmail: string, partnerEmail: string): boolean {
  const a = mailboxOf(signerEmail);
  const b = mailboxOf(partnerEmail);
  if (a.domain === '' || b.domain === '') return false;
  if (a.local === b.local && a.domain === b.domain) return true;
  return a.domain === b.domain && !FREE_MAIL.has(a.domain);
}

/**
 * OpenPartner (CVL-586), our self-hosted affiliate program. For a sign-up that came from a partner's click:
 *   1. GET /clicks/<code>/partner: whose click it is (a key scoped partners:read, OPENPARTNER_API_KEY);
 *   2. a self-referral is refused, and so is a click OpenPartner does not have;
 *   3. POST /attribution/identify: the click is stitched to the billing account's id, the id the account's Stripe
 *      Customer carries (openpartner_user_id), so its paid invoices are credited to that click;
 *   4. POST /attribution/events: the sign-up itself, once per account (externalEventId), so the partner sees it.
 * The whole exchange is held to one deadline, abandoned even by a fetch that ignores its signal.
 */
export function openPartnerTool(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = AFFILIATE_TOOL_TIMEOUT_MS,
  base: string = OPENPARTNER_API,
): AffiliateTool {
  return {
    async signup({ email, code, userId }) {
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(new Error(`openpartner signup: no answer in ${timeoutMs} ms`));
        }, timeoutMs);
      });
      const call = (path: string, body?: unknown) =>
        Promise.race([
          fetchImpl(`${base}${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            signal: abort.signal,
            headers: { Authorization: `Bearer ${apiKey}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
          timedOut,
        ]);
      try {
        const who = await call(`/clicks/${encodeURIComponent(code)}/partner`);
        if (who.status === 404) return 'unknown_click';
        if (!who.ok) throw new Error(`openpartner click lookup refused: ${who.status}`);
        const partner = (await Promise.race([who.json(), timedOut])) as { email?: unknown };
        if (typeof partner.email !== 'string') throw new Error('openpartner click lookup: no partner email');
        if (isSelfReferral(email, partner.email)) return 'self_referral';
        const stitched = await call('/attribution/identify', { cref: code, userId });
        if (!stitched.ok) throw new Error(`openpartner identify refused: ${stitched.status}`);
        const signup = await call('/attribution/events', { userId, type: 'signup', externalEventId: `cvl-signup-${userId}` });
        if (!signup.ok) throw new Error(`openpartner signup event refused: ${signup.status}`);
        return 'credited';
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The tool for this request: on only with the flag and an OpenPartner key (OPENPARTNER_API_KEY, op_…); otherwise null. */
export function affiliateToolFrom(
  env: Record<string, string | undefined>,
  flagOn: boolean,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = AFFILIATE_TOOL_TIMEOUT_MS,
): AffiliateTool | null {
  const key = env.OPENPARTNER_API_KEY?.trim();
  return flagOn && key?.startsWith('op_') ? openPartnerTool(key, fetchImpl, timeoutMs) : null;
}

/** The tool for a door's request: affiliate_signups read through `db`'s flag reader, the key from `env`. */
export async function affiliateToolFor(
  db: PgDriver,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = AFFILIATE_TOOL_TIMEOUT_MS,
): Promise<AffiliateTool | null> {
  return affiliateToolFrom(env, await isFlagOn(db as never, AFFILIATE_SIGNUP_FLAG), fetchImpl, timeoutMs);
}
