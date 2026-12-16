// The setup wizard's logic (MVP-LAUNCH S5; owner decisions D5/D6; redesigned
// by the app audit 2026-09-30, 01-first-day/setup) — pure, no fetch, no JSX,
// pinned by apps/web/tests/wizard-logic.test.ts.
//
// Three steps: Your site → Add the tag → First visit. The address comes first
// so that `detect` can read the site and lead with the right instructions; the
// last step is the first REAL page view, not a probe that stores nothing.
// There is no survey and NO FUNNEL SETUP anywhere in here, on purpose.
//
// EVERY DECISION IS READ OFF REAL STATE — the saved address, what `detect`
// measured, and the page views that reached us (/latest-page-views). Each read
// arrives as undefined (not answered yet), null (failed) or its payload. The
// sentences for faults and the three ways in are the Install room's
// (install-logic.js); this file only adds what the wizard needs on top.

import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';
import { faultCopy, installState, orderedWays, shopifyPastes } from './install-logic';
import { isRealTagKey } from '../../../../../packages/db/src/tag-key';

export const WIZARD_STEPS = [
  { id: 'site', label: 'Your site' },
  { id: 'tag', label: 'Add the tag' },
  { id: 'visit', label: 'First visit' },
];

const hasAddress = (siteUrl) => typeof siteUrl === 'string' && siteUrl.trim() !== '';

/** The tag `detect` found on the page, when it carries THIS workspace's key. */
export const tagSeen = (detect) => {
  const tag = detect?.report?.tag;
  return tag?.state === 'present' && tag.matchesWorkspace === true;
};

const SNIPPET_KEY_RE = /data-workspace-key="([^"]+)"/;
/** This workspace's key: the tag read's, else the one in detect's own line. Null when neither carries it. */
const ourKey = (detect, tag) => tag?.public_key ?? detect?.snippet?.match(SNIPPET_KEY_RE)?.[1] ?? null;

/**
 * CVL-500 A: a tag IS on the page with ANOTHER site's key — it looks installed and reports nothing here. Only a
 * real key read off the page that is not this site's proves it: findTag (install-detect.ts) also answers
 * "present, not ours" with key null for our own legacy or attribute-less line, a preload link, another vendor's
 * tracker.js or a malformed key, and none of those is another site's (review FAIL item 1).
 * `tag` is the /connect/install/tag read, when the caller has it.
 * @param {any} detect
 * @param {any} [tag]
 */
export function wrongKey(detect, tag = null) {
  const t = detect?.report?.tag;
  if (t?.state !== 'present' || t.matchesWorkspace === true) return false;
  // A real key only (tag-key.ts, the same rule as the pressed check in install-verify.ts): none, or one cut short or
  // malformed, says nothing about whose the tag is.
  if (!isRealTagKey(t.key)) return false;
  const ours = ourKey(detect, tag);
  return ours === null || t.key !== ours;
}

/** A tag address is on the page, but no key on it proves whose it is (see wrongKey).
 * @param {any} detect
 * @param {any} [tag] */
export const keyUnread = (detect, tag = null) =>
  detect?.report?.tag?.state === 'present' && !tagSeen(detect) && !wrongKey(detect, tag);

const anyView = (pageViews) => (pageViews?.views?.length ?? 0) > 0;

/**
 * Where the wizard opens. The address first; then First visit as soon as the
 * homepage carries this key or a page view has reached us; else Add the tag.
 * Null while a read it needs has not answered — it never opens on a guess.
 * CVL-500 C: Add the tag skipped in this browser (`tagSkipped`) reopens on
 * First visit — the place the skip went to; it still ticks nothing.
 */
export function landingStep({ siteUrl, detect, pageViews, tagSkipped = false }) {
  if (!hasAddress(siteUrl)) return 'site';
  if (tagSeen(detect) || anyView(pageViews) || tagSkipped) return 'visit';
  if (detect === undefined || pageViews === undefined) return null;
  return 'tag';
}

/**
 * [address saved, the tag proven, a page view arrived]. Skipping never feeds this.
 * The tag is proven by the homepage carrying this key, or by anything that reached us — a page view, or `live`, the
 * wizard's own switch seeing an event (/install-live). Home's rule (home-guide.js tagAdded), so the two never disagree:
 * the step used to read "Not on your homepage yet" beside a first visit (review 2026-11-12).
 */
