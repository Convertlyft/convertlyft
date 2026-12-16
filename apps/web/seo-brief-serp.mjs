// CVL-788 option (iv) (Orch 2026-11-06) — THE RESULTS PAGE A BRIEF READS, NEVER ASKING GOOGLE ITSELF.
//
// On 2026-11-06 the live results page (serp/google/organic/live/advanced) gave every organic result as Google's goto
// redirect (43 of 43 over 5 searches), and Google answers a server's goto fetches with a 200 page after a few, so
// resolving them failed in production (13 of 13). The same search bought in task mode, as rank tracking buys it, came
// back with 9 of 9 real addresses in 75 s. So a brief buys its page in task mode (seo-flow-briefs.mjs start(): ONE task a
// build, posted through spend(), polled here for free) and buys the live page only when the task is refused, empty or
// outwaits SERP_TASK_WAIT_MS. A row still without an address takes its breadcrumb's when that names a whole path
// (crumbUrl), checked against the page's own title once read (titleMatches); otherwise it stays unresolved, saying why.
import { dataForSeoGet, isParseFailure, SERP_TASK_GET_ADVANCED_PATH } from './seo-client.mjs';
import { serpOrganic, serpQuestions } from './seo-serp-site.mjs';
import { hostOf } from './seo-flow-text.mjs';
import { MAX_URLS } from './seo-flow-briefs-limits.mjs';

/** How long a brief waits for its task-mode page before it buys the live one (the 2026-11-06 task took 75 s). */
export const SERP_TASK_WAIT_MS = 10 * 60_000;

/** CVL-813 (owner 2026-11-06, option a): how deep a brief buys its search again when page one leaves too few pages to read. */
export const SERP_DEEP_DEPTH = 20;

/** CVL-788: a results page (or tracked rows) with a redirect row among its first ten other sites names no page there. */
export const redirectedRows = (rows, site) => rows.filter((t) => !t.domain || hostOf(t.domain) !== site).slice(0, MAX_URLS * 2).some((t) => !t.url);

/** CVL-788: evidence from before it (a redirect row, none said in relevance.unresolved) is read afresh once. */
export const preFixEvidence = (b) => Boolean(b.relevance?.serp?.some?.((t) => !t?.url) && !b.relevance?.unresolved);

/**
 * CVL-813 (owner 2026-11-06, option a): page one left fewer than MAX_CANDIDATES pages to read once this site, authority
 * and platform results were set aside, so start() bought the search again to SERP_DEEP_DEPTH in task mode (once a
 * build). Its rows, positions 1-20 without this site, addressed as page one's are, with its questions: 'queued' while
 * the task is being made, null when it failed, came back empty or outwaited SERP_TASK_WAIT_MS (page one then stands and
 * nothing more is bought).
 */
export async function readDeepTask(ctx, task, site, now, get = dataForSeoGet) {
  const read = await readSerpTask(ctx, task.id, get);
  if (read.pending) return now.getTime() - Date.parse(task.at) < SERP_TASK_WAIT_MS ? 'queued' : null;
  if (!read.serp) return null;
  const rows = read.serp.organic.filter((o) => o.domain && o.domain !== site && !o.domain.endsWith(`.${site}`)).slice(0, SERP_DEEP_DEPTH);
  return { rows: addressRows(rows), questions: read.serp.questions };
}

/**
 * The task's page, read by its id (free): `{ serp }` when done, `{ pending }` while queued, `{ failed }` when the vendor
 * refused it, it came back empty or could not be read. Never throws: a failed read is the brief's cue for the live page.
 */
export async function readSerpTask(ctx, taskId, get = dataForSeoGet) {
  try {
    const out = await get(`${SERP_TASK_GET_ADVANCED_PATH}/${taskId}`, ctx);
    if (out.failedTasks?.length) return { failed: String(out.failedTasks[0].message ?? 'refused').slice(0, 120) };
    if (out.emptyTasks?.length) return { failed: 'empty' }; // done with no result (Orch review of #2299): not pending
    const r = out.results?.[0];
    if (!r) return { pending: true };
    const items = r.items ?? [];
    if (items.length === 0 || isParseFailure({ itemsCount: r.items_count ?? items.length, seResultsCount: r.se_results_count ?? 0 })) return { failed: 'empty' };
    return { serp: { organic: serpOrganic(items), questions: serpQuestions(items) } };
  } catch (error) {
    return { failed: String(error?.message ?? error).slice(0, 120) };
  }
}

