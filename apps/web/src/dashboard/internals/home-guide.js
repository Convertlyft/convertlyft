// Home's setup list (MVP-LAUNCH S7; owner decision D6: a setup list on Home — no
// overlay tour, no coach marks, no tour library). Pure: no fetch, pinned by
// apps/web/tests/home-guide.test.ts. Since the Home redesign (app audit
// 2026-09-30) the steps show in full on the first day only, and as one foot
// line after that; the "Where to look" panel and the per-browser "hide" are
// gone — the sidebar already names its own groups.
//
// THE WIZARD'S STEPS, NOT A SECOND LIST (fix batch 2026-10-10). Home said
// "Setup: 2 of 4" — tag, visit, Search Console, invite — while the wizard it
// links to has three steps. Home now lists the wizard's three (WIZARD_STEPS),
// by the wizard's names, and "First visit" ticks on the wizard's own proof: a
// page view (/latest-page-views), never a bot report.
//
// "GET STARTED" IS THOSE THREE, THEN TWO CONNECTIONS (owner, 2026-11-12: "for a
// new user get started … a check list … connectors"). The wizard's steps keep
// their names and their count (setupItems, three); getStartedItems adds "Your
// AI app" and "Google Search Console", each ticked from its own light read and
// each opening its own room — the wizard still has three steps and says so.
//
// EVERY TICK IS COMPUTED FROM THE READS HANDED IN, ON EVERY LOAD. Nothing about
// progress is stored. Each read arrives as one of three things:
//   undefined  it has not answered yet        → pending
//   null       it failed                      → "we could not check"
//   a payload  what the server said           → done: true | false
// A read that failed is never shown as done and never shown as a fault.

import {
  INSTALL_BOTS_ONLY,
  INSTALL_BOTS_ONLY_DETAIL,
  INSTALL_KEY_UNREAD,
  INSTALL_WRONG_KEY,
  INSTALL_WRONG_KEY_ACT,
  INSTALL_WRONG_KEY_DETAIL,
  installLine,
} from '../../../../../packages/db/src/install-copy';
import { GET_STARTED as G } from '../../../../../packages/db/src/owner-words';
import { providerCardState } from './channels-logic';
import { ownVisitQuietLine, ownVisitsLine } from './install-page';
import { tagState } from './install-verify';
import { formatRoute } from './route';
import { WIZARD_STEPS, keyUnread, wizardStep, wrongKey } from './wizard-logic';

const PENDING = { done: null, pending: true, help: 'Checking…' };
const unknown = (help) => ({ done: null, help });
/** Has anything reached us, ever — /install-verify's last event, internal
 *  traffic out. Null when the route has not answered in that shape. */
const arrived = (verify) =>
  verify && typeof verify === 'object' && 'last_event_at' in verify ? verify.last_event_at != null : null;

/** Tag added — events that reached us prove it; otherwise what `detect` saw on
 *  the homepage, judged by the wizard's own rule so the two cannot disagree. */
function tagAdded({ verify, detect, tag }) {
  if (arrived(verify) === true) return { done: true, help: 'Events from your site have reached us, so the tag is on it.' };
  // CVL-500: the owner's own visits are events the tag sent — proof enough that it is on the site.
  if (tagState(verify) === 'own_visits_only') return { done: true, help: 'Your own visits have reached us, so the tag is on it.' };
  if (verify === undefined || detect === undefined) return PENDING;
  if (detect?.fault === 'no_site_url') {
    return { done: false, help: 'This workspace has no site address yet, so we have no page to look at. Setup starts there.' };
  }
  if (!detect?.report) return unknown('We could not read your site just now, so we cannot say whether the tag is on it.');
  // CVL-500 A: a tag IS there, with another site's key — never "did not find your tag" (setup says the same).
  if (wrongKey(detect, tag)) {
    return { done: false, wrongKey: true, help: installLine(INSTALL_WRONG_KEY, INSTALL_WRONG_KEY_DETAIL), act: { label: INSTALL_WRONG_KEY_ACT, page: 'install' } };
  }
  // A tag whose key we could not read is not "not found" and not another site's: we cannot say yet.
  if (keyUnread(detect, tag)) return unknown(INSTALL_KEY_UNREAD);
  return wizardStep({ siteUrl: detect.site_url, detect }) === 'check'
    ? { done: true, help: 'We read your homepage and the tag is on it.' }
    : { done: false, missing: true, help: 'We read your homepage and did not find your tag. That one page is the only place we look.' };
}