export function stepsDone({ siteUrl, detect, pageViews, live = false }) {
  const view = anyView(pageViews);
  return [hasAddress(siteUrl), tagSeen(detect) || view || live, view];
}

/**
 * Home's "Tag added" (home-guide.js) reads this homepage rule: 'check' means
 * an address and the tag seen with this key. Kept as it was for Home; the
 * wizard itself opens with landingStep().
 */
export function wizardStep({ siteUrl, detect, check }) {
  if (!hasAddress(siteUrl)) return 'site';
  if (check && installState(check) === 'installed') return 'done';
  if (tagSeen(detect)) return 'check';
  return 'tag';
}

/**
 * Whether the wizard opens by itself after sign-in: only for a workspace we
 * READ and found without an address, and only if this person has not skipped.
 * `tag` is the `/connect/install/tag` payload; a read that failed is null, and
 * a failed read is not "no address".
 */
export function shouldOpenWizard({ tag, skipped }) {
  if (!tag || skipped) return false;
  return !hasAddress(tag.site_url);
}

/* ------------------------------------------------------------------------- *
 * Skip — a per-browser convenience, never truth
 * ------------------------------------------------------------------------- */

const skipKey = (ws) => `cvl-setup-skipped:${ws}`;

export function readSkipped(ws, storage) {
  try {
    return storage.getItem(skipKey(ws)) === '1';
  } catch {
    return false;
  }
}

/** `step` (CVL-500 C): which step was skipped, kept beside the workspace's skip. */
export function rememberSkipped(ws, storage, step = /** @type {string | null} */ (null)) {
  try {
    storage.setItem(skipKey(ws), '1');
    if (step) storage.setItem(`${skipKey(ws)}:${step}`, '1');
  } catch {
    // A browser that refuses storage just sees the wizard again next time.
  }
}

