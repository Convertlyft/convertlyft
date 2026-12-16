import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * The pending-signup row (open signup, DESIGN.md §7.3).
 *
 * The account may exist unverified; the workspace may not. So provisioning
 * happens when the link is followed, not when the form is submitted, and this
 * module is the only thing that carries state across that gap — including the
 * browser's timezone (D21), which cannot be re-asked for later.
 *
 * The secret is mailed once. The row holds its sha256 and nothing else, so a
 * database read does not hand anyone a working link for every pending account —
 * the same posture as `api_tokens.secret_hash`.
 */

/** How long a link lives. Older than this is a link somebody found. */
export const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface IssuedVerification {
  /** The secret that goes in the link. Never stored, never logged. */
  token: string;
  expiresAt: Date;
}

export interface CreateVerificationInput {
  userId: string;
  email: string;
  /** What the browser reported at signup, already normalized. null = none. */
  timezone: string | null;
  /** The invite LINK secret, if they arrived on one. Carried for the same
   *  reason as the timezone: the claim can only happen once the address is
   *  proved, and by then the link is gone. */
  inviteToken?: string | null;
  /** CVL-587: a ?promo= code and the affiliate's code the SIGN-UP browser carried, for the same reason. */
  promoCode?: string | null;
  affiliateCode?: string | null;
  /** CVL-879: the sign-up browser's cvl_visitor and open cvl_sid (signup-stitch.ts), because the link is often opened in
   *  another browser. Already validated (anonymousIdFrom, sessionIdFrom). */
  anonymousId?: string | null;
  sessionId?: string | null;
  /**
   * CVL-587 (review of #1842, H1 and r2): a link sent AGAIN to an unconfirmed account keeps the codes of the link it
   * replaces, never the asking request's affiliate code: anyone can ask for an address's link again, and their
   * affiliate cookie must not become the account's for good. A ?promo= code is kept the same way; only when the
   * pending link holds none does this request's promoCode ride (a sign-up asked again with the code the page promised).
   * affiliateCode is ignored then.
   * CVL-879: the same for the visitor: the pending link's anonymousId, never the asker's, and no visit (the asking
   * browser's is not the sign-up's, and the sign-up's is over by now or soon).
   */
  keepPendingCodes?: boolean;
}

/**
 * Issue a link. ONE LIVE LINK PER ACCOUNT: any earlier unconsumed row for this
 * account is spent first, so a "resend" press does not leave a second working
 * credential in an inbox.
 */
