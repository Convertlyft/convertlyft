/**
 * THE FOUR TRANSPORTS, assembled. One place where a destination kind becomes a
 * network call.
 *
 * `packages/db/src/destination-deliver.ts` owns the ORDER and the RECORD and
 * knows nothing about the network; this file is the other half. Everything here
 * takes an injected `fetch`, so a route test drives all four without reaching
 * Slack, Telegram, Resend or a customer's webhook.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * TELEGRAM IS REUSED, NOT REBUILT
 * ─────────────────────────────────────────────────────────────────────────────
 * `telegram_links` (migration 0124) already binds one chat to one workspace,
 * minted from the signed-in dashboard and consumed exactly once. A second
 * linking flow for Destinations would be a second thing to keep correct and a
 * second place for a chat to be bound to the wrong workspace. So a Telegram
 * destination carries NO configuration at all: it means "the chat this
 * workspace already linked", and when there is no link the destination says so
 * in a sentence rather than failing.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * SLACK CANNOT BE COMPLETED, AND THE TRANSPORT SAYS SO RATHER THAN PRETENDING
 * ─────────────────────────────────────────────────────────────────────────────
 * There is no `SLACK_*` credential (`docs/blocking.md` §4) and no home for a bot
 * token (`0033_connections.sql`: "NO TOKEN COLUMNS, deliberately and
 * permanently"). `slackTransport` therefore looks for a token, does not find
 * one, and returns a failure whose sentence names what the owner has to create.
 * That row lands in the delivery log like any other, which is the honest
 * outcome: the product says, in its own trust surface, exactly why nothing was
 * sent.
 */

import {
  messageAsText,
  messageFor,
  type DestinationMessage,
} from '../../../packages/db/src/destination-message.ts';
import type { DestinationPayload } from '../../../packages/db/src/destination-payload.ts';
import type {
  Transport,
  TransportResult,
  Transports,
} from '../../../packages/db/src/destination-deliver.ts';
import type { DestinationRow } from '../../../packages/db/src/destination-store.ts';
import type { PgDriver } from './connections-store.ts';
import type { EnvMap } from './config.ts';
import { postWebhook, WEBHOOK_TIMEOUT_MS } from './destination-webhook.ts';
import { postSlackMessage, slackConfigured } from './destination-slack.ts';
import type { AddressLookup } from '../../../packages/operator/src/ssrf-guard.ts';
import { pinnedFetch } from '../../../packages/operator/src/pinned-fetch.ts';