/** First visit — the wizard's proof: a page view reached us (/latest-page-views,
 *  own visits out). Bot reports alone are not a visit, and say so. */
function firstVisit({ pageViews }) {
  if (pageViews === undefined) return PENDING;
  if (!pageViews || typeof pageViews !== 'object' || !Array.isArray(pageViews.views)) {
    return unknown('We could not read what has reached us just now.');
  }
  if (pageViews.views.length > 0) {
    return { done: true, help: 'A page view from your site has reached us, with your own visits left out.' };
  }
  if (pageViews.bots === true) return { done: false, help: installLine(INSTALL_BOTS_ONLY, INSTALL_BOTS_ONLY_DETAIL) };
  return { done: false, help: 'Nothing from a visit has reached us yet. The note on this page says what we have received.' };
}

/** Your site — the address the wizard's first step saves (/connect/install/tag). */
function siteSaved({ tag }) {
  if (tag === undefined) return PENDING;
  if (!tag || typeof tag !== 'object' || !('site_url' in tag)) return unknown('We could not read your site address just now.');
  return typeof tag.site_url === 'string' && tag.site_url.trim() !== ''
    ? { done: true, help: 'Your site address is saved.' }
    : { done: false, help: 'No site address yet. Setup starts there.' };
}

/** Your AI app — `ai` is connect-ai.js aiConnected's answer: a live connected app, or not, or null (not read). */
function aiApp({ ai }) {
  if (ai === undefined) return PENDING;
  if (ai === null) return unknown('We could not check your AI apps just now.');
  return ai ? { done: true, help: G.aiDone } : { done: false, help: G.aiHelp, pitch: G.aiHelp };
}

/**
 * Is Google Search Console connected, with a property picked? From /connections (the data server's 30-second cache —
 * never /connect/channels, which rewrites rows on every call: useConnections.js). Null when it did not answer in a
 * shape we know.
 */
export function searchConsoleLinked(read) {
  const rows = Array.isArray(read) ? read : (read?.connections ?? read?.rows ?? null);
  if (!Array.isArray(rows)) return null;
  return rows.some((r) => providerCardState(r, 'google_search_console') === 'ready');
}

/** Google Search Console — `gsc` is searchConsoleLinked's answer. */
function searchConsole({ gsc }) {
  if (gsc === undefined) return PENDING;
  if (gsc === null) return unknown('We could not check your accounts just now.');
  return gsc ? { done: true, help: G.searchConsoleDone } : { done: false, help: G.searchConsoleHelp, pitch: G.searchConsoleHelp };
}

const LABEL = Object.fromEntries(WIZARD_STEPS.map((s) => [s.id, s.label]));

const ITEMS = [
  { id: 'site', label: LABEL.site, page: 'setup', read: siteSaved },
  { id: 'tag', label: LABEL.tag, page: 'setup', read: tagAdded },
  { id: 'visit', label: LABEL.visit, page: 'home', read: firstVisit },
];

// After the wizard's three: the connections a new site wants next (GLOSSARY GET_STARTED).
const MORE = [
  { id: 'ai', label: G.ai, page: 'connected-apps', read: aiApp },
  { id: 'search-console', label: G.searchConsole, page: 'channels', read: searchConsole },
];

// What each step offers when it is not done yet (Home's foot line and the
// first-day card), and what it says when its check got no answer.
const STEP = {
  site: {
    act: { label: 'Add your site', page: 'setup' },
    unknownLine: 'We couldn’t check your site address just now.',
  },
  tag: {
    // Setup opens on Add the tag for a site with an address (landingStep), with the steps for its platform — the
    // Install room is the reference, not the first run (review 2026-11-12).
    act: { label: 'Add the tag', page: 'setup' },
    unknownLine: 'We couldn’t check whether the tag is on your site just now.',
    unknownStatus: 'We couldn’t check your site just now',
  },
  visit: { unknownLine: 'We couldn’t check whether a visit has arrived just now.' },
  ai: {
    act: { label: G.aiAct, page: 'connected-apps' },
    unknownLine: 'We couldn’t check your AI apps just now.',
  },
  'search-console': {
    act: { label: G.searchConsoleAct, page: 'channels', params: { connect: 'google_search_console' } },
    unknownLine: 'We couldn’t check your accounts just now.',
  },
};

