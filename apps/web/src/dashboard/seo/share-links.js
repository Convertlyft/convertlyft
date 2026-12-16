import { siteCaption } from './labels';

/**
 * THE ROOM'S SIDE OF A SHARE LINK (SEO-1 story 30): the reads and writes the
 * "Share this report" card makes against `/seo/shares` (apps/web/seo-share.mjs).
 * Story 31 adds the link's expiry, password and views, and the white-label
 * card's reads and writes against `/seo/white-label` (SeoWhiteLabel.jsx).
 * The card is SeoShareReport.jsx; this is what it says to the service, kept
 * apart so each answer's meaning is tested without a browser.
 *
 * A 403 is not an error here. Only the workspace's owner may see or mint
 * links (a link is the one way this workspace's data reaches somebody with no
 * account), so a member is told that in a sentence, and can still open the
 * report and print it.
 */

/** The workspace's live links, for every crawl, or the state that stands in
 *  for them. Every crawl's, not the one on screen: a link outlives the crawl
 *  that was newest when it was made, and must stay revocable. */
export async function readShares(ws, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/shares?ws=${encodeURIComponent(ws)}`);
    if (res.status === 401 || res.status === 403) return { state: 'not-owner', shares: [] };
    if (!res.ok) return { state: 'error', shares: [] };
    const body = await res.json();
    if (body?.canManage === false) return { state: 'not-owner', shares: [] }; // story 61: a member reads, without a 403
    return { state: 'owner', shares: Array.isArray(body?.shares) ? body.shares : [] };
  } catch {
    return { state: 'error', shares: [] };
  }
}

/** One create or revoke. A network failure resolves to status 0, never throws. */
export async function shareAction(ws, body, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/shares?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

/** One sentence for a create or revoke that did not happen. The service's own
 *  `reason` wins when it gave one. */
export function shareFailureLine(status, body) {
  if (body?.reason) return body.reason;
  if (status === 401 || status === 403) return 'Only the owner of this workspace can create or revoke share links.';
  if (status === 404) return 'That link or crawl is no longer there. Nothing was changed.';
  return 'That did not go through. Nothing was changed.';
}

/**
 * WHETHER TO ASK FOR THE OWNER'S YES before the next create. The room's own
 * read says the score is click-weighted, or the service just said so: the
 * facts job can re-score the crawl after the room read it (a create refused
 * as not final, then the re-score lands), and the box must appear on the
 * service's word rather than leave the owner refused with nothing to tick.
 */
export function asksConsent(clickWeighted, lastAnswer) {
  return clickWeighted === true || lastAnswer?.error === 'needs_consent';
}

/** How long a link may work, in days (S31) — the service's own
 *  SHARE_EXPIRY_CHOICES (seo-share.mjs; tests/seo-white-label-card.test.ts
 *  holds the two equal). 30 unless the owner picks another. */
export const EXPIRY_CHOICES = Object.freeze([7, 30, 90, 365]);
export const DEFAULT_EXPIRY = 30;

/**
 * The create request: the owner's yes travels only when it was asked for; an
 * expiry only when it is not the default; a password only when one was typed;
 * a report template (wave 3) only when one was picked.
 */
export function createBody(runId, asked, included, { expiresInDays = DEFAULT_EXPIRY, password = '', templateId = null } = {}) {
  const body = asked ? { action: 'create', runId, includeClickWeightedScore: included === true } : { action: 'create', runId };
  if (expiresInDays !== DEFAULT_EXPIRY) body.expiresInDays = expiresInDays;
  if (password !== '') body.password = password;
  if (templateId) body.templateId = templateId;
  return body;
}

// ── report templates (/seo/report-templates, apps/web/seo-report-templates.mjs) ──

/** The workspace's report templates, or the state that stands in for them.
 *  The owner's, like the links they shape. */
export async function readTemplates(ws, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/report-templates?ws=${encodeURIComponent(ws)}`);
    if (res.status === 401 || res.status === 403) return { state: 'not-owner', templates: [] };
    if (!res.ok) return { state: 'error', templates: [] };
    const body = await res.json();
    if (body?.canManage === false) return { state: 'not-owner', templates: Array.isArray(body?.templates) ? body.templates : [] };
    return { state: 'owner', templates: Array.isArray(body?.templates) ? body.templates : [] };
  } catch {
    return { state: 'error', templates: [] };
  }
}

