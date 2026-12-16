/**
 * THE OUTGOING WEBHOOK — one URL, POST, the fixed contract document.
 *
 * `docs/DESIGN.md` §10b: "Highest leverage per point on the board: buys Zapier,
 * Make and n8n without building any of them." That leverage is entirely a
 * consequence of the payload being FIXED and VERSIONED: a Zap author builds
 * against `destination-payload.ts` once and every future finding fits. Nothing
 * in this file composes, filters or reshapes the document — it posts the one
 * the contract built.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE SSRF BOUNDARY, AND IT IS TWO CHECKS RATHER THAN ONE
 * ─────────────────────────────────────────────────────────────────────────────
 * The address is typed by the owner and the request is made by OUR server,
 * which holds the production database credentials for every tenant. An owner
 * who could point a webhook at `http://127.0.0.1:8788/connect/...` or at
 * `http://169.254.169.254/` would be asking this process to read something on
 * their behalf. `install-verify.ts` and the heatmap capture already learned
 * this, and `packages/operator/src/ssrf-guard.ts` is the guard they share —
 * reused here rather than re-implemented, because a second, weaker copy of an
 * SSRF check is how one of them ends up wrong.
 *
 *   1. `readWebhookUrl` at the STORE boundary, so a private literal is never
 *      written down at all. It is not enough on its own: a public NAME can
 *      resolve to a private address later, or start doing so.
 *   2. `navigationVerdict` at SEND time, per attempt, with the resolver
 *      injected so the decision is testable without DNS.
 *
 * REDIRECTS ARE NOT FOLLOWED. `redirect: 'manual'` — a public address that
 * 302s to loopback defeats a write-time check on its own, and there is no
 * legitimate reason for a webhook receiver to redirect a POST. A 3xx is
 * reported as a refusal in the owner's words rather than chased.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * FAILURE IS A SENTENCE, AND THE PATH IS NEVER IN IT
 * ─────────────────────────────────────────────────────────────────────────────
 * §10b makes the delivery log a "non-negotiable trust surface. Failure reads
 * 'Slack said: channel not found', never a status code." The webhook's
 * equivalent names the HOST and says what it did.
 *
 * THE HOST, NEVER THE PATH. A Zapier or Make hook URL is a capability: whoever
 * holds the path can post into the owner's automation. It has to be stored to
 * be usable, but it must not spread — so the delivery log holds the host and
 * the log's own sentence holds the host, and `0134_destinations.sql` gives
 * `destination_deliveries` no url column at all.
 *
 * The status code is still RECORDED, in its own field, because somebody
 * debugging a Zap wants it. It is never the explanation.
 */

import { createHash } from 'node:crypto';
import {
  isBlockedHostname,
  navigationVerdict,
  type AddressLookup,
} from '../../../packages/operator/src/ssrf-guard.ts';
import { pinnedFetch } from '../../../packages/operator/src/pinned-fetch.ts';
import {
  DESTINATION_PAYLOAD_VERSION,
  type DestinationPayload,
} from '../../../packages/db/src/destination-payload.ts';

/** Long enough for a slow receiver, short enough that a hung endpoint cannot
 *  hold a delivery worker open. Stated rather than inherited from the runtime,
 *  because the runtime's default is "forever" on some platforms. */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** What the far end said, kept for somebody debugging. Capped because it lands
 *  in a text column and because a receiver that answers with a whole HTML error
 *  page has already told us everything useful in the first line. */
const MAX_DETAIL = 500;

export type WebhookUrlRead =
  | { ok: true; url: string }
  | { ok: false; because: string };

/**
 * The address, judged the moment it is typed.
 *
 * HTTPS IS REQUIRED. A finding names a page, a rate and often a customer-facing
 * problem; sending it in the clear across the internet is a disclosure the
 * owner did not ask for and would not expect. Every automation product this
 * buys — Zapier, Make, n8n cloud — issues https URLs, so nothing legitimate is
 * refused by this.
 */
export function readWebhookUrl(raw: string): WebhookUrlRead {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      ok: false,
      because: 'That is not a web address. Paste the whole address your automation gave you, starting with https://',
    };
  }
  if (url.protocol !== 'https:') {
    return {
      ok: false,
      because:
        'That address has to start with https, not http. A to-do names pages and figures about your site, and we will not send it across the internet unencrypted.',
    };
  }
  // A name and password in the address would be stored with it and sent in the
  // clear of anything that ever quotes it; no automation product issues one.
  if (url.username !== '' || url.password !== '') {
    return {
      ok: false,
      because: 'That address has a name and password written into it. Paste the address your automation gave you, without them.',
    };
  }
  if (isBlockedHostname(url.hostname)) {
    return {
      ok: false,
      because:
        'That address points inside a private network rather than at somewhere on the internet, so nothing we send could reach it. Paste the address your automation gave you.',
    };
  }
  return { ok: true, url: url.toString() };
}

