// The Destinations room's logic — pure, no fetch, no JSX, so what each card is
// allowed to offer is vitest-seamed (apps/web/tests/destinations-logic.test.ts)
// and the component stays mechanical. The page's sentences and decisions about
// what happened to messages are in destinations-view.js.
//
// A KIND IS OFFERED, OR SAYS IN ONE GREY LINE THAT IT IS NOT (redesign, app audit
// 2026-09-30). The old page printed the server's engineering reasons in amber under
// three of the four kinds; amber means a leak, and nothing was leaking. The server
// still decides availability (`capability`), and the page says only that.
//
// REHEARSALS ARE NOT DELIVERIES. The page's counts come from each place's `week`,
// which the server computes with `reason <> 'test'`; a test answers on its own line.

/** The four kinds, in the order the page offers them: email first. */
export const DESTINATION_KINDS = ['email', 'slack', 'telegram', 'webhook'];

export const KIND_COPY = {
  email: {
    label: 'Email',
    what: 'A message to one email address. Use your own, or a shared inbox.',
    how: 'You type the address and we send a test straight away.',
    button: 'Add an email address',
  },
  slack: {
    label: 'Slack',
    what: 'A message in one Slack channel you pick.',
    how: 'You pick the channel here. We post only in that channel.',
    button: 'Connect Slack',
  },
  telegram: {
    label: 'Telegram',
    what: 'A message in one Telegram chat.',
    how: 'You open a link in Telegram and press Start. One chat per site.',
    button: 'Connect Telegram',
  },
  webhook: {
    label: 'Your own system',
    what: 'For a developer or an automation tool: each message goes to a web address you give us, in a fixed format.',
    how: 'The format is under What a message looks like.',
    button: 'Add a web address',
  },
};

export const NOT_AVAILABLE = 'Not available on this site yet.';

/**
 * Whether a kind can be added here, as the server says. Telegram needs the bot
 * itself (`configured`): a linked chat with no bot is a chat nothing can reach.
 */
export function kindAvailability(capability, kind) {
  const c = capability?.[kind];
  const available = Boolean(
    kind === 'webhook' ? c?.allowed : kind === 'email' ? c?.available : c?.configured,
  );
  return { available, line: available ? null : NOT_AVAILABLE };
}

/** What a row points at, in the words of whoever reads the card. Never a token
 *  and never the whole webhook URL's query — those can carry a secret. */
export function rowTarget(row) {
  if (!row) return '';
  if (row.kind === 'webhook') {
    try {
      const u = new URL(row.config?.url ?? '');
      // Origin and path only: an automation's address routinely carries its own
      // credential in the query, and this card is a screen somebody screenshots.
      return `${u.origin}${u.pathname}`;
    } catch {
      return row.config?.url ?? '';
    }
  }
  if (row.kind === 'slack') return row.config?.channel_name ? `#${row.config.channel_name}` : 'a Slack channel';
  if (row.kind === 'email') return row.config?.address ?? 'an address';
  return 'the linked chat';
}

/* ------------------------------------------------------------------------- *
 * The two settings
 * ------------------------------------------------------------------------- */

/** The thresholds the server publishes, never a list typed here. */
export const thresholdsOf = (rules) => rules?.thresholds ?? [];

export function thresholdCopy(rules, key) {
  return thresholdsOf(rules).find((t) => t.key === key) ?? null;
}

/* ------------------------------------------------------------------------- *
 * Adding one
 * ------------------------------------------------------------------------- */

/**
 * The same rule `readWebhookUrl` applies at the store boundary, asked here so a
 * person is told before the round trip rather than after it. The SERVER IS
 * STILL THE GATE — this only removes the wait, and its sentences are the
 * server's own so the two cannot disagree.
 */
export function readWebhookUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  let url;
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
  return { ok: true, url: url.toString() };
}

/** Deliberately narrow: enough for `name@host.tld`, nothing clever. An address
 *  we cannot post to fails loudly at send time and is recorded there. */
const EMAIL_RE = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;

export function readEmail(raw) {
  const trimmed = String(raw ?? '').trim();
  return EMAIL_RE.test(trimmed)
    ? { ok: true, address: trimmed }
    // The server's own sentence (destination-routes.ts add/email), so the two cannot disagree.
    : { ok: false, because: 'That does not look like an email address. Check it and try again.' };
}

/** Refusals the route can answer with, in the room's words. */
export const DESTINATION_REFUSALS = {
  bad_kind: 'That is not somewhere we can send your to-dos.',
  bad_url: 'That address is not one we can send to.',
  bad_channel: 'That is not a channel we can post in.',
  bad_threshold: 'That is not one of the two settings.',
  plan_required: 'Sending to your own address is not included on this site’s plan.',
  bad_workspace: 'That site is not one this account can change.',
  forbidden: 'Only the owner of this site can change where its to-dos go.',
  not_found: 'That destination is not here any more — someone may have removed it.',
};

export const destinationRefusal = (body) =>
  body?.reason ?? DESTINATION_REFUSALS[body?.error] ?? 'That could not be saved. Nothing was changed.';

/* ------------------------------------------------------------------------- *
 * The contract
 * ------------------------------------------------------------------------- */

/** What we will never put in a message, with the reason — published rather than
 *  discovered. The server sends both; the room only orders them. */
export const neverSent = (contract) => contract?.neverSent ?? [];
export const contractFields = (contract) => contract?.fields ?? [];
