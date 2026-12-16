/**
 * THE CVA HOOK (CVL-379 S1): the ops alerter's second sender, wrapped around the ops bot.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * an inbox, not work) and answers with that task. The Telegram message then ends with the
 * task's link, so a tap on the phone opens it.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *   CVL_ALERTS_HOOK_SECRET  shared with the relay; never logged, never in the payload
 *
 * THE RELAY NEVER COSTS A TELEGRAM MESSAGE. Down, slow (5 s), refusing or answering junk:
 * logged by status only, and the message goes out without a link. With the env unset nothing
 * is posted. A send without meta (the daily summary) is not an alert and is never posted.
 *
 * Signing: HMAC-SHA256 over `<unix seconds>.<raw body>`, hex, in x-cvl-signature, the seconds in
 * x-cvl-timestamp (the relay refuses anything older than 5 min). The event id is a digest of the
 * message and its identity, so the alerter re-sending an incident's message (an undelivered opening
 * retried next tick) reaches the relay as the same event and never makes a second task; a message
 * with no incident also carries its tick, so the same words on another tick are a new event.
 *
 * What a payload may carry is what the message already carries (R21): counts, class labels,
 * routes, fingerprints, opaque ids. Nothing is added here but the rule's identity and priority.
 */
import { createHash, createHmac } from 'node:crypto';
import { priorityOf } from './ops-alerts';
import type { AlertMeta, Delivery, OpsSender } from './ops-telegram';

export { alertHookConnected } from './ops-telegram';

const HOOK_TIMEOUT_MS = 5000;

export function signAlertHook(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** The relay's answer, accepted only when it is a CVA number and an https link. */
function taskLine(answer: unknown): string | null {
  const a = answer as { task?: unknown; url?: unknown } | null;
  if (typeof a?.task !== 'string' || typeof a?.url !== 'string') return null;
  if (!/^CVA-\d{1,7}$/.test(a.task) || !/^https:\/\/[^\s]+$/.test(a.url)) return null;
  return `${a.task} ${a.url}`;
}

export function alertHookSender(
  inner: OpsSender,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
  clock: () => number = Date.now,
  log: (line: string) => void = (line) => console.log(line),
): OpsSender & { hookConnected: boolean } {
  const url = env.CVL_ALERTS_HOOK_URL?.trim() ?? '';
  const secret = env.CVL_ALERTS_HOOK_SECRET?.trim() ?? '';
  const hookConnected = Boolean(url && secret);

  async function post(text: string, meta: AlertMeta): Promise<string | null> {
    // An incident's message is the same event when retried on a later tick (same incident id). Anything
    // else (a check recovering twice, the same refusal count an hour later) is told apart by its tick.
    const eventId = createHash('sha256')
      .update(JSON.stringify([meta.rule, meta.kind, meta.dedupKey ?? null, meta.incidentId ?? null, meta.incidentId == null ? meta.at ?? null : null, text]))
      .digest('hex');
    const body = JSON.stringify({
      v: 1, event_id: eventId, rule: meta.rule, kind: meta.kind, priority: priorityOf(meta.rule),
      group: meta.group ?? null, dedup_key: meta.dedupKey ?? null, incident_id: meta.incidentId ?? null, text,
    });
    const ts = String(Math.floor(clock() / 1000));
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-cvl-timestamp': ts, 'x-cvl-signature': signAlertHook(secret, ts, body) },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
      });
      if (!res.ok) {
        log(`[ops-alerts] CVA hook answered ${res.status}`);
        return null;
      }
      return taskLine(await res.json().catch(() => null));
    } catch (error) {
      log(`[ops-alerts] CVA hook failed: ${String((error as Error)?.name ?? error)}`);
      return null;
    }
  }

  return {
    connected: inner.connected,
    hookConnected,
    async send(text, meta): Promise<Delivery> {
      if (!meta) return inner.send(text);
      const line = hookConnected ? await post(text, meta) : null;
      return inner.send(line ? `${text}\n${line}` : text, meta);
    },
  };
}
