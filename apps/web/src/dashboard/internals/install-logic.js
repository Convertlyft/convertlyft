// The Install room's logic — pure, no fetch, no JSX, so the fault taxonomy and
// the ordering of the three ways in are vitest-seamed
// (apps/web/tests/install-logic.test.ts) and the component stays mechanical.
//
// WHY THE CODES LIVE IN THE SERVER AND THE WORDS LIVE HERE.
// `apps/connect-server/lib/install-verify.ts` owns `INSTALL_FAULTS`, because it
// is what produces them; this app owns the sentences, because it is what a
// person reads and it must be able to change them without a service deploy.
// `apps/web/tests/install-logic.test.ts` reads both files and fails if either
// grows a case the other does not have — a taxonomy with a `default: something
// went wrong` is how a taxonomy quietly stops being one.
//
// THE COLOUR LAW. Nothing here is green: a fault is never a win. `warn` is
// amber — a leak, or something waiting on a person — and `broken` is red. A
// site we could not reach is amber, because it is very often a firewall rather
// than a fault; a tag carrying somebody else's key is red, because every report
// for this site will read zero until it changes.

import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';
import { SHOPIFY_APP, SHOPIFY_APP_LISTING } from '../../../../../packages/db/src/owner-words';
import {
  INSTALL_NEVER,
  INSTALL_NEVER_DETAIL,
  INSTALL_SILENT,
  INSTALL_SILENT_DETAIL,
  INSTALL_KEY_UNREAD,
  INSTALL_KEY_UNREAD_NEXT,
  installLine,
} from '../../../../../packages/db/src/install-copy';

/** Mirrors `INSTALL_FAULTS` in `apps/connect-server/lib/install-verify.ts`. */
export const INSTALL_FAULTS = [
  'no_site_url',
  'site_unreachable',
  'site_blocked',
  'site_error',
  'site_not_html',
  'tag_absent',
  'tag_wrong_key',
  'tag_key_unread',
  'collector_unknown_key',
  'collector_key_revoked',
  'collector_ingest_disabled',
  'collector_unreachable',
  'collector_nonce_mismatch',
  'site_not_public',
  'nothing_received',
  'silent_for_a_day',
];

