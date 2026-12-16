import { NO_DECISIONS, leftOutOf, projectReport, reportSections } from '../../../seo-share-report.mjs';
import { isNative } from './audit-native';
// The mark-free module, never issue-page-types.js: that one pulls owner-words into the white-label bundle (PR 2432, CI).
import { EXPECTABLE_ISSUES } from './expectable-issues';

/**
 * THE REPORT PAGE'S READING (SEO-1 story 30): which report it shows, where it
 * reads it from, and how it prints. The page itself is SeoReportPage.jsx.
 *
 * TWO DOORS, ONE REPORT.
 *
 *   /r/<token>          a share link. A stranger, no session: the report comes
 *                       from GET /api/seo-report/<token>, already cut down on the server.
 *   /app/report?ws=<id> the owner (or a member) from the room, to print the
 *                       client-ready PDF without minting a public link. The
 *                       room's own /seo/audit read, through the SAME projection
 *                       on the latest crawl — so the PDF from the room is the
 *                       report the link opens, never a second shape.
 */

const LINK_PATH = /^\/r\/([A-Za-z0-9]{24})\/?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which report this address asks for, or null. */
export function reportSource(location) {
  const link = LINK_PATH.exec(String(location?.pathname ?? ''));
  if (link) return { kind: 'link', token: link[1] };
  let query = null;
  try {
    query = new URLSearchParams(String(location?.search ?? ''));
  } catch {
    query = null;
  }
  const ws = query?.get('ws') ?? null;
  if (!ws || !UUID_RE.test(ws)) return null;
  // Wave 3: a template's sections, from the share card's "Open the report".
  const sections = reportSections(String(query.get('sections') ?? '').split(','));
  return query.get('sections') && sections.length ? { kind: 'room', ws, sections } : { kind: 'room', ws };
}

/** Back from the owner's door to the room's Site crawl tab (internals/route.js
 *  hash routes; `tab=audit` is the key every crawl link in the product uses). */
export function roomLink(base, ws) {
  return `${base}#/seo?ws=${encodeURIComponent(ws)}&tab=audit`;
}

/**
 * WHY THE OWNER'S DOOR WILL NOT PRINT THIS CRAWL, or null. The same refusals a
 * link's create makes (seo-share.mjs), so the PDF and the link agree: a list
 * crawl is not a report of the site, a failed login read no page, and a score
 * the facts job may still re-score is not final — a PDF printed now would
 * disagree with a link made after the facts land. `factsPending` is the room
 * read's copy of the very expression a link's create reads
 * (seo-share-report.mjs FACTS_PENDING_SQL), not a second guess made here.
 */
export function notPrintable(latest) {
  if (latest?.source === 'list') return 'list';
  if (latest?.summary?.login?.state === 'failed') return 'login-failed';
  return latest?.factsPending === true ? 'not-final' : null;
}

/**
 * What the link's data read answered, as the page's state (S30, S31):
 *   ready      { report, brand }     the report, and the agency's brand or null
 *   password   { brand, wrong }      the link has a password; `wrong` after a
 *                                    guess that was not it
 *   locked     { brand, minutes }    too many wrong guesses: try again in
 *                                    `minutes`, the server's own window
 *   gone                             opens nothing, and the page never says why
 *   switched-off                     410: no link opens without signing in (CVL-388 S28)
 */
async function linkAnswer(res) {
  if (res.status === 404 || res.status === 400) return { state: 'gone' };
  // CVL-388 S28: links that open without signing in are switched off.
  const body = await res.json().catch(() => null);
  // CVL-695: the server says whether this host offers sign-in (ours does, an agency's never).
  if (res.status === 410) return { state: 'switched-off', signIn: body?.signIn === true };
  if (res.status === 401) return { state: 'password', brand: body?.brand ?? null, wrong: body?.error === 'wrong_password' };
  if (res.status === 429) return { state: 'locked', brand: body?.brand ?? null, minutes: body?.retryAfterMinutes ?? null };
  if (!res.ok || !body) return { state: 'error' };
  return { state: 'ready', report: body, brand: body.brand ?? null };
}

/**
 * A password-protected link, opened with the guess the reader typed. The
 * guess travels in a POST body and nowhere else (never the address), with no
 * cookie, like the first read.
 */
export async function unlockReport(token, password, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/api/seo-report/${token}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    return await linkAnswer(res);
  } catch {
    return { state: 'error' };
  }
}

/**
 * THE PDF FROM THE ROOM CARRIES THE BRAND A LINK CARRIES (S31): the owner's
 * white-label settings (/seo/white-label, apps/web/seo-white-label.mjs). Those
 * are the owner's to read, so a member printing from the room gets the report
 * with no header — never ours in its place.
 */
