/**
 * THE OPS BOT: SEND-ONLY (admin module A8; decisions doc §8, R21).
 *
 * A Telegram bot of its own, separate from the customer bot
 * (CVL_TELEGRAM_BOT_TOKEN, which has a webhook and serves customers). This one
 * only ever calls sendMessage: no webhook, no getUpdates, nothing to secure on
 * the way in. Its chat id is env, never editable in the admin UI.
 *
 *   OPS_TELEGRAM_BOT_TOKEN  from BotFather (owner step)
 *   OPS_TELEGRAM_CHAT_ID    the owner's chat with that bot (owner step)
 *
 * With either unset, sending is a logged no-op ('not_connected') and the Alerts
 * tab says "ops bot not connected". A failed send is 'failed', never thrown:
 * the alerter keeps its state and retries an undelivered opening next run.
 */
import { priorityOf } from './ops-alerts';

export type Delivery = 'sent' | 'not_connected' | 'failed';

/** CVL-379: who an alert is, for the CVA hook (ops-alert-hook.ts). The ops bot ignores it. */
export interface AlertMeta {
  rule: string;
  /** The ops_alert_fires kind; the CVA relay refuses anything else. */
  kind: 'open' | 'escalate' | 'recover' | 'event';
  dedupKey?: string | null;
  /** What stays the same across re-fires (incident grp, `<rule>:<subject>`); null = one-off. */
  group?: string | null;
  incidentId?: number | null;
  /** The tick that sent it (ISO). Part of a one-off's identity: the same words on another tick are new news. */
  at?: string;
  /**
   * CVL-863 B3 (owner 10 Nov): site id prefix → domain. The text names a site by its 8-character prefix, as the CVA
   * card and ops_alert_fires keep it; only this sender writes the domain in. The CVA hook's payload never carries it.
   */
  names?: Record<string, string>;
}

/** Each named prefix, where it stands alone (not inside a longer id), as its domain. */
export function withNames(text: string, names: Record<string, string> | undefined): string {
  let out = text;
  for (const [prefix, domain] of Object.entries(names ?? {})) {
    if (!/^[0-9a-f]{8}$/i.test(prefix)) continue;
    out = out.replace(new RegExp(`(?<![0-9a-z_-])${prefix}(?![0-9a-z_-])`, 'gi'), () => domain);
  }
  return out;
}

export interface OpsSender {
  connected: boolean;
  send(text: string, meta?: AlertMeta): Promise<Delivery>;
}

const TELEGRAM_TEXT_MAX = 4096;
/** CVL-379: a P1 page (RULE_PRIORITY) opens with this, so the phone says what needs a person now. */
export const ACT_NOW = '🔴 ACT NOW · ';

export function opsBotConnected(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.OPS_TELEGRAM_BOT_TOKEN?.trim() && env.OPS_TELEGRAM_CHAT_ID?.trim());
}

/** CVL-379: the CVA hook (ops-alert-hook.ts) is on when both are set. Here so the Alerts tab reads it with the bot. */
export function alertHookConnected(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.CVL_ALERTS_HOOK_URL?.trim() && env.CVL_ALERTS_HOOK_SECRET?.trim());
}

export function opsTelegramSender(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
  log: (line: string) => void = (line) => console.log(line),
): OpsSender {
  const token = env.OPS_TELEGRAM_BOT_TOKEN?.trim() ?? '';
  const chatId = env.OPS_TELEGRAM_CHAT_ID?.trim() ?? '';
  const connected = Boolean(token && chatId);
  return {
    connected,
    async send(raw, meta) {
      const named = withNames(raw, meta?.names);
      const text = meta && meta.kind !== 'recover' && priorityOf(meta.rule) === 'P1' ? ACT_NOW + named : named;
      if (!connected) {
        log(`[ops-alerts] ops bot not connected; not sent: ${text.split('\n')[0]}`);
        return 'not_connected';
      }
      try {
        const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, TELEGRAM_TEXT_MAX), disable_web_page_preview: true }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) return 'sent';
        // The status only: Telegram's error body can echo the request.
        log(`[ops-alerts] Telegram answered ${res.status}`);
        return 'failed';
      } catch (error) {
        log(`[ops-alerts] Telegram send failed: ${String((error as Error)?.name ?? error)}`);
        return 'failed';
      }
    },
  };
}