/** amber = a leak or a human gate · red = broken. Never green. */
export const INSTALL_FAULT_COPY = {
  no_site_url: {
    message:
      'We do not have this site’s address, so there is nothing for us to look at before showing you the instructions.',
    recommendation:
      'Add the address in Settings. Once it is there we read the homepage and put the right way in first.',
    severity: 'warn',
  },
  site_unreachable: {
    message: 'We could not load the homepage just now — the request did not come back.',
    recommendation:
      'Try again in a minute. If the site loads fine in your own browser, it is us being refused rather than the site being down, and the paste path below works either way.',
    severity: 'warn',
  },
  site_blocked: {
    message:
      'Something in front of the site turned our reader away — a firewall or a bot filter, not an error on the page.',
    recommendation:
      'Nothing is broken and you do not have to fix this to install. If you want the automatic check to work, allow our reader through.',
    severity: 'warn',
  },
  site_error: {
    message: 'The homepage answered with an error rather than a page.',
    recommendation:
      'Open the address in your own browser. If it loads for you, try this check again; if it does not, the site itself needs looking at before the tag matters.',
    severity: 'broken',
  },
  site_not_html: {
    message: 'What came back from that address was not a web page.',
    recommendation:
      'Check the address recorded in Settings — a file or an API address will answer, but there is no page for the tag to sit on.',
    severity: 'warn',
  },
  tag_absent: {
    message: 'We read the homepage and the tag is not on it.',
    recommendation:
      'Use one of the three ways below. If you have just added it, publish or deploy the site and check again — we read what is being served, not what is saved.',
    severity: 'broken',
  },
  tag_wrong_key: {
    message:
      'There is a tag on the page, but the key in it belongs to a different site. Nothing it sends will ever arrive here.',
    recommendation:
      'Replace the key in that line with the one below. This is what happens when a snippet is copied from another site or a tutorial, and it is the hardest one to spot — it looks installed and reports nothing.',
    severity: 'broken',
  },
  // CVL-500: a tag with no key we could read is not another site's — amber, not red.
  tag_key_unread: {
    message: INSTALL_KEY_UNREAD,
    recommendation: INSTALL_KEY_UNREAD_NEXT,
    severity: 'warn',
  },
  collector_unknown_key: {
    message: 'The key on the page is not one we recognise for any site.',
    recommendation:
      'Copy the line below again — the whole line, unchanged. A key with a character missing or an extra space looks right and is not.',
    severity: 'broken',
  },
  collector_key_revoked: {
    message: 'The key on the page was issued for this site and has since been withdrawn.',
    recommendation:
      'Copy the current line below and replace the old one. Anything sent with the withdrawn key is refused, so the site is reporting nothing until you do.',
    severity: 'broken',
  },
  collector_ingest_disabled: {
    message: 'Collection is switched off for this site, so nothing is being kept.',
    recommendation:
      'The tag is fine and the key is fine — the switch is on our side. Turn collection back on in Settings, or ask us to.',
    severity: 'warn',
  },
  collector_unreachable: {
    message: 'We could not reach the place the tag sends to, so this check could not finish.',
    recommendation:
      'This says nothing about your install — try again shortly. If your page already shows visits arriving, the tag is working regardless of this check.',
    severity: 'warn',
  },
  collector_nonce_mismatch: {
    message:
      'The check came back, but not with the one-off marker we sent — so we cannot say the answer was about this site.',
    recommendation:
      'Run the check again. If it keeps happening, tell us: an answer we cannot tie to the request is our problem, not yours.',
    severity: 'warn',
  },
  site_not_public: {
    message:
      'The address recorded for this site is not a public one — it points somewhere on a private network, so we will not send a request to it.',
    recommendation:
      'Put the address people actually visit into Settings. We refuse private addresses on purpose: our reader runs on our machines, and a private address would make it fetch something of ours rather than something of yours.',
    severity: 'warn',
  },
  // THESE TWO SENTENCES ARE NOT WRITTEN HERE. They are the same two facts the
  // Install room's verdict line, the digest and the `cvl_install_verify` MCP
  // tool state, and this file used to carry a fourth wording of them — "from
  // this site" where the others said "from this workspace". One definition now
  // (`packages/db/src/install-copy.ts`); only the RECOMMENDATION, which is this
  // room's own and belongs to nobody else, is written here.
  nothing_received: {
    message: installLine(INSTALL_NEVER, INSTALL_NEVER_DETAIL),
    recommendation:
      'Add the tag with one of the three ways below, then open your own site once. Every report will read zero until something arrives.',
    severity: 'broken',
  },
  silent_for_a_day: {
    message: installLine(INSTALL_SILENT, INSTALL_SILENT_DETAIL),
    recommendation:
      'Check the tag is still on the page — a redeploy or a theme change is the usual cause. If the site is simply quiet, this clears itself with the next visit.',
    severity: 'warn',
  },
};

/**
 * The copy for a code, including one we have never heard of.
 *
 * A NEW SERVER FAULT MUST NOT RENDER AS A BLANK. The drift test fails the build
 * when the two lists disagree, but a deployed pair can be one version apart for
 * a few minutes, and in those minutes a person must still be told something
 * true rather than shown an empty box.
 */
export function faultCopy(fault) {
  return (
    INSTALL_FAULT_COPY[fault] ?? {
      message: 'The check came back with something we could not read.',
      recommendation:
        'Nothing has changed on your site. Try again, and tell us what this said if it happens twice.',
      severity: 'broken',
    }
  );
}

/* ------------------------------------------------------------------------- *
 * The three ways in
 * ------------------------------------------------------------------------- */

/**
 * WHAT EACH WAY IS, in the words of the person choosing between them rather
 * than in ours. The ORDER is not decided here — the server's `detect` measures
 * the site and says which order works for THIS site, and re-deciding it in the
 * browser is how the room would start disagreeing with the reading it just
 * showed.
 */
export const INSTALL_WAYS = {
  paste: {
    title: 'Paste the line yourself',
    what: 'Copy one line into your site’s head, then publish. Works on every platform, and needs nothing from us.',
  },
  'ai-builder': {
    title: 'Ask the tool that built the site',
    what: 'Paste the paragraph below into Lovable, Bolt, v0 or whatever built the site. It says exactly what to add and to change nothing else.',
  },
  // Only while the GitHub connector is on (features.ts); off, a server order naming it is skipped.
  ...(GITHUB_CONNECTOR && {
    'pull-request': {
      title: 'Let us open a pull request',
      what: 'We add the line on a branch and open a draft pull request. Nothing merges without you pressing Merge.',
    },
  }),
};