async function roomBrand(ws, fetchFn) {
  try {
    const res = await fetchFn(`/seo/white-label?ws=${ws}`);
    return res.ok ? ((await res.json())?.brand ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * The report, or the state that stands in for it:
 *   ready        { report, brand }
 *   password / locked   a link with a password (linkAnswer above)
 *   gone         a link that opens nothing (unknown, withdrawn or expired —
 *                the server says which to nobody, and neither does the page)
 *   signed-out   the room door without a session that may read this workspace
 *   none         the room door, and no finished crawl to report on
 *   error        ours: the read failed
 */
/** Findings one issue-types read asks for (ISSUE_TYPES_MAX in apps/web/seo-audit-issue-types.mjs). */
const TYPES_BATCH = 10;

/**
 * CVL-463 item 27 (issue 1482): the owner's decisions Site audit's counts apply, read the way Site audit reads them: the
 * findings on purpose and the pages marked Not a problem from the room (GET /seo/room), and each noindex or marked
 * finding's pages left out from GET /seo/audit/issue-types (one gate for every surface: issueTypesFor). A read that
 * fails leaves nothing out, as Site audit's own counts stand when it cannot ask.
 */
export async function decisionsFor(ws, latest, fetchFn = fetch) {
  try {
    const roomRes = await fetchFn(`/seo/room?ws=${ws}`);
    const room = roomRes.ok ? await roomRes.json() : null;
    const onPurpose = Array.isArray(room?.onPurpose) ? room.onPurpose.map(String) : [];
    const marked = Object.keys(room?.notAProblemPages ?? {});
    const ids = [...new Set((latest?.summary?.issues ?? []).map((i) => String(i?.issueId ?? i?.id ?? '')))]
      .filter((id) => id && !onPurpose.includes(id) && (EXPECTABLE_ISSUES.includes(id) || marked.includes(id)));
    const typed = [];
    for (let i = 0; i < ids.length && latest?.id; i += TYPES_BATCH) {
      const batch = encodeURIComponent(ids.slice(i, i + TYPES_BATCH).join(','));
      const res = await fetchFn(`/seo/audit/issue-types?ws=${ws}&run=${latest.id}&issues=${batch}`);
      if (res.ok) typed.push(...((await res.json())?.issues ?? []));
    }
    return { onPurpose, leftOut: leftOutOf(typed) };
  } catch {
    return NO_DECISIONS;
  }
}

export async function loadReport(source, fetchFn = fetch) {
  if (!source) return { state: 'gone' };
  try {
    if (source.kind === 'link') {
      return await linkAnswer(await fetchFn(`/api/seo-report/${source.token}`, { cache: 'no-store', credentials: 'omit' }));
    }
    const res = await fetchFn(`/seo/audit?ws=${source.ws}`);
    if (res.status === 401 || res.status === 403) return { state: 'signed-out' };
    if (!res.ok) return { state: 'error' };
    const latest = (await res.json())?.latest;
    if (!latest || latest.status !== 'done' || !isNative(latest.summary)) return { state: 'none' };
    const refused = notPrintable(latest);
    if (refused) return { state: refused };
    const report = projectReport(latest.summary, latest.pages, latest.finishedAt ?? null, source.sections ?? null,
      await decisionsFor(source.ws, latest, fetchFn));
    return { state: 'ready', report, brand: await roomBrand(source.ws, fetchFn) };
  } catch {
    return { state: 'error' };
  }
}

/**
 * HEADINGS IN ORDER, ON THIS PAGE ONLY. The room's cards title themselves with
 * `h6` and `subtitle1`, which inside a dashboard sit under the room's own
 * headings. On a page of their own they would follow the report's title as
 * h1 -> h6, a skipped outline that a screen reader announces as such. Mapped
 * here, for this page, so the room is untouched: the title is h1, the score
 * card and "What the crawl found" h2, each finding h3.
 */
export const REPORT_TYPOGRAPHY = Object.freeze({
  MuiTypography: {
    defaultProps: { variantMapping: { h4: 'h1', h6: 'h2', subtitle1: 'h3', subtitle2: 'h4' } },
  },
});

/**
 * THE PDF IS THIS PAGE, PRINTED (the story: "the PDF comes from a print
 * stylesheet"). No PDF engine, no server render, no dependency: the browser's
 * own Save as PDF, with this sheet deciding what is on paper.
 *
 *   - the page's controls (the Save button, the note above the report, the
 *     link back to the room) are off the paper: `[data-report-chrome]`;
 *   - EVERY FINDING STAYS. Nothing in the report is collapsed, truncated or
 *     hidden on screen, and nothing here hides any of it — the print test
 *     counts the cards on paper against the findings;
 *   - a card is not split across a page break where it fits on one, and the
 *     card outlines and chips keep their tint rather than printing blank.
 *
 * No colour is set here: the theme's own tokens print as they show.
 */
export const REPORT_PRINT_CSS = `
@media print {
  @page { margin: 14mm; }
  [data-report-chrome] { display: none !important; }
  [data-report-page] { padding: 0 !important; max-width: none !important; }
  [data-report] .MuiCard-root { box-shadow: none !important; }
  [data-issue-card], [data-report] .MuiCard-root { break-inside: avoid; }
  [data-report] * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`;