export async function createEmailVerification(
  db: PgDriver,
  input: CreateVerificationInput,
): Promise<IssuedVerification> {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);
  await db.transaction(async (tx) => {
    let codes = {
      promo: input.promoCode ?? null,
      affiliate: input.affiliateCode ?? null,
      visitor: input.anonymousId ?? null,
      session: input.sessionId ?? null,
    };
    if (input.keepPendingCodes) {
      const [pending] = await tx.query<{ promo_code: string | null; affiliate_code: string | null; anonymous_id: string | null }>(
        `SELECT promo_code, affiliate_code, anonymous_id FROM email_verifications
          WHERE user_id = $1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`,
        [input.userId],
      );
      codes = {
        promo: pending?.promo_code ?? input.promoCode ?? null,
        affiliate: pending?.affiliate_code ?? null,
        visitor: pending?.anonymous_id ?? null,
        session: null,
      };
    }
    await tx.exec(
      'UPDATE email_verifications SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL',
      [input.userId],
    );
    await tx.exec(
      `INSERT INTO email_verifications
         (token_hash, user_id, email, timezone, invite_token, expires_at, promo_code, affiliate_code, anonymous_id, session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        hashToken(token),
        input.userId,
        input.email,
        input.timezone,
        input.inviteToken ?? null,
        expiresAt.toISOString(),
        codes.promo,
        codes.affiliate,
        codes.visitor,
        codes.session,
      ],
    );
  });
  return { token, expiresAt };
}

export type ConsumedVerification =
  | {
      ok: true;
      userId: string;
      email: string;
      timezone: string | null;
      inviteToken: string | null;
      promoCode: string | null;
      affiliateCode: string | null;
      /** CVL-879: the sign-up browser's visitor, and its visit only while the tag would still continue it. */
      anonymousId: string | null;
      sessionId: string | null;
    }
  /**
   * ONE SHAPE FOR EVERY REFUSAL. Expired, already used, never issued and
   * malformed are indistinguishable from outside — the same anti-oracle rule
   * the invite-gated signup was written to (`signup/route.ts:24-31`). A caller
   * holding a token must not be able to learn which of the four it is holding.
   */
  | { ok: false };

/**
 * Spend the link. The UPDATE carries the whole condition, so two simultaneous
 * clicks cannot both succeed: the second one matches zero rows.
 */
export async function consumeEmailVerification(
  db: PgDriver,
  token: string,
): Promise<ConsumedVerification> {
  if (!TOKEN_PATTERN.test(token)) return { ok: false };
  const rows = await db.query<{
    user_id: string;
    email: string;
    timezone: string | null;
    invite_token: string | null;
    promo_code: string | null;
    affiliate_code: string | null;
    anonymous_id: string | null;
    session_id: string | null;
  }>(
    `UPDATE email_verifications
        SET consumed_at = now()
      WHERE token_hash = $1
        AND consumed_at IS NULL
        AND expires_at > now()
      RETURNING user_id, email, timezone, invite_token, promo_code, affiliate_code, anonymous_id,
                -- CVL-879: the visit only within the tag's 30 minutes idle (signup-stitch.ts) of the sign-up; later
                -- the visit is over, and joining it would stretch it to this press.
                CASE WHEN created_at > now() - interval '30 minutes' THEN session_id END AS session_id`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return { ok: false };
  return {
    ok: true,
    userId: row.user_id,
    email: row.email,
    timezone: row.timezone,
    inviteToken: row.invite_token,
    promoCode: row.promo_code,
    affiliateCode: row.affiliate_code,
    anonymousId: row.anonymous_id,
    sessionId: row.session_id,
  };
}

/**
 * CVL-400 (owner 2026-10-21): put a spent link back when what it started could not finish — the
 * workspace was not created — so pressing the same link again completes it. Only an unexpired
 * link; a newer link for the account (a resend) has already spent this one for good.
 */
/** Returns how many links were put back: 0 when expired, superseded or unknown. */
export async function restoreEmailVerification(db: PgDriver, token: string): Promise<number> {
  if (!TOKEN_PATTERN.test(token)) return 0;
  const back = await db.query(
    `UPDATE email_verifications SET consumed_at = NULL
      WHERE token_hash = $1 AND expires_at > now()
        AND NOT EXISTS (SELECT 1 FROM email_verifications newer
                         WHERE newer.user_id = email_verifications.user_id AND newer.created_at > email_verifications.created_at)
      RETURNING 1`,
    [hashToken(token)],
  );
  return back.length;
}

/** CVL-400: does a link NEWER than this one exist for its account — the same test the restore uses. */
export async function newerEmailVerificationExists(db: PgDriver, token: string): Promise<boolean> {
  if (!TOKEN_PATTERN.test(token)) return false;
  const rows = await db.query(
    `SELECT 1 FROM email_verifications mine JOIN email_verifications newer
         ON newer.user_id = mine.user_id AND newer.created_at > mine.created_at
      WHERE mine.token_hash = $1 LIMIT 1`,
    [hashToken(token)],
  );
  return rows.length > 0;
}

/**
 * CVL-612 P-01/P-02: what a live link confirms, read WITHOUT spending it, so the link page can say which address it
 * confirms (an attacker can send someone their own pending link) and whether an invite rides it, before the press.
 * The press's one answer for every dead link: unknown, spent and expired all read `{ ok: false }`.
 */
export async function peekEmailVerification(
  db: PgDriver,
  token: string,
): Promise<{ ok: true; email: string; inviteToken: string | null } | { ok: false }> {
  if (!TOKEN_PATTERN.test(token)) return { ok: false };
  const [row] = await db.query<{ email: string; invite_token: string | null }>(
    `SELECT email, invite_token FROM email_verifications
      WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now()`,
    [hashToken(token)],
  );
  return row ? { ok: true, email: row.email, inviteToken: row.invite_token } : { ok: false };
}