const SLUG = /^[a-z0-9._~%-]+$/;

/**
 * CVL-788 option 4: the page address a breadcrumb names, or why it names none. Its host is the row's site, every step is
 * a path segment (not a label such as "Engagement Rings"), and nothing is cut short ("…"). The 2026-11-06 sample: 13 of
 * 43 goto rows named one (15 cut short, 10 labels, 5 forum rows with no host).
 */
export function crumbUrl(crumb, domain) {
  if (typeof crumb !== 'string' || !crumb.trim()) return { why: 'no-breadcrumb' };
  if (/\.\.\.|…/.test(crumb)) return { why: 'truncated' };
  const [head, ...steps] = crumb.split(/\s+›\s+|\s+>\s+/).map((s) => s.trim());
  let at;
  try { at = new URL(head); } catch { return { why: 'no-host' }; }
  if (at.protocol !== 'https:' && at.protocol !== 'http:') return { why: 'no-host' };
  const host = at.hostname.toLowerCase().replace(/^www\./, '');
  const site = String(domain ?? '').toLowerCase().replace(/^www\./, '');
  if (!site || !(host === site || host.endsWith(`.${site}`))) return { why: 'host-mismatch' };
  const path = [...at.pathname.split('/').filter(Boolean), ...steps];
  if (!path.every((s) => SLUG.test(s))) return { why: 'not-a-path' };
  return { url: `${at.protocol}//${at.host}/${path.join('/')}` };
}

/** Each row with no address takes its breadcrumb's (`fromCrumb`: the read checks its title) or says why not. The
 *  breadcrumb itself leaves every row here: it is never stored. */
export function addressRows(rows) {
  return rows.map(({ breadcrumb, ...t }) => {
    if (t.url) return t;
    const c = crumbUrl(breadcrumb, t.domain);
    return c.url ? { ...t, url: c.url, fromCrumb: true } : { ...t, why: c.why };
  });
}

const FILLER = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'are', 'how', 'what', 'from', 'that', 'this']);
// Letters of any script (Orch review of #2299: a-z alone gave a Cyrillic, Arabic or CJK title no words at all).
const words = (s) => new Set((String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w)));
/* [removed when published: a note that named a real site or a private business detail] */
const brandOf = (domain) => String(domain ?? '').toLowerCase().replace(/^www\./, '').split('.').slice(0, -1).map((l) => l.replace(/-/g, '')).filter(Boolean);
/**
 * CVL-819: the title words that ARE the site's name, words in a row that spell a host label ('Acme Analytics',
 * [removed when published: a note that named a real site or a private business detail]
 */
function brandWords(title, labels) {
  const tokens = String(title ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    let run = '';
    for (let j = i; j < tokens.length && run.length < 64; j += 1) {
      run += tokens[j];
      if (labels.includes(run)) for (let k = i; k <= j; k += 1) out.add(tokens[k]);
    }
  }
  return out;
}

/**
 * A page built from a breadcrumb is the result's own page only when its title or H1 shares at least two thirds of the
 * words (3+ letters, filler left out) of the result's title. A parent or home page does not ('Gear Stories' for 'Best
 * running shoes for flat feet'; OpenReplay's home for 'OpenReplay: the open source alternative to FullStory'), and
 * counts as unreadable, so S1b reads the next result instead.
 * Orch review of #2299: the site's own name counts for nothing (every page of the site carries it: 'Pricing - Acme
 * Analytics' is not 'Acme Analytics | Product analytics'), and a title with no word left to compare proves nothing, so
 * the page is not taken for the result's.
 * ponytail: a word-overlap heuristic; a title rewritten for the results page can fail it, which costs one candidate.
 * @param {string | null | undefined} serpTitle
 * @param {{ title?: string | null, h1?: string | null } | null | undefined} facts
 * @param {string | null} [domain] the result's site, whose own name counts for nothing
 */
export function titleMatches(serpTitle, facts, domain = null) {
  const brand = brandWords(serpTitle, brandOf(domain));
  const want = [...words(serpTitle)].filter((w) => !brand.has(w));
  if (want.length === 0) return false;
  const got = words(`${facts?.title ?? ''} ${facts?.h1 ?? ''}`);
  let shared = 0;
  for (const w of want) if (got.has(w)) shared += 1;
  return shared / want.length >= 2 / 3;
}
