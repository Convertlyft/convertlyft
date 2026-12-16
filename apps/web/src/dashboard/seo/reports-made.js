import { siteCaption } from './labels';
import { sectionsLine } from './report-sections';
import { shareUrl, viewsLine } from './share-links';

/**
 * REPORTS MADE (SEO wave 5, unit C) — the room's side of the list of every
 * share link the workspace has made (GET /seo/shares?made=1,
 * apps/web/seo-reports-made.mjs): what it asks, and how each link reads.
 * The card is SeoReportsMade.jsx.
 *
 * Any seat reads the list. Only the owner gets a link's address, and only for
 * a link that still opens, so a row offers Open, Copy and Revoke exactly when
 * all three would do something.
 */

/** One page of the list, or the state that stands in for it. A failed read is
 *  never an empty list. `before`: the previous page's `next`, or null. */
/**
 * @param {string} ws
 * @param {string | null} [before]
 * @param {typeof fetch} [fetchFn]
 */
export async function readReportsMade(ws, before = null, fetchFn = fetch) {
  const after = before ? `&before=${encodeURIComponent(before)}` : '';
  try {
    const res = await fetchFn(`/seo/shares?ws=${encodeURIComponent(ws)}&made=1${after}`);
    if (res.status === 401 || res.status === 403) return { state: 'no-seat', reports: [], next: null, canManage: false };
    if (!res.ok) return { state: 'error', reports: [], next: null, canManage: false };
    const body = await res.json();
    return {
      state: 'ready',
      reports: Array.isArray(body?.reports) ? body.reports : [],
      next: typeof body?.next === 'string' ? body.next : null,
      canManage: body?.canManage === true,
    };
  } catch {
    return { state: 'error', reports: [], next: null, canManage: false };
  }
}

/** An older page appended to the rows already shown, none twice. */
export function mergeMade(shown, older) {
  const ids = new Set(shown.map((r) => r.id));
  return [...shown, ...older.filter((r) => !ids.has(r.id))];
}

const STATUS = {
  live: (row) => `Live until ${siteCaption(row.expiresAt)}`,
  expired: (row) => `Expired ${siteCaption(row.expiresAt)}`,
  revoked: (row) => `Revoked ${siteCaption(row.revokedAt)}`,
};

/** Which template a link was made from. A link copies its template's sections
 *  when made (0228), so a link with sections and no template name was made
 *  from a template deleted since; one with neither carries the whole report. */
function templateLine(row) {
  if (row.templateName) return `Template: ${row.templateName} (${sectionsLine(row.sections)})`;
  if (Array.isArray(row.sections)) return `Template since deleted (${sectionsLine(row.sections)})`;
  return 'No template: the whole report';
}

/**
 * One link as it reads. opts: { origin, canManage }.
 * `url` is the address to open and copy, or null where neither would work;
 * `canRevoke` only for the owner, on a live link.
 */
export function madeRowView(row, { origin, canManage }) {
  const state = STATUS[row.state] ? row.state : 'expired';
  const live = state === 'live';
  return {
    id: row.id,
    title: row.crawledAt
      ? `Share link to the crawl finished ${siteCaption(row.crawledAt)}`
      : 'Share link to an earlier crawl',
    made: `Made ${siteCaption(row.createdAt)}`,
    template: templateLine(row),
    status: { state, text: STATUS[state](row) },
    details: `${row.passwordProtected ? 'Asks for a password. ' : ''}${viewsLine(row)}`,
    url: canManage && live && row.path ? shareUrl(origin, row.path) : null,
    canRevoke: canManage === true && live,
  };
}

/** What the card says over the list. */
export const MADE_INTRO = 'Every share link made in this workspace, newest first: the crawl it opens, when it was made, '
  + 'its template, and whether it still opens.';

/** Why no PDF is listed: the browser saves it, and nothing of ours sees that. */
export const MADE_PDF_LINE = 'A PDF is saved by your browser from the report page, so it leaves no record to list here.';

/** For the owner: what Open does to the count beside each link. */
export const MADE_OPEN_COUNTS = 'Opening a link from here counts as a view, as it does for anyone.';

/** For every other seat: who can act on these, said once. */
export const MADE_NOT_OWNER = 'Only the owner of this workspace can share a report, copy a link or revoke one. You can '
  + 'see what was shared and whether each link still opens.';

/**
 * The empty list: a sentence, and the press that makes the first report when
 * this seat can make one now. opts: { canManage, canCreate } — `canCreate`:
 * a finished crawl of the whole site is on screen, so the share card above
 * offers "Create a share link".
 */
export function madeEmpty({ canManage, canCreate }) {
  if (!canManage) {
    return {
      line: 'No report has been shared from this workspace yet. Only the owner of this workspace can share a report.',
      action: null,
    };
  }
  if (!canCreate) {
    return {
      line: 'No report has been shared from this workspace yet. A link can be made once a finished crawl of the whole '
        + 'site is on this screen.',
      action: null,
    };
  }
  return {
    line: 'No report has been shared from this workspace yet. A share link made above is listed here, with whether it '
      + 'still opens.',
    action: 'Create the first share link',
  };
}

/** The share card and its create button, which the empty list's press moves
 *  to: the button, or the card's first control while the button waits on one
 *  (a click-weighted score's box). */
export const SHARE_CREATE_ID = 'seo-share-create';
export const SHARE_CARD_ID = 'seo-share-card';
