/**
 * CVL-567 (owner, 2026-10-29) — THE FREE SCAN'S EMAIL OPENS A FREE ACCOUNT. Behind SCAN_EMAIL_ACCOUNT_FLAG (default OFF).
 *
 * The "email me when it is ready" email (scan-report-email.ts) carries one link that opens a free account for the
 * address it went to, with the scan in it. The rules (Orch, plan approval 2026-11-01), each one tested:
 *   - a link is minted ONLY by the cron, as it sends a scan_report_emails row: the public box gains no new way to send
 *     mail;
 *   - the account is made only on the PRESS (POST /api/auth/scan-account), never on a GET: holding the inbox is the
 *     proof, and a link scanner that follows the email's link spends nothing (the token rides the URL fragment);
 *   - the link works once (spent in one statement) and for LINK_HOURS;
 *   - it is bound at mint to that address and that scan: the token is random, only its hash is stored, and the spend
 *     answers with the stored address and scan, never anything from the request;
 *   - a press that spent the link and then could not finish puts it back, at most MAX_FAILED_PRESSES - 1 times; then
 *     it stays spent (dead).
 * Migration 0540 holds the rows and their retention.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';

/** runtime_flags row that turns the link on: the cron mints and the press door answers only while it is on. */
export const SCAN_EMAIL_ACCOUNT_FLAG = 'scan_email_account';
/** How long a link works after its email is sent. */
export const LINK_HOURS = 24;
/** Presses that spent a link and then failed; the last one leaves it dead. */
export const MAX_FAILED_PRESSES = 3;

/** The token's shape: 64 hex characters; nothing else is looked up. */
const TOKEN_RE = /^[0-9a-f]{64}$/;
export const scanAccountTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
const hashOf = (token: unknown): string | null =>
  typeof token === 'string' && TOKEN_RE.test(token) ? scanAccountTokenHash(token) : null;

/**
 * The cron's token for one scan_report_emails row: the same on every pass, so a send retried after a lost answer
 * (same Idempotency-Key) carries the same link, byte for byte, and the email that did arrive keeps a live link (review
 * of #1939). An HMAC under a secret the job holds: the stored row id alone never gives it.
 */
export const scanAccountTokenFor = (key: string, emailRowId: string): string =>
  createHmac('sha256', key).update(`scan-account-link/${emailRowId}`).digest('hex');

/** The link for (email, scan) with this token (random unless given): the token, which only the email carries. A token
 *  minted before is left as it is (used or not), never renewed. */
export async function mintScanAccountLink(db: PgDriver, email: string, scanId: string, token: string = randomBytes(32).toString('hex')): Promise<string> {
  await db.exec(
    `insert into scan_account_links (token_hash, email, scan_id, expires_at)
     values ($1, $2, $3, now() + make_interval(hours => $4))
     on conflict (token_hash) do nothing`,
    [scanAccountTokenHash(token), email, scanId, LINK_HOURS],
  );
  return token;
}

/** The link of an email whose address the provider refused: gone, so no live link exists for a message nobody received. */
export async function dropScanAccountLink(db: PgDriver, token: string): Promise<void> {
  await db.exec('delete from scan_account_links where token_hash = $1', [scanAccountTokenHash(token)]);
}

/** The cron's retention: every link past its expiry, used or not, address and all. */
export async function forgetExpiredScanAccountLinks(db: PgDriver): Promise<number> {
  const gone = await db.query<{ n: number }>(
    'with d as (delete from scan_account_links where expires_at < now() returning 1) select count(*)::int as n from d',
  );
  return gone[0]?.n ?? 0;
}

/** Which address a live link is for, masked ("j***@example.com"), without spending it; null for a dead link. A read. */
export async function peekScanAccountLink(db: PgDriver, token: unknown): Promise<string | null> {
  const hash = hashOf(token);
  if (!hash) return null;
  const rows = await db.query<{ email: string }>(
    'select email from scan_account_links where token_hash = $1 and used_at is null and expires_at > now() and email is not null',
    [hash],
  );
  return rows[0] ? maskEmail(rows[0].email) : null;
}

/**
 * Spends a live link, once, in one statement: its stored address and scan, or null when it is unknown, used or
 * expired (one answer for all three). The address is cleared from the row in the same statement.
 */
export interface SpentScanAccountLink {
  email: string;
  scanId: string;
  /** The account an earlier failed press of this link made, or null. */
  userId: string | null;
}

export async function spendScanAccountLink(db: PgDriver, token: unknown): Promise<SpentScanAccountLink | null> {
  const hash = hashOf(token);
  if (!hash) return null;
  const rows = await db.query<{ email: string; scan_id: string; user_id: string | null }>(
    `update scan_account_links t set used_at = now(), email = null
       from (select token_hash, email from scan_account_links where token_hash = $1) c
      where t.token_hash = c.token_hash and t.used_at is null and t.expires_at > now() and t.email is not null
      returning c.email, t.scan_id, t.user_id::text as user_id`,
    [hash],
  );
  const row = rows[0];
  return row ? { email: row.email, scanId: row.scan_id, userId: row.user_id ?? null } : null;
}

/**
 * A press that spent the link and then could not finish: live again, with its address and the account it had made
 * (if any), for a retry, unless this was its MAX_FAILED_PRESSES-th failure (then it stays spent). True when put back.
 */
export async function restoreScanAccountLink(db: PgDriver, token: string, email: string, userId: string | null): Promise<boolean> {
  const rows = await db.query(
    `update scan_account_links set used_at = null, email = $2, user_id = coalesce($4::uuid, user_id), failures = failures + 1
      where token_hash = $1 and used_at is not null and expires_at > now() and failures + 1 < $3
      returning 1`,
    [scanAccountTokenHash(token), email, MAX_FAILED_PRESSES, userId],
  );
  return rows.length === 1;
}

/** "jane@example.com" -> "j***@example.com": enough for the person to know it is theirs, not enough to read it off. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 1 ? '***' : `${email[0]}***${email.slice(at)}`;
}