/** One save or delete. A network failure is status 0, never a throw. */
export async function templateAction(ws, body, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/report-templates?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

/** The whole address a link is sent as, on whichever host serves the app. */
export function shareUrl(origin, path) {
  return `${origin}${path}`;
}

/**
 * WHERE A LINK IS SENT FROM (S31): the agency's own domain once Vercel says it
 * is live, this app's address until then. A link opens on both; the one the
 * owner copies is the agency's, so no address of ours goes to its client.
 */
export function linkOrigin(appOrigin, domain) {
  return domain?.state === 'live' && domain.host ? `https://${domain.host}` : appOrigin;
}

/** How often a link was opened: the service's count and time, nothing about who. */
export function viewsLine(link) {
  const views = Number(link?.views ?? 0);
  if (views === 0 || !link?.lastViewedAt) return 'Not opened yet.';
  return `Opened ${views} time${views === 1 ? '' : 's'}, last ${siteCaption(link.lastViewedAt)}.`;
}

// ── white-label settings (/seo/white-label, apps/web/seo-white-label.mjs) ──

/** The workspace's brand and domain, or the state that stands in for them.
 *  Like the links, they are the owner's to see. `status`: also ask Vercel how
 *  the domain stands (two calls on the service's side) — the white-label card
 *  asks once it is on screen, never the PDF or the share card's first read. */
export async function readWhiteLabel(ws, fetchFn = fetch, { status = false } = {}) {
  try {
    const res = await fetchFn(`/seo/white-label?ws=${encodeURIComponent(ws)}${status ? '&status=1' : ''}`);
    if (res.status === 401 || res.status === 403) return { state: 'not-owner', settings: null };
    if (!res.ok) return { state: 'error', settings: null };
    return { state: 'owner', settings: await res.json() };
  } catch {
    return { state: 'error', settings: null };
  }
}

/** One white-label save or domain action. A network failure is status 0. */
export async function whiteLabelAction(ws, body, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/white-label?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

/** What the domain's state means for the agency, in a sentence: first the
 *  ownership proof (ours), then Vercel's answer. */
export const DOMAIN_STATE_LINES = Object.freeze({
  proof: 'First, prove the domain is yours: add the TXT record below where its DNS is managed, then press Check '
    + 'again. Nothing is connected until it is found.',
  unchecked: 'Reading its status.',
  live: 'Live. Share links open on this domain, and the room copies them with it.',
  dns: 'Waiting for the DNS record below. Add it where your domain’s DNS is managed, then press Check again.',
  verify: 'This domain is in use elsewhere, so it has to be proved yours first: add the TXT record below as well, '
    + 'then press Check again.',
  missing: 'This domain is no longer connected. Remove it, then add it again.',
  unknown: 'Its status could not be read just now. Press Check again in a minute.',
});

/** A check that did not find the TXT record yet. */
export const PROOF_NOT_FOUND = 'The TXT record is not there yet. A new record can take a while to be seen: press Check '
  + 'again later.';

/** The owner's own door to the report page (report-page.js `reportSource`):
 *  `/app/report` in a deploy, `/report` on the dev server. Wave 3: with a
 *  template's sections, so the PDF printed there is the report the link opens.
 *  @param {string} base
 *  @param {string} ws
 *  @param {string[] | null} [sections]
 */
export function reportHref(base, ws, sections = null) {
  const only = Array.isArray(sections) && sections.length ? `&sections=${encodeURIComponent(sections.join(','))}` : '';
  return `${base}report?ws=${encodeURIComponent(ws)}${only}`;
}
