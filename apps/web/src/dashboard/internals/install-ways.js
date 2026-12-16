// "Other ways to add it" on the redesigned Install page (app audit 2026-09-30)
// — pure, pinned by apps/web/tests/install-ways.test.ts.
//
// THE ORDER IS THE SERVER'S. `detect` reads the site and orders the ways for
// it (detect.order.order); this file only removes `paste`, because pasting is
// the line card itself, and slots in the message for whoever built the site
// beside the builder paragraph. A way the server put ahead of pasting leads,
// above the line.
//
// THE PULL REQUEST DOES ITS JOB HERE, in plain words — no "push", "snippet" or
// "PR" — and is not offered at all when the homepage already carries this
// site's key, which would only invite a second copy of the line.

import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import { serviceFailure } from './channels-logic';
import { canOpenPr, orderedWays } from './install-logic';

export const WAYS = {
  'ai-builder': {
    title: 'Ask the tool that built your site',
    what: 'For Lovable, Bolt, v0 or similar. Paste the paragraph into it: it says exactly what to add and to change nothing else.',
  },
  developer: {
    title: 'Send it to whoever built your site',
    what: 'A short message with the line and where it goes. It goes from your own email, to whoever you choose.',
  },
  // Only while the GitHub connector is on (features.ts).
  ...(GITHUB_CONNECTOR && {
    'pull-request': {
      title: 'Let us open a draft pull request',
      what: 'We add the line to your repository as a draft. Nothing merges without you pressing Merge.',
    },
  }),
};

/** { lead, ids }: the ways besides pasting, in the server's order. */
export function otherWays(detect) {
  const server = orderedWays(detect);
  const ids = [];
  for (const id of server) {
    if (!WAYS[id]) continue;
    ids.push(id);
    if (id === 'ai-builder') ids.push('developer');
  }
  if (!ids.includes('developer')) ids.splice(1, 0, 'developer');
  const lead = server[0] !== 'paste' && WAYS[server[0]] ? server[0] : null;
  return { lead, ids: ids.filter((id) => id !== lead) };
}

/** Open when the line is the job; one closed row once the site is sending. */
export const waysOpen = (verdict) => verdict === 'never' || verdict === 'broken' || verdict === 'wrong_key';

export const NOT_NEEDED = 'Not needed: your homepage already has the line.';
export const CONNECT_FIRST = `Connect a repository on the ${ROOMS.connections.menu} page first.`;
/** CVL-371 (D8): the link to the connected-accounts room, by its menu name. */
export const TO_ACCOUNTS = `Go to ${ROOMS.connections.menu}`;

/** not_needed · open · connect. */
export function pullRequestTile(tag, detect) {
  const t = detect?.report?.tag;
  if (t?.state === 'present' && t.matchesWorkspace === true) return 'not_needed';
  return canOpenPr(tag, detect) ? 'open' : 'connect';
}

/** What POST /connect/github/push did, in the owner's words. */
export function pushOutcome(status, body) {
  if (status >= 200 && status < 300 && body?.status === 'opened') {
    return { text: 'The draft pull request is open. Nothing merges until you press Merge.', url: body.url ?? null };
  }
  if (status >= 200 && status < 300 && body?.status === 'already_open') {
    return { text: 'A draft pull request for this is already open, so nothing new was added.', url: body.url ?? null };
  }
  if (status === 409 && body?.status === 'refused') {
    return { text: `Nothing was added: ${body.reason ?? 'the change was refused'}.`, severity: 'warn' };
  }
  const fail = serviceFailure(status, body);
  if (fail === 'not_permitted') {
    return { text: 'Only the owner, or someone the owner gave the “Change the website’s code” right, can open it.', severity: 'warn' };
  }
  if (fail === 'needs_selection') {
    return { text: `Pick a repository on the ${ROOMS.connections.menu} page first.`, severity: 'warn', connections: true };
  }
  return { text: 'We could not open the draft pull request just now. Try again in a minute.', severity: 'warn' };
}

/**
 * The last line of the message for whoever built the site. On Install the
 * owner sees arrivals in "Is it sending?", not in a check, so it says that;
 * the Setup wizard keeps its own (wizard-logic.js).
 */
export const INSTALL_DEVELOPER_CLOSING =
  'Nothing else needs to change. Tell me when it is live and I will see in Convertlyft whether it has arrived.';