/** Whether this browser skipped `step` of this workspace's setup. */
export function skippedStep(ws, storage, step) {
  try {
    return storage.getItem(`${skipKey(ws)}:${step}`) === '1';
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- *
 * Who adds the tag — one row of tabs
 * ------------------------------------------------------------------------- */

export const SETUP_TABS = {
  me: 'Me',
  developer: 'My developer',
  ai: 'The AI tool that built my site',
  // Only while the GitHub connector is on (features.ts).
  ...(GITHUB_CONNECTOR && { pr: 'A pull request from us' }),
};

// Pasting is "Me", with "My developer" right after it: the developer pastes
// the same line. The other ways follow in the order the server measured.
const TABS_OF = { paste: ['me', 'developer'], 'ai-builder': ['ai'], 'pull-request': ['pr'] };

/** The tab row in the server's order (detect.order.order); the first tab is its first way. */
export function tabRow(detect) {
  const row = orderedWays(detect).flatMap((way) => TABS_OF[way] ?? []);
  return [...row, ...Object.keys(SETUP_TABS).filter((id) => !row.includes(id))];
}

/* ------------------------------------------------------------------------- *
 * What we read
 * ------------------------------------------------------------------------- */

export const NOT_READ = 'We have not read your site yet, so these steps are the ones that work on any site.';

const listOf = (items) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** The stack the order was chosen for; a tag manager only when nothing else. */
const primaryStack = (detect) => {
  const stacks = detect?.report?.stacks ?? [];
  return stacks.find((s) => s.kind === 'hosted' || s.kind === 'code') ?? stacks[0] ?? null;
};

/**
 * The lead of Add the tag: what we read, said ONCE (the server's reason for
 * the order sits under the tabs). Built from detection's verbatim `signals` —
 * never a score. `wrongKey` is said apart, in red: a tag with another site's
 * key looks installed and reports nothing.
 */
export function readLead(detect) {
  if (!detect) return { text: NOT_READ, wrongKey: null };
  if (detect.fault) return { text: faultCopy(detect.fault).message, wrongKey: null };
  const report = detect.report;
  if (!report) return { text: NOT_READ, wrongKey: null };
  const where = report.finalUrl || report.url;
  const stack = primaryStack(detect);
  let text = stack && stack.signals?.length
    ? `We read ${where} and saw ${listOf(stack.signals)}. That is what ${stack.name} puts on a page.`
    : `We read ${where}.`;
  if (tagSeen(detect)) text += ' Your tag is already on it, with your key.';
  return {
    text,
    wrongKey: wrongKey(detect) ? 'There is a Convertlyft tag on the page, but its key belongs to a different site.' : null,
  };
}

/* ------------------------------------------------------------------------- *
 * Something to send a developer
 * ------------------------------------------------------------------------- */

/** The message's last line in the wizard, whose last step ticks by itself. */
export const DEVELOPER_CLOSING =
  'Nothing else needs to change. Tell me when it is live — Convertlyft shows the first page view by itself.';

/**
 * A whole message with the exact line in it, or null when there is no line.
 * `closing` is the last line; the Install page passes its own, because there
 * the owner sees arrivals in "Is it sending?" rather than in First visit.
 * @param {{ snippet: any, siteUrl: any, detect: any, pixel?: any, closing?: string }} input
 */
export function developerMessage({ snippet, siteUrl, detect, pixel, closing = DEVELOPER_CLOSING }) {
  if (!snippet) return null;
  const stack = primaryStack(detect);
  // S6: a developer sent only the line would leave every purchase uncounted.
  // The script is NOT put in the message — it is far too long for a mailto —
  // so the message says it exists and the wizard shows it beside this one.
  const second = shopifyPastes({ snippet, shopify_pixel: pixel }, detect);
  return [
    `Hi — could you add the Convertlyft tag to ${hasAddress(siteUrl) ? siteUrl : 'our site'}?`,
    '',
    'It is one line. It goes in the <head> the whole site shares, so it loads on every page. Please paste it exactly as it is — the key in it is ours:',
    '',
    snippet,
    '',
    ...(stack?.placement ? [`The site looks like ${stack.name}. There, it goes in: ${stack.placement}`, ''] : []),
    ...(second
      ? [
          'Because this is a Shopify store there is a second paste, a script I will send you separately. Shopify’s checkout and thank-you pages do not run the theme’s code, so the line above cannot see a sale; the script is what counts purchases. It goes in Shopify admin: Settings → Customer events → Add custom pixel — paste it over everything in the code box, then press Save and then Connect.',
          '',
        ]
      : []),
    closing,
  ].join('\n');
}

/** A mailto with no recipient — the owner knows who their developer is. */
export function developerMailto(message) {
  if (!message) return null;
  const subject = 'One line to add to our site: the Convertlyft tag';
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
}

/**
 * PAGEFLOWS A4 — the SEO crawl needs no tag, so it starts when the site is
 * saved: a new address, or a different one. The same address saved again does
 * not crawl again (the SEO room's own button does that), and a cleared one
 * has nothing to crawl. The server still refuses a second crawl while one runs.
 */
export function firstCrawlFor(previous, saved) {
  return Boolean(saved) && saved !== previous;
}

/** The one line the wizard shows for the run-audit answer, or null to say nothing. */
export function firstCrawlNote(res) {
  if (!res?.ok) return null;
  if (res.body?.status === 'started') {
    return 'We started a crawl of your site. What it finds fills the SEO room while you add the tag.';
  }
  return typeof res.body?.reason === 'string' && res.body.reason ? res.body.reason : null;
}

/**
 * CVL-500 B review: setup's crawl answer, split: `refusal` (the server's reason it did not start one, always shown)
 * and `fallback` (the started note, shown only while no crawl is on file).
 */
export function crawlNoteOf(res) {
  const note = firstCrawlNote(res);
  const started = res?.body?.status === 'started';
  return { refusal: note && !started ? note : null, fallback: note && started ? note : null };
}

/**
 * PageFlows A2 — where the line goes. The platform the owner picked (from the
 * placements `detect` sends, PLATFORM_PLACEMENTS), else the one we detected,
 * else nothing: no guess at a platform we did not see.
 */
export function pasteWhere(detect, chosenId) {
  const platforms = detect?.platforms ?? [];
  if (chosenId) return platforms.find((p) => p.id === chosenId) ?? null;
  const stack = primaryStack(detect);
  return stack?.placement ? { id: stack.id, name: stack.name, placement: stack.placement } : null;
}
