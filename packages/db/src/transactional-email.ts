/**
 * The transactional lane — BESIDE the digest lane, not through it.
 *
 * WHY A SECOND SEAM RATHER THAN A REUSE. `EmailProvider`
 * (`digest-email-provider.ts`) requires `unsubscribeUrl` on EVERY message and
 * sets `List-Unsubscribe` / `List-Unsubscribe-Post: One-Click` from it, and
 * `sendDigestEmail` refuses to send at all until `assertUnsubscribeReachable`
 * has proved that URL answers. All three are right for a daily briefing and all
 * three are wrong for a security email: a person must not be able to
 * unsubscribe from the message that confirms their own address, and a mail
 * client offering them a one-click way to do it is the product asking for a
 * support ticket at best and an account they cannot recover at worst.
 * (DESIGN.md §10a: "one-click unsubscribe where it is not a security email".)
 *
 * So `TransactionalMessage` has no unsubscribe field to forget, and this
 * provider sends no `headers` object at all. The two lanes share Resend and
 * share nothing else.
 *
 * READ AT CALL TIME, deliberately, exactly as the digest provider does:
 * `RESEND_API_KEY` is read on every send rather than closed over at import, so
 * a module-scope read cannot bake in whatever the environment looked like when
 * the bundle loaded.
 *
 * NOTHING HERE THROWS. A send returns { ok: false, error } and the caller
 * decides. Signup must not 500 because a mail provider is having a bad morning.
 */

import { reportEmailSend, type EmailLogTag } from './platform-sink-client';
import { collapseWhitespace, CONTROL_OR_NEWLINE } from './text-guards';

export interface TransactionalMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Sent as the provider's Idempotency-Key: a retry with the same key is
   *  never a second email (the provider keeps keys 24 hours). */
  idempotencyKey?: string;
  /** For the email log only (0258): lane and ids. Never sent to the provider. */
  log?: EmailLogTag;
}

export type TransactionalSendResult =
  /** The provider's own message id, so a real delivery can be evidenced. */
  | { ok: true; id: string }
  /** `permanent`: the provider refused the RECIPIENT (a 422 naming the `to`
   *  field), so the same message can never succeed. Every other 422 (a bad
   *  FROM, a missing field) is our fault and may pass once fixed. */
  | { ok: false; error: string; permanent?: boolean };

export interface TransactionalEmailProvider {
  send(message: TransactionalMessage): Promise<TransactionalSendResult>;
}

/**
 * Who a security email comes from.
 *
 * The default sits on `convertlyft.example`, which the generic `RESEND_API_KEY`
 * already has verified for sending (owner decision, 2026-08-27: prove the lane
 * on the existing key and its existing verified sender). The Convertlyft-
 * specific sending identity swaps in later by setting this one variable — no
 * code change, which is the whole point of reading it here.
 */
export function transactionalFromAddress(): string {
  return process.env.TRANSACTIONAL_EMAIL_FROM || 'Convertlyft <no-reply@convertlyft.example>';
}

/** Where a reply to ANY Convertlyft email lands, on both lanes. The senders
 *  (`no-reply@`, `digest@`) have no inbox behind them; this one does (Zoho MX,
 *  delivery proved 2026-10-10). Owner decision, 2026-10-10. */
export const SUPPORT_REPLY_TO = 'support@convertlyft.example';

function resendProvider(apiKey: string): TransactionalEmailProvider {
  return {
    async send(message) {
      // CVL-612 (#1771 Tier 2 P-03): a header value is one line. A recipient with a line break or a control character
      // is no address (it could add a Bcc), so it is refused; the subject's become spaces.
      if (CONTROL_OR_NEWLINE.test(message.to)) return { ok: false, error: 'the recipient address has a line break or a control character', permanent: true };
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000), // CVL-400: a hung mail API never holds the caller
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            ...(message.idempotencyKey ? { 'idempotency-key': message.idempotencyKey } : {}),
          },
          // No `headers` key: see the module header. There is no unsubscribe on
          // this lane, and there is no field here that could accidentally grow
          // one.
          body: JSON.stringify({
            from: transactionalFromAddress(),
            reply_to: SUPPORT_REPLY_TO,
            to: [message.to],
            subject: collapseWhitespace(message.subject),
            text: message.text,
            html: message.html,
          }),
        });
        const payload = (await res.json().catch(() => null)) as
          | { id?: string; message?: string }
          | null;
        if (res.ok && typeof payload?.id === 'string') {
          return { ok: true, id: payload.id };
        }
        // The vendor's own words are quoted, the key never is — `apiKey` is not
        // interpolated into any string this function can return.
        const detail = payload?.message;
        return {
          ok: false,
          error: `Resend responded ${res.status}${detail ? `: ${detail}` : ''}`,
          ...(res.status === 422 && /`to`/.test(detail ?? '') ? { permanent: true } : {}),
        };
      } catch (cause) {
        return { ok: false, error: `Resend request failed: ${String(cause)}` };
      }
    },
  };
}

/**
 * No provider configured (local dev, tests, a key never set on the host): every
 * send reports OUR failure, in our own words. Same wording rule the digest
 * lane's own fallback carries — this string is what somebody reads when signup
 * stops mailing, and it must say that we are not configured to send, never that
 * the person's address or mail server was at fault.
 */
const unavailableProvider: TransactionalEmailProvider = {
  async send() {
    return {
      ok: false,
      error: 'we have no email provider configured, so we could not send this message',
    };
  },
};

const GLOBAL_KEY = '__convertlyftTransactionalEmailProvider__';
const g = globalThis as Record<string, unknown>;

/** Test seam: inject a provider (pass null to restore selection by env). */
export function setTransactionalEmailProviderForTesting(
  provider: TransactionalEmailProvider | null,
): void {
  if (provider) g[GLOBAL_KEY] = provider;
  else delete g[GLOBAL_KEY];
}

/** 0258: every real send (and every refusal) leaves one the email log row. */
function logged(provider: TransactionalEmailProvider): TransactionalEmailProvider {
  return {
    async send(message) {
      const result = await provider.send(message);
      await reportEmailSend('transactional', message, result);
      return result;
    },
  };
}

export function getTransactionalEmailProvider(): TransactionalEmailProvider {
  const injected = g[GLOBAL_KEY] as TransactionalEmailProvider | undefined;
  if (injected) return injected;
  const apiKey = process.env.RESEND_API_KEY;
  return logged(apiKey ? resendProvider(apiKey) : unavailableProvider);
}
