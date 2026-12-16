/**
 * The email seam — ported from `.archive/web/lib/email-provider.ts`.
 *
 * Moved here because `scripts/digest-cron.ts` imported it out of the archived
 * Next app: a LIVE daily cron reaching into `.archive/web`, marked in that file
 * as "repoint when the new site lands". This is the repoint. Nothing about the
 * behaviour changed; only the address did.
 *
 * READ AT CALL TIME, deliberately. `getEmailProvider()` reads RESEND_API_KEY on
 * every call rather than closing over it at import, so a module-scope read
 * cannot bake in whatever the environment looked like when the bundle loaded.
 *
 * Raw fetch against Resend's REST API rather than the SDK — one HTTP call does
 * not justify a dependency.
 *
 * NOTHING HERE THROWS. A send returns { ok: false, error } and the caller logs
 * it. A briefing that has already been computed and stored must not be put at
 * risk by a mail provider having a bad morning.
 */

import { SUPPORT_REPLY_TO } from './transactional-email';
import { reportEmailSend, type EmailLogTag } from './platform-sink-client';
import { collapseWhitespace, CONTROL_OR_NEWLINE } from './text-guards';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** One-click unsubscribe, as a mail header rather than only a body link. */
  unsubscribeUrl: string;
  /** Sent as the provider's Idempotency-Key only when set: a retry with the same key is never a second email
   *  (the provider keeps keys 24 hours). A message without one goes out exactly as before. */
  idempotencyKey?: string;
  /** For the email log only (0258): lane and ids. Never sent to the provider. */
  log?: EmailLogTag;
}

/**
 * `id` is Resend's own message id, and it is OPTIONAL on purpose.
 *
 * Every stub in the suite returns a bare `{ ok: true }` and still typechecks;
 * only the real provider fills it in. What it buys is the ability to EVIDENCE a
 * delivery — `GET /emails/<id>` answers with `last_event`, which is the
 * difference between "the provider accepted the request" (which is all
 * `status = 'sent'` in `digest_email_log` has ever meant) and "it reached an
 * inbox". Added in Phase 8a because eight of the ten §10a templates ride this
 * lane and none of them could be proved delivered without it.
 */
export type EmailSendResult = { ok: true; id?: string } | { ok: false; error: string };

export interface EmailProvider {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

/** Who the briefing comes from. Overridable per environment; the default is the
 *  production sender the domain is verified for. */
function fromAddress(): string {
  return process.env.DIGEST_EMAIL_FROM || 'Convertlyft <digest@convertlyft.example>';
}

function resendProvider(apiKey: string): EmailProvider {
  return {
    async send(message) {
      // CVL-612 (#1771 Tier 2 P-03): a header value is one line. A recipient with a line break or a control character
      // is no address (it could add a Bcc), so it is refused; the subject's become spaces.
      if (CONTROL_OR_NEWLINE.test(message.to)) return { ok: false, error: 'the recipient address has a line break or a control character' };
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000), // CVL-400: a hung mail API never holds the caller
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            ...(message.idempotencyKey ? { 'idempotency-key': message.idempotencyKey } : {}),
          },
          body: JSON.stringify({
            from: fromAddress(),
            reply_to: SUPPORT_REPLY_TO,
            to: [message.to],
            subject: collapseWhitespace(message.subject),
            text: message.text,
            html: message.html,
            headers: {
              'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }),
        });
        const payload = (await res.json().catch(() => null)) as
          | { id?: string; message?: string }
          | null;
        if (res.ok) {
          return typeof payload?.id === 'string' ? { ok: true, id: payload.id } : { ok: true };
        }
        const detail = payload?.message;
        // The vendor's own words are quoted, the key never is — `apiKey` is not
        // interpolated into any string this function can return.
        return { ok: false, error: `Resend responded ${res.status}${detail ? `: ${detail}` : ''}` };
      } catch (cause) {
        return { ok: false, error: `Resend request failed: ${String(cause)}` };
      }
    },
  };
}

/**
 * No provider configured (local dev, tests, a key never set on the cron host):
 * every send reports OUR failure, in our own words.
 *
 * The wording matters. This string lands in the delivery log and is the first
 * thing anyone reads when the morning mail stops — it must say that we are not
 * configured to send, never that the customer's address or mail server was at
 * fault. A cron once told every customer their site blocked robots when the
 * truth was our own storage key had expired.
 */
const unavailableProvider: EmailProvider = {
  async send() {
    return {
      ok: false,
      error: 'we have no email provider configured, so we could not send this briefing',
    };
  },
};

const GLOBAL_KEY = '__convertlyftEmailProvider__';
const g = globalThis as Record<string, unknown>;

/** Test seam: inject a provider (pass null to restore selection by env). Every
 *  test in this repo sends through a stub — nothing here ever reaches Resend
 *  from a test run. */
export function setEmailProviderForTesting(provider: EmailProvider | null): void {
  if (provider) g[GLOBAL_KEY] = provider;
  else delete g[GLOBAL_KEY];
}

/** 0258: every real send (and every refusal) leaves one the email log row. */
function logged(provider: EmailProvider): EmailProvider {
  return {
    async send(message) {
      const result = await provider.send(message);
      await reportEmailSend('digest', message, result);
      return result;
    },
  };
}

export function getEmailProvider(): EmailProvider {
  const injected = g[GLOBAL_KEY] as EmailProvider | undefined;
  if (injected) return injected;
  const apiKey = process.env.RESEND_API_KEY;
  return logged(apiKey ? resendProvider(apiKey) : unavailableProvider);
}
