/**
 * CVL-76 / T1 — the email seam.
 *
 * Same shape as lib/auth-provider and lib/capture-storage: one interface, a
 * real implementation selected from env AT CALL TIME, an "unavailable"
 * implementation when nothing is configured, and a globalThis-pinned injection
 * point so tests never touch the network.
 *
 * READ AT CALL TIME, deliberately. `getEmailProvider()` reads RESEND_API_KEY on
 * every call rather than closing over it at import: the cron process and the
 * web app both import this module, and a module-scope read would bake in
 * whatever the environment looked like when the bundle first loaded.
 *
 * Raw fetch against Resend's REST API rather than the SDK — the same choice
 * auth-provider makes against GoTrue and capture-storage makes against Storage,
 * for the same reason: one HTTP call does not justify a dependency.
 *
 * NOTHING HERE THROWS. A send returns { ok: false, error } and the caller logs
 * it. A briefing that has already been computed and stored must not be put at
 * risk by a mail provider having a bad morning.
 */
import { vendorUrl } from './vendor-endpoints';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** One-click unsubscribe, as a mail header rather than only a body link. */
  unsubscribeUrl: string;
}

export type EmailSendResult = { ok: true } | { ok: false; error: string };

export interface EmailProvider {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

/** Who the briefing comes from. Overridable per environment; the default is
 *  the production sender the domain is verified for. */
function fromAddress(): string {
  return process.env.DIGEST_EMAIL_FROM || 'Convertlyft <digest@convertlyft.example>';
}

function resendProvider(apiKey: string): EmailProvider {
  return {
    async send(message) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000), // CVL-400: a hung mail API never holds the caller
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress(),
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
            headers: {
              'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }),
        });
        if (res.ok) return { ok: true };
        const detail = ((await res.json().catch(() => null)) as { message?: string } | null)
          ?.message;
        return { ok: false, error: `Resend responded ${res.status}${detail ? `: ${detail}` : ''}` };
      } catch (cause) {
        return { ok: false, error: `Resend request failed: ${String(cause)}` };
      }
    },
  };
}

/**
 * No provider configured (local dev, tests, a key that was never set on the
 * cron host): every send reports OUR failure, in our own words.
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

/** Test seam: inject a provider (pass null to restore selection by env). */
export function setEmailProviderForTesting(provider: EmailProvider | null): void {
  if (provider) g[GLOBAL_KEY] = provider;
  else delete g[GLOBAL_KEY];
}

export function getEmailProvider(): EmailProvider {
  const injected = g[GLOBAL_KEY] as EmailProvider | undefined;
  if (injected) return injected;
  const apiKey = process.env.RESEND_API_KEY;
  return apiKey ? resendProvider(apiKey) : unavailableProvider;
}