export interface TransportDeps {
  store: PgDriver;
  env: EnvMap;
  fetchImpl: typeof fetch;
  /** The fetch for the OWNER-TYPED webhook address. Separate from `fetchImpl`,
   *  which only ever dials Slack and Telegram: the server hands every lane plain
   *  `fetch`, and that used to reach `postWebhook` too, bypassing SEC-03's
   *  connect-time check. Defaults to `pinnedFetch`; a test may inject one. */
  webhookFetch?: typeof fetch;
  /** The SSRF guard's resolver. Injected only so a test can decide what a
   *  fixture hostname resolves to; the guard itself always runs. */
  lookup?: AddressLookup;
  /** Origin of the dashboard, for the link inside the message. */
  appBaseUrl: string | null;
  /** Injected so a test never sends real mail. */
  sendEmail?: (message: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/* ------------------------------------------------------------------------- *
 * webhook
 * ------------------------------------------------------------------------- */

function webhookTransport(deps: TransportDeps): Transport {
  return async (destination, payload) => {
    const url = str(destination.config.url);
    if (url === null) {
      return {
        ok: false,
        because: `${destination.label} has no address saved, so there was nowhere to send this. Add the address again.`,
        detail: null,
        statusCode: null,
      };
    }
    return postWebhook({ url, payload }, deps.webhookFetch ?? (pinnedFetch as typeof fetch), deps.lookup);
  };
}

/* ------------------------------------------------------------------------- *
 * slack — as far as it goes
 * ------------------------------------------------------------------------- */

function slackTransport(deps: TransportDeps): Transport {
  return async (destination, payload) => {
    const state = slackConfigured(deps.env);
    if (!state.configured) {
      // The blocker, said in the delivery log where an owner will actually see
      // it. Never a silent skip, and never a fabricated success.
      return { ok: false, because: state.because, detail: null, statusCode: null };
    }
    // Reached only once a credential exists AND the custody question in
    // `destination-slack.ts`'s header is answered — the row cannot hold a bot
    // token, so something else has to hand one over here.
    const botToken = str(deps.env.SLACK_BOT_TOKEN);
    const channel = str(destination.config.channel_id);
    if (botToken === null || channel === null) {
      return {
        ok: false,
        because:
          'Slack is set up but this channel is not connected yet. Connect Slack again and pick the channel.',
        detail: null,
        statusCode: null,
      };
    }
    return postSlackMessage(
      { botToken, channel, message: messageFor(payload) },
      deps.fetchImpl,
    );
  };
}

/* ------------------------------------------------------------------------- *
 * telegram — the chat this workspace already linked
 * ------------------------------------------------------------------------- */

function telegramTransport(deps: TransportDeps): Transport {
  return async (destination, payload) => {
    const token = str(deps.env.CVL_TELEGRAM_BOT_TOKEN);
    if (token === null) {
      return {
        ok: false,
        because:
          'Telegram is not set up on this installation, so nothing could be sent. Nothing here is broken; the connection has not been made.',
        detail: null,
        statusCode: null,
      };
    }
    const rows = await deps.store.query<{ chat_id: string }>(
      'select chat_id from telegram_links where workspace_id = $1 limit 1',
      [destination.workspace_id],
    );
    const chatId = rows[0]?.chat_id;
    if (chatId === undefined) {
      return {
        ok: false,
        because:
          'No Telegram chat is connected to this site, so there was nowhere to send this. Connect one in Settings and it will work from then on.',
        detail: null,
        statusCode: null,
      };
    }

    const message = messageFor(payload);
    // Final review, item 15: the webhook's own ceiling. A Telegram that accepts the connection and
    // never answers would otherwise hold the watch sweep, and every row it claimed, indefinitely.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    let res: Response;
    try {
      res = await deps.fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: messageAsText(message),
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
    } catch (cause) {
      const aborted = cause instanceof Error && cause.name === 'AbortError';
      return {
        ok: false,
        because: aborted
          ? 'Telegram did not answer in time, so we stopped waiting. Nothing was confirmed as delivered.'
          : 'We could not reach Telegram at all, so nothing was delivered.',
        detail: null,
        statusCode: null,
      };
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return { ok: true, statusCode: res.status };
    // Telegram answers with `description`, which is already close to English.
    let description: string | null = null;
    try {
      const body = JSON.parse(await res.text()) as { description?: unknown };
      description = str(body.description);
    } catch {
      description = null;
    }
    return {
      ok: false,
      because:
        description === null
          ? 'Telegram refused the message and did not say why. Nothing was delivered.'
          : `Telegram said: ${description}. Nothing was delivered.`,
      detail: description,
      statusCode: res.status,
    };
  };
}

/* ------------------------------------------------------------------------- *
 * email
 * ------------------------------------------------------------------------- */

/** The message as an email. Deliberately plain: this is a NOTIFICATION, and the
 *  daily digest is where a designed briefing belongs. §10b skips drip and
 *  broadcast email entirely. */
function emailHtml(message: DestinationMessage): string {
  const escape = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = message.lines.map((line) => `<p>${escape(line)}</p>`).join('');
  const link =
    message.link === null
      ? ''
      : `<p><a href="${escape(message.link)}">Open it in Convertlyft</a></p>`;
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:600px"><p><strong>${escape(message.text)}</strong></p>${body}${link}</div>`;
}

function emailTransport(deps: TransportDeps): Transport {
  return async (destination, payload) => {
    const to = str(destination.config.address);
    if (to === null) {
      return {
        ok: false,
        because: `${destination.label} has no address saved, so there was nowhere to send this.`,
        detail: null,
        statusCode: null,
      };
    }
    if (deps.sendEmail === undefined) {
      return {
        ok: false,
        because:
          'Email sending is not set up on this installation, so nothing was delivered.',
        detail: null,
        statusCode: null,
      };
    }
    const message = messageFor(payload);
    const result = await deps.sendEmail({
      to,
      subject: message.text,
      text: messageAsText(message),
      html: emailHtml(message),
    });
    if (result.ok) return { ok: true, statusCode: null };
    return {
      ok: false,
      because: `We could not send that email to ${to}. Nothing was delivered.`,
      detail: result.error.slice(0, 500),
      statusCode: null,
    };
  };
}

export function createTransports(deps: TransportDeps): Transports {
  return {
    webhook: webhookTransport(deps),
    slack: slackTransport(deps),
    telegram: telegramTransport(deps),
    email: emailTransport(deps),
  };
}

/** Re-exported so a caller assembling a payload has one import. */
export type { DestinationPayload, TransportResult };
