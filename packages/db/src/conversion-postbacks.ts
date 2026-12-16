import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * CVL-156 S7/S8 — conversion postbacks to Google Ads and Meta.
 *
 * One seam, two platforms. They differ in exactly one respect that matters
 * here — the field name the dedup key travels in (`order_id` for Google's
 * Enhanced Conversions, `event_id` for Meta's CAPI) — so forking the module
 * would have duplicated a state machine to change a string.
 *
 * This module owns the DECISION and the STATE. The vendor call itself is
 * injected: transport is adapter config (CVL-109), and keeping the network out
 * of here is what lets the rules below be tested without a vendor.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * CVL-246 — NO PRODUCTION CALLER, and the reason is not neglect.
 *
 * The barrel re-exports this file and nothing in the repository imports it:
 * not a route, not a script, not another module in this package. Every export
 * appears in exactly two places, its own file and its own tests. So the
 * offline-conversion export path — the thing that closes the loop back to the
 * ad platforms — is written, tested and does not run.
 *
 * WHAT WOULD WIRE IT: **CVL-162** (Google Ads Enhanced Conversions) and
 * **CVL-163** (Meta CAPI). Both are marked Done and both carry `[BLOCKED:
 * identifier]` in their own titles, on the same gap: the tracker's identity
 * model is COOKIE-ONLY and no event field carries the identifier either
 * platform hashes. Their tickets say the owner must name which identify or
 * lead-capture surface it comes from and which event key stores it — and that
 * "no email source is inferred and no fallback identifier is substituted",
 * which is why nobody was free to wire this around the gap.
 *
 * So it is NOT deleted: it is the machinery two gated tickets will need on the
 * day that question is answered, and deleting it would mean rebuilding a state
 * machine that already exists and is tested. It is recorded here so the next
 * orphan sweep reads this instead of re-filing it, and so nobody mistakes an
 * unrun module for a running one.
 * ────────────────────────────────────────────────────────────────────────────
 */

export type PostbackPlatform = 'google_ads' | 'meta';
export type PostbackStatus = 'pending' | 'sent' | 'failed' | 'withheld';

/** Google reads the dedup key as order_id; Meta reads it as event_id. */
export const DEDUP_FIELD: Record<PostbackPlatform, 'order_id' | 'event_id'> = {
  google_ads: 'order_id',
  meta: 'event_id',
};

export const MAX_POSTBACK_ATTEMPTS = 3;

/** Why a postback is skipped when the result names no one the platform can match (kept in last_error). CVL-371: in the
 *  owner's words; NO_IDENTIFIER_START is the part every version of it shares, so older rows count the same. */
export const NO_IDENTIFIER_START = 'no identifier on this ';
export const NO_IDENTIFIER = `${NO_IDENTIFIER_START}sale, enquiry or sign-up`;

export interface ConversionRow {
  event_id: string;
  /** The identifier, from the identify() event's email (owner decision 2026-08-14). */
  email: string | null;
  /** The consent stamp the tracker put on the event. */
  consent_withheld: boolean;
  value?: number | null;
  currency?: string | null;
  occurred_at: string;
}

export interface VendorResult {
  ok: boolean;
  ack?: string;
  /** Retryable = timeout or 5xx. A 4xx is terminal and must never be retried. */
  retryable?: boolean;
  error?: string;
}

/**
 * Normalise then hash, in that order.
 *
 * Both platforms specify lowercase-and-trim before SHA-256, and skipping it is
 * the classic silent failure: ` Alice@Example.COM ` and `alice@example.com`
 * hash to different values, every push is accepted, and none of them match a
 * real user. A postback that is accepted and matches nothing looks exactly like
 * one that worked.
 */
export function hashIdentifier(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
}

export interface PostbackDecision {
  action: 'send' | 'withhold' | 'skip';
  reason: string;
  /** Present only when action is 'send'. */
  payload?: { hashed_identifier: string; dedup_key: string; dedup_field: string; value?: number | null; currency?: string | null };
}

/**
 * What should happen to this conversion, before anything is sent.
 *
 * Pure, and separate from the sending, because these are the rules an owner is
 * trusting: consent is honoured, an unidentifiable conversion is skipped rather
 * than guessed at, and the identifier is hashed before it can reach a transport.
 */
export function decidePostback(row: ConversionRow, platform: PostbackPlatform): PostbackDecision {
  if (row.consent_withheld) {
    return { action: 'withhold', reason: 'consent withheld on the event' };
  }
  if (!row.email) {
    // The owner named identify()'s email as the source. When it is absent there
    // is no fallback — substituting one would be inventing an identity for a
    // person who never gave us one, and the PRD bars it explicitly.
    return { action: 'skip', reason: NO_IDENTIFIER };
  }
  return {
    action: 'send',
    reason: 'ok',
    payload: {
      hashed_identifier: hashIdentifier(row.email),
      dedup_key: row.event_id,
      dedup_field: DEDUP_FIELD[platform],
      value: row.value ?? null,
      currency: row.currency ?? null,
    },
  };
}

interface PostbackRow {
  status: PostbackStatus;
  attempts: number;
}

async function readState(
  driver: PgDriver,
  workspaceId: string,
  eventId: string,
  platform: PostbackPlatform,
): Promise<PostbackRow | null> {
  const rows = await driver.query<PostbackRow>(
    `SELECT status, attempts FROM conversion_postbacks
      WHERE workspace_id = $1 AND event_id = $2 AND platform = $3`,
    [workspaceId, eventId, platform],
  );
  return rows[0] ?? null;
}

async function writeState(
  driver: PgDriver,
  workspaceId: string,
  eventId: string,
  platform: PostbackPlatform,
  patch: { status: PostbackStatus; attempts: number; ack?: string | null; last_error?: string | null },
): Promise<void> {
  await driver.exec(
    `INSERT INTO conversion_postbacks (workspace_id, event_id, platform, status, attempts, ack, last_error, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now())
     ON CONFLICT (workspace_id, event_id, platform)
     DO UPDATE SET status = EXCLUDED.status, attempts = EXCLUDED.attempts,
                   ack = EXCLUDED.ack, last_error = EXCLUDED.last_error, updated_at = now()`,
    [workspaceId, eventId, platform, patch.status, patch.attempts, patch.ack ?? null, patch.last_error ?? null],
  );
}

export interface PostbackOutcome {
  status: PostbackStatus | 'already_sent';
  reason: string;
  attempts: number;
}

/**
 * Push one conversion, once.
 *
 * The send state is written BEFORE the vendor call and updated after, so a
 * process that dies mid-call leaves a `pending` row with its attempt counted
 * rather than a conversion nobody knows was attempted.
 *
 * A row already `sent` is never sent again — including on a backfill re-run,
 * which is the case that actually spends a customer's money twice.
 */
export async function pushConversion(
  driver: PgDriver,
  workspaceId: string,
  row: ConversionRow,
  platform: PostbackPlatform,
  send: (payload: NonNullable<PostbackDecision['payload']>) => Promise<VendorResult>,
): Promise<PostbackOutcome> {
  const existing = await readState(driver, workspaceId, row.event_id, platform);
  if (existing?.status === 'sent') {
    return { status: 'already_sent', reason: 'this sale, enquiry or sign-up was already accepted', attempts: existing.attempts };
  }
  if (existing && existing.attempts >= MAX_POSTBACK_ATTEMPTS) {
    return { status: 'failed', reason: 'attempt limit reached', attempts: existing.attempts };
  }

  const decision = decidePostback(row, platform);
  if (decision.action !== 'send') {
    const status: PostbackStatus = decision.action === 'withhold' ? 'withheld' : 'pending';
    await writeState(driver, workspaceId, row.event_id, platform, {
      status,
      attempts: existing?.attempts ?? 0,
      last_error: decision.reason,
    });
    return { status, reason: decision.reason, attempts: existing?.attempts ?? 0 };
  }

  const attempts = (existing?.attempts ?? 0) + 1;
  // Recorded before the call: a crash between here and the response leaves a
  // pending row whose attempt is already counted, so a retry cannot loop.
  await writeState(driver, workspaceId, row.event_id, platform, { status: 'pending', attempts });

  let result: VendorResult;
  try {
    result = await send(decision.payload!);
  } catch (err) {
    result = { ok: false, retryable: true, error: err instanceof Error ? err.message : String(err) };
  }

  if (result.ok) {
    await writeState(driver, workspaceId, row.event_id, platform, {
      status: 'sent',
      attempts,
      ack: result.ack ?? 'accepted',
    });
    return { status: 'sent', reason: 'accepted by the platform', attempts };
  }

  // A 4xx is terminal — retrying a refusal spends attempts to be refused again
  // and, on some vendors, is what gets an account rate-limited.
  const terminal = result.retryable !== true || attempts >= MAX_POSTBACK_ATTEMPTS;
  await writeState(driver, workspaceId, row.event_id, platform, {
    status: terminal ? 'failed' : 'pending',
    attempts,
    last_error: result.error ?? 'vendor refused',
  });
  return {
    status: terminal ? 'failed' : 'pending',
    reason: terminal ? 'the platform refused this sale, enquiry or sign-up' : 'temporary failure, will retry',
    attempts,
  };
}

/**
 * What the owner is shown: how many conversions were pushed, and how many could
 * not be — with the reason split out.
 *
 * `no_identifier` is reported rather than folded into a total, because the
 * owner decision that named identify()'s email also created a coverage gap
 * (anonymous converters), and a push count with the gap hidden inside it would
 * read as full coverage.
 */
export async function postbackCoverage(
  driver: PgDriver,
  workspaceId: string,
  platform: PostbackPlatform,
): Promise<{ sent: number; failed: number; withheld: number; no_identifier: number }> {
  const rows = await driver.query<{ status: string; last_error: string | null; n: number }>(
    `SELECT status, last_error, count(*)::int AS n
       FROM conversion_postbacks
      WHERE workspace_id = $1 AND platform = $2
      GROUP BY status, last_error`,
    [workspaceId, platform],
  );
  const out = { sent: 0, failed: 0, withheld: 0, no_identifier: 0 };
  for (const r of rows) {
    if (r.status === 'sent') out.sent += r.n;
    else if (r.status === 'failed') out.failed += r.n;
    else if (r.status === 'withheld') out.withheld += r.n;
    // Rows from before CVL-371 say "this conversion": the shared start counts both.
    else if (r.last_error?.startsWith(NO_IDENTIFIER_START)) out.no_identifier += r.n;
  }
  return out;
}
