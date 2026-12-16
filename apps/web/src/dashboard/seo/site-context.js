/**
 * THE SITE'S CONTEXT (SEO wave 3, unit D; migration 0228): what the owner
 * writes about the site, per workspace — open-seo's Context screen, in our
 * words. The service is apps/web/seo-site-context.mjs; the screen is
 * SeoContext.jsx; the drafts read it (apps/connect-server/lib/site-context.ts).
 *
 * NOTHING IS WRITTEN FOR THE OWNER. Every field starts empty, and no part of
 * the product fills one in: a context we guessed would be read back by the
 * drafts as the owner's own words.
 *
 * Plain and shared: the service imports the keys and the limit from here, so
 * the screen and the store cannot disagree about either.
 */

/** Each field: its key (a column of seo_site_context), its label and one line
 *  saying what goes in it. In the order open-seo shows them, with "where it
 *  sells" and "its rivals" beside them, as the owner asked. */
export const CONTEXT_FIELDS = Object.freeze([
  { key: 'overview', label: 'What the site is', help: 'What it sells or offers, and who it is for.' },
  { key: 'market', label: 'Where it sells', help: 'The countries, cities or languages it serves.' },
  { key: 'goal', label: 'Current goal', help: 'What you are pushing for right now, and by when.' },
  { key: 'positioning', label: 'Positioning', help: 'Why someone picks it over the alternatives.' },
  { key: 'writing', label: 'How to write for it', help: 'Tone, words to avoid, topics that are off-limits.' },
  { key: 'rivals', label: 'Rivals', help: 'The sites you compete with, one per line.' },
]);

/** The most one field holds (0228 seo_site_context_length_check). */
export const CONTEXT_MAX = 2000;

/** Every field empty: what a workspace reads before anything is saved. */
export function emptyContext() {
  return Object.fromEntries(CONTEXT_FIELDS.map((f) => [f.key, '']));
}

/**
 * WHO READS IT, and only what is true today. The drafts send it as part of
 * their SOURCE, so they may state it as facts (§5 #5, 2026-10-20). An agent over MCP
 * reads it with cvl_site_context (CVL-878), which says these are the owner's words and
 * not measurements. The assistant does not read it yet, and the screen says so rather
 * than implying every agent knows it.
 */
export function contextReaders() {
  return [
    {
      who: 'Drafts',
      reads: true,
      line: 'Drafts may state what you write here as facts about your business. Write only what is true.',
    },
    { who: 'The assistant', reads: false, line: 'Does not read this yet.' },
    {
      who: 'Agents over MCP',
      reads: true,
      line: 'An AI app you connect can read this, and one you let change SEO settings can change it: it is told to show you the change first and save only after you agree. It is told these are your words, not measured figures.',
    },
  ];
}

/** Why a set of fields cannot be saved, in a sentence, or null. Unknown keys
 *  are ignored; a missing key saves as empty. */
export function contextProblem(body) {
  for (const f of CONTEXT_FIELDS) {
    const value = body?.[f.key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return `${f.label} has to be text.`;
    if (value.trim().length > CONTEXT_MAX) return `${f.label} is over ${CONTEXT_MAX} characters. Shorten it, then save.`;
  }
  return null;
}

/** The workspace's context, or the state that stands in for it. */
export async function readContext(ws, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/context?ws=${encodeURIComponent(ws)}`);
    if (res.status === 401 || res.status === 403) return { state: 'refused' };
    if (!res.ok) return { state: 'error' };
    const body = await res.json();
    return { state: 'ready', context: { ...emptyContext(), ...(body?.context ?? {}) }, updatedAt: body?.updatedAt ?? null };
  } catch {
    return { state: 'error' };
  }
}

/** One save. A network failure is status 0, never a throw. */
export async function saveContext(ws, context, fetchFn = fetch) {
  try {
    const res = await fetchFn(`/seo/context?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(context),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

/** One sentence for a save that did not happen; the service's reason first. */
export function contextFailureLine(status, body) {
  if (body?.reason) return body.reason;
  if (status === 401 || status === 403) return 'Your seat in this workspace cannot change its context. Nothing was saved.';
  return 'That did not save. Nothing was changed.';
}