/** The wizard's three steps, in order. `state` = { ws, tag, verify, detect, pageViews }. */
export const setupItems = (state) => itemsOf(ITEMS, state);

/** Home's "Get started": the wizard's three, then the two connections. `state` adds { ai, gsc }. */
export const getStartedItems = (state) => itemsOf([...ITEMS, ...MORE], state);

function itemsOf(list, state) {
  return list.map(({ read, ...item }) => {
    const step = STEP[item.id];
    const got = read(state);
    // A read may name its own next step (the wrong-key tag: "Replace the tag"), in place of the step's usual one.
    const act = got.act ?? step.act;
    return {
      ...item,
      href: formatRoute({ page: item.page, ws: state.ws }, {}),
      ...got,
      act: act ? { ...act, href: formatRoute({ page: act.page, ws: state.ws, params: act.params }, {}) } : null,
      unknownLine: step.unknownLine,
      status: got.pending
        ? 'Checking…'
        : got.done === true
          ? 'Done'
          : got.done === null
            ? (step.unknownStatus ?? 'We couldn’t check just now')
            : 'Not yet',
    };
  });
}

/** "2 of 3 done" — always out of all three; a check that got no answer is not done, and is named. */
export function setupProgress(items) {
  const done = items.filter((i) => i.done === true).length;
  const total = items.length;
  const unchecked = items.filter((i) => i.done === null).length;
  const allDone = done === total;
  const line = items.some((i) => i.pending)
    ? 'Checking…'
    : allDone
      ? `All ${total} setup steps are done.`
      : `${done} of ${total} done.${unchecked ? ` ${unchecked} we couldn’t check just now.` : ''}`;
  return { done, total, unchecked, allDone, line };
}

/**
 * Setup after the first day: one line at the foot of Home, as text parts (a
 * part with `href` is a link) — "Setup: 2 of 3 done · Add your site ›". Null
 * at 3 of 3, and while a read is still out (nothing is claimed half-read).
 * With the two connections in `items` (getStartedItems) the line is named "Get started".
 */
export function setupFoot(items) {
  const { done, total, allDone } = setupProgress(items);
  if (allDone || items.some((i) => i.pending)) return null;
  const parts = [{ text: `${items.length > 3 ? G.title : 'Setup'}: ${done} of ${total} done` }];
  for (const item of items.filter((i) => i.done !== true)) {
    const part = item.done === null ? { text: item.unknownLine } : item.act ? { text: `${item.act.label} ›`, href: item.act.href } : null;
    if (part) parts.push({ text: ' · ' }, part);
  }
  return parts;
}

/**
 * CVL-500: what the first-day card says the check found. Only the owner's own visits → when the tag was
 * seen, and that they are not counted (shown whether or not "Check again" was pressed — it is the answer);
 * nothing at all → "Nothing has arrived yet", after a re-check only, as before.
 */
export function firstDayFound(verify, checked) {
  const state = tagState(verify);
  if (state === 'own_visits_only') return ownVisitsLine(verify);
  // CVL-500 review: an own visit older than a day is quiet, and the card dates it.
  if (state === 'silent' && verify.last_event_at == null) return ownVisitQuietLine(verify);
  if (checked && verify && verify.last_event_at == null) return 'Checked again. Nothing has arrived yet.';
  return null;
}

/* ------------------------------------------------------------------------- *
 * "Get started" put away — a per-browser convenience, never truth
 * ------------------------------------------------------------------------- */

const startedKey = (ws) => `cvl-get-started:${ws}`;

/** 'hidden' (the owner pressed Hide), 'done' (all five were seen done here), or null: show it and read its two connections. */
export function readGetStarted(ws, storage) {
  try {
    const v = storage?.getItem(startedKey(ws));
    return v === 'hidden' || v === 'done' ? v : null;
  } catch {
    return null;
  }
}

/** @param {string} ws @param {Pick<Storage, 'setItem'> | null | undefined} storage @param {'hidden' | 'done'} what */
export function rememberGetStarted(ws, storage, what) {
  try {
    storage?.setItem(startedKey(ws), what);
  } catch {
    // A browser that refuses storage just sees the list again next time.
  }
}