/** The ways in the order the server measured, skipping any it did not name. */
export function orderedWays(detect) {
  const order = detect?.order?.order;
  if (!Array.isArray(order) || order.length === 0) return Object.keys(INSTALL_WAYS);
  return order.filter((id) => INSTALL_WAYS[id]);
}

/**
 * WHY THIS ORDER, said out loud. The server sends its own reason; if it sent
 * none there is nothing honest to claim, so the room says nothing rather than
 * inventing a rationale for an order it did not choose.
 */
export const orderBecause = (detect) => detect?.order?.because ?? null;

/** The platform the reader recognised, or null. Never guessed from the URL. */
export const detectedPlatform = (detect) => detect?.order?.platform ?? null;

/** A pull request is only offered when a repository is actually connected. */
export function canOpenPr(tag, detect) {
  return GITHUB_CONNECTOR && Boolean(detect?.repo_connected ?? tag?.repo_connected);
}

/* ------------------------------------------------------------------------- *
 * Shopify: two pastes
 * ------------------------------------------------------------------------- */

/**
 * A SHOPIFY STORE NEEDS A SECOND PASTE, AND IS TOLD WHY (MVP-LAUNCH S6, D2).
 * The line in the theme never runs on Shopify's checkout or thank-you pages, so
 * a purchase reaches us only through a custom pixel pasted into Customer events.
 *
 * Null for every other site, so nothing changes for them — and null when the
 * server sent no script, because a second paste with nothing in it is worse
 * than none. Shopify is read off the stacks `detect` found, never the address —
 * or it is the platform the owner picked in setup (`chosenId`), whose placement
 * is the same server text (`detect.platforms`).
 * The script is the server's (`tag.shopify_pixel`), key already in it.
 *
 * THE LIMIT IS PART OF THE ANSWER. The pixel reads the visit from a cookie the
 * tag wrote; a buyer who reached checkout without loading a themed page in that
 * visit has none, and the sale arrives with no visit to mark.
 */
export function shopifyPastes(tag, detect, chosenId = null) {
  const stack = chosenId
    ? (chosenId === 'shopify' ? (detect?.platforms ?? []).find((p) => p.id === 'shopify') : null)
    : (detect?.report?.stacks ?? []).find((s) => s.id === 'shopify');
  if (!stack || !tag?.snippet || !tag?.shopify_pixel) return null;
  return {
    // The app is listed (owner, 2026-11-03): it comes first; the two pastes below are the fallback (GLOSSARY SHOPIFY_APP).
    app: { title: SHOPIFY_APP.install, href: SHOPIFY_APP_LISTING, how: SHOPIFY_APP.appHow },
    orPaste: SHOPIFY_APP.orPaste,
    why: 'Shopify’s checkout and thank-you pages do not run your theme’s code, so the first line cannot see a sale. The second paste is what counts purchases.',
    steps: [
      {
        id: 'theme',
        title: 'The line, in your theme',
        where: `In Shopify admin: ${stack.placement ?? ''} Paste the line there and save.`,
        label: 'First paste — the line',
        text: tag.snippet,
      },
      {
        id: 'pixel',
        title: 'The purchase script, in Customer events',
        where:
          'In Shopify admin: Settings → Customer events → Add custom pixel. Give it any name, replace everything in the code box with the script below, then press Save and then Connect. It does nothing until it is connected.',
        label: 'Second paste — the whole script',
        text: tag.shopify_pixel,
      },
    ],
    limit:
      'If someone buys without having browsed the store in the same visit, we count the sale but cannot tie it to a visit.',
  };
}

/* ------------------------------------------------------------------------- *
 * The verdict
 * ------------------------------------------------------------------------- */

/**
 * What a check came back as: a clean one is "installed", a fault carries its
 * own severity, and no check at all is "unknown" — a real state, not a
 * failure. Home's "Tag added" reads it through wizardStep (wizard-logic.js).
 */
export function installState(check) {
  if (!check) return 'unknown';
  if (check.fault === null || check.fault === undefined) return 'installed';
  return faultCopy(check.fault).severity === 'broken' ? 'broken' : 'warn';
}