/**
 * The row's identity within its kind — a SHA-256 of the address.
 *
 * A DIGEST RATHER THAN THE URL, and the reason is the unique index it lands in.
 * `destinations` has `unique (workspace_id, kind, target_key)`, and an index is
 * one of the least controlled surfaces in a database: it is read by planners,
 * dumped by tooling and quoted in error messages. The capability URL belongs in
 * exactly one place — the row's own `config` — and identity does not need the
 * secret, only a stable function of it.
 */
export function webhookTargetKey(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

export type WebhookResult =
  | { ok: true; statusCode: number }
  | { ok: false; because: string; detail: string | null; statusCode: number | null };

/**
 * What each family of answers MEANS to the person who pasted the address.
 *
 * Grouped rather than enumerated, because a receiver's exact code is much less
 * informative than the family: an owner needs to know whether to fix the
 * address, wait, or ask somebody else. The code is kept in `statusCode` for
 * whoever wants it.
 */
function statusSentence(host: string, status: number): string {
  if (status === 404) {
    return `${host} answered, but nothing is listening at that address. It is probably the wrong address, or the automation behind it has been deleted.`;
  }
  if (status === 410) {
    return `${host} says that address has been switched off for good. Make a new one in your automation and paste it here.`;
  }
  if (status === 429) {
    return `${host} is asking us to slow down. Nothing is wrong with the address; there have simply been a lot of messages.`;
  }
  if (status === 408 || status === 504) {
    return `${host} took too long to answer, so we stopped waiting. Nothing was confirmed as delivered.`;
  }
  if (status >= 300 && status < 400) {
    return `${host} tried to send us somewhere else instead of taking the message. We do not follow that, because an address that moves is an address we cannot vouch for.`;
  }
  if (status >= 400 && status < 500) {
    return `${host} refused the message. The address may be wrong, or it may need something we were not given.`;
  }
  return `${host} had a problem of its own and could not take the message. That is at their end, not yours.`;
}

/** A network error can quote the URL it failed on: keep the origin, never the path. */
function scrubUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s'"<>]+/gi, (u) => {
    try {
      return new URL(u).origin;
    } catch {
      return '[address]';
    }
  });
}

/** The first line of whatever the receiver said, capped. Never the sentence. */
async function detailOf(res: Response): Promise<string | null> {
  let body: string;
  try {
    body = await res.text();
  } catch {
    return null;
  }
  const first = body.trim().split('\n')[0]?.trim() ?? '';
  return first === '' ? null : first.slice(0, MAX_DETAIL);
}

/**
 * Post one finding to one address.
 *
 * `lookup` is injected only so a test can say what a fixture hostname resolves
 * to — the guard itself always runs, exactly as `installDeps.lookup` works.
 */
export async function postWebhook(
  args: { url: string; payload: DestinationPayload },
  // SEC-03: the default judges the address the socket connects to, so a name
  // that answers public to the verdict below and private to the request
  // (DNS rebinding) reaches nothing.
  fetchImpl: typeof fetch = pinnedFetch as typeof fetch,
  lookup?: AddressLookup,
): Promise<WebhookResult> {
  const verdict = await navigationVerdict(args.url, lookup);
  if (!verdict.allow) {
    return {
      ok: false,
      // The owner's sentence, not the guard's. `verdict.reason` names octets
      // and is written for us; it goes in `detail` where it belongs.
      because:
        'That is not an address we can send to. It points inside a private network rather than at somewhere on the internet, so we stopped before sending anything.',
      detail: verdict.reason.slice(0, MAX_DETAIL),
      statusCode: null,
    };
  }

  const host = new URL(args.url).hostname;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetchImpl(args.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // A receiver can route on either of these without parsing the body.
        'user-agent': 'Convertlyft-Destinations/1.0 (+https://convertlyft.example)',
        'x-convertlyft-payload-version': String(DESTINATION_PAYLOAD_VERSION),
        'x-convertlyft-delivery-id': args.payload.delivery_id,
      },
      body: JSON.stringify(args.payload),
      // See the module header: a public address that 302s to loopback would
      // defeat the guard above, and no honest receiver redirects a POST.
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (cause) {
    clearTimeout(timer);
    const aborted = cause instanceof Error && cause.name === 'AbortError';
    return {
      ok: false,
      because: aborted
        ? `${host} did not answer in time, so we stopped waiting. Nothing was confirmed as delivered.`
        : `We could not reach ${host} at all. Nothing was delivered. That is usually the address being wrong or the other end being down.`,
      detail: cause instanceof Error ? scrubUrls(cause.message).slice(0, MAX_DETAIL) : null,
      // NULL, NEVER 0. A request that never got an answer has no status, and
      // zero is a number somebody would later read as one.
      statusCode: null,
    };
  }

  // The timer stays armed through the body: a receiver that answers 500 and
  // then trickles its error page must not hold the worker past the timeout.
  try {
    if (res.status >= 200 && res.status < 300) {
      // Nothing to read; release the socket rather than leave it to the far end.
      await res.body?.cancel().catch(() => {});
      return { ok: true, statusCode: res.status };
    }
    return {
      ok: false,
      because: statusSentence(host, res.status),
      detail: await detailOf(res),
      statusCode: res.status,
    };
  } finally {
    clearTimeout(timer);
  }
}
