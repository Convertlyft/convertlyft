// S26 — LIST MODE: THE OWNER'S LIST OF ADDRESSES, CHECKED AT THE DOOR.
//
// [removed when published: a note that named a real site or a private business detail]
// it fetches exactly the URLs it is handed, audits each one fully, and follows
// nothing — no link, redirect target, canonical or sitemap. The seam's proof is
// on that side: every listed URL gets a page row and no other URL does. THIS
// file is the other half of the seam, the one Convertlyft owns: what an owner
// may put on the list. It runs in the room, so the form says what it will send
// before anything is sent, and again on the server before the crawl is started
// (seo-actions-audit.mjs `run-list-audit`), so the screen and the server cannot
// disagree about what a valid list is. BROWSER-SAFE ON PURPOSE: no imports.
//
// WHAT A LINE MAY BE:
//   * http or https. Anything else (mailto:, javascript:, ftp:, a bare word, a
//     CSV header) is not a web address and is left out, counted and named.
// [removed when published: a note that named a real site or a private business detail]
//     `www.`, or a subdomain of it. The crawl lands in this site's room as an
//     audit of this site, and a list that reached other people's sites would
//     be a crawl of them on this owner's account.
//   * At most URL_LIST_LIMITS.maxUrlLength characters — the crawler's own
//     limit (LIST_URL_MAX_LENGTH), which is the sitemap protocol's.
//   Blank lines and lines starting with `#` are skipped silently: they are not
//   mistakes.
//
// A SPREADSHEET EXPORT is told apart by its first row: column names, separated
// by commas, semicolons or tabs, and no address among them. Then every row
// gives the column named Address or URL (the first column when none is), read
// as a spreadsheet reads it, quotes and all — so `"https://…?tags=red,blue"`
// stays one address. ANY OTHER TEXT IS A PLAIN LIST, one address a line taken
// whole: a comma or a semicolon inside an address is part of it, and guessing
// otherwise would crawl half of somebody's URL.
//
// REPEATS ARE ONE ADDRESS, by the crawler's own identity: the fragment is
// dropped and the query parameters are compared in sorted order, which is
// what its frontier does (normalizeUrl). Counting them twice would promise a
// row the crawler will never write.
//
// THE SSRF GUARD IS THE CRAWLER'S. Every listed URL goes through the scan
// lane's `assertPublicUrl` at the crawler's start route, which resolves the
// host and refuses a private address. The same-site rule here already keeps
// the list on an address the workspace route vetted when it was saved; the
// guard is what holds if that address ever resolves somewhere it should not.

/** Frozen: a copy that drifted from where each number comes from is the
 *  failure this file exists to prevent. */
export const URL_LIST_LIMITS = Object.freeze({
  /* [removed when published: a note that named a real site or a private business detail]
   *  plan allows (packages/db/src/plans.ts, 50 / 200 / 500 by tier; MAX_PAGES
   *  in seo-actions-audit.mjs). A list crawl's page budget IS its list, so a
   *  longer list would buy a bigger crawl than any audit may be. The crawler's
   *  own ceiling is higher (2,000) and binds every caller holding its token. */
  maxUrls: 500,
  /** The crawler's LIST_URL_MAX_LENGTH: the sitemap protocol's limit on a <loc>. */
  maxUrlLength: 2048,
  /** The addresses, added up. The action route reads at most 64 KB of body
   *  (MAX_BODY in seo-guards.mjs) and refuses anything longer as a bad body,
   * [removed when published: a note that named a real site or a private business detail]
   *  commas around each, stays under it with room for the rest of the
   *  request. Said here, in a sentence, instead. */
  maxChars: 60_000,
});

/** Why a line was left out. */
export const SKIP_WHY = Object.freeze({
  notWebAddress: 'not a web address',
  offSite: 'not on your site',
  tooLong: 'too long',
});

const bareHost = (host) => String(host).toLowerCase().replace(/^www\./, '');

/** The host every listed address must be on, or null when the site address
 *  is missing or is not a web address. */
export function siteHostOf(site) {
  if (!site) return null;
  try {
    const u = new URL(String(site));
    return u.protocol === 'http:' || u.protocol === 'https:' ? bareHost(u.hostname) : null;
  } catch {
    return null;
  }
}

/** Whether a web address is ON a site: its host, the same host with or without
 *  `www.`, or a subdomain of it. The one rule for a listed address and for a
 *  claimed free scan (seo-claim-site.mjs). */
export function onSite(url, site) {
  const host = siteHostOf(site);
  const candidate = siteHostOf(url);
  return Boolean(host && candidate) && (candidate === host || candidate.endsWith(`.${host}`));
}

/** One row's cells, as a spreadsheet reads them: a quoted cell may hold the
 *  separator, and `""` inside quotes is one quote. */
function cellsOf(line, sep) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === '') quoted = true;
    else if (ch === sep) { cells.push(cell.trim()); cell = ''; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** The sheet a first row describes — its separator and the column the
 *  addresses are in — or null when the text is a plain list. */
function sheetOf(firstRow) {
  if (!firstRow || firstRow.includes('://')) return null;
  const sep = [',', '\t', ';'].find((s) => firstRow.includes(s));
  if (!sep) return null;
  const names = cellsOf(firstRow, sep).map((n) => n.toLowerCase());
  const named = names.findIndex((n) => n === 'address' || n === 'url');
  return { sep, column: named === -1 ? 0 : named };
}

/** The crawler's identity for a URL: no fragment, query parameters sorted. */
function identityOf(u) {
  const copy = new URL(u.href);
  copy.hash = '';
  copy.searchParams.sort();
  return copy.href;
}

const clip = (s) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

/**
 * The candidate addresses in pasted or uploaded TEXT, one per line, in order:
 * notes and blank lines dropped, a spreadsheet read by its Address or URL
 * column, a plain line taken whole (outer quotes removed). Nothing is judged
 * here — that is `checkUrlList`'s, which the server runs on the array the
 * form sends, so the text rules never meet input that is no longer text.
 */
export function linesOfList(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
  const sheet = sheetOf(lines[0]);
  return (sheet ? lines.slice(1) : lines).map((line) => (sheet
    ? (cellsOf(line, sheet.sep)[sheet.column] ?? '')
    : line.replace(/^"(.*)"$/, '$1')));
}

/** The form's reading of the text it holds: `checkUrlList(linesOfList(text))`. */
export function readUrlList(text, site) {
  return checkUrlList(linesOfList(text), site);
}

/**
 * Check candidate addresses against the workspace's site. The form runs it on
 * what it read out of the text, and `run-list-audit` on the array it was sent:
 * one rule, the same input shape on both sides.
 *
 * Returns
 *   urls       the addresses that will be sent, in the order given, each with
 *              its fragment removed and otherwise as typed (parsed, so a
 *              host's capitals are lowered and spaces are encoded)
 *   ok         true when there is at least one and the list is within limits
 *   reason     why `ok` is false, as a sentence — null for an empty form, which
 *              is not a mistake
 *   repeats    candidates that named an address already on the list
 *   skipped    { notWebAddress, offSite, tooLong } counts
 *   examples   up to three of the skipped candidates, clipped, each with its why
 */
export function checkUrlList(candidates, site) {
  const host = siteHostOf(site);
  const urls = [];
  const seen = new Set();
  const skipped = { notWebAddress: 0, offSite: 0, tooLong: 0 };
  const examples = [];
  let repeats = 0;
  let chars = 0;
  const skip = (why, line) => {
    skipped[why] += 1;
    if (examples.length < 3) examples.push({ line: clip(line), why: SKIP_WHY[why] });
  };

  for (const raw of candidates) {
    const candidate = String(raw).trim();
    if (candidate === '') continue;
    if (candidate.length > URL_LIST_LIMITS.maxUrlLength) { skip('tooLong', candidate); continue; }
    let parsed;
    try { parsed = new URL(candidate); } catch { skip('notWebAddress', candidate); continue; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { skip('notWebAddress', candidate); continue; }
    if (!host || !onSite(parsed.href, site)) { skip('offSite', candidate); continue; }
    parsed.hash = '';
    if (parsed.href.length > URL_LIST_LIMITS.maxUrlLength) { skip('tooLong', candidate); continue; }
    const id = identityOf(parsed);
    if (seen.has(id)) { repeats += 1; continue; }
    seen.add(id);
    urls.push(parsed.href);
    chars += parsed.href.length;
  }

  let reason = null;
  if (!host) {
    reason = 'This workspace has no site address on record, so there is no site to check the list against. '
      + 'Set it in Settings first.';
  } else if (urls.length > URL_LIST_LIMITS.maxUrls) {
    reason = `That is ${urls.length.toLocaleString()} addresses. A list crawl takes at most `
      + `${URL_LIST_LIMITS.maxUrls.toLocaleString()} at a time; split the list and crawl it in parts.`;
  } else if (chars > URL_LIST_LIMITS.maxChars) {
    reason = `Those addresses add up to ${chars.toLocaleString()} characters, more than one list crawl can `
      + `carry (${URL_LIST_LIMITS.maxChars.toLocaleString()}). Split the list and crawl it in parts.`;
  } else if (urls.length === 0 && skipped.notWebAddress + skipped.offSite + skipped.tooLong > 0) {
    reason = `None of those lines is an address on your site (${host}), so there is nothing to crawl.`;
  }
  return { urls, ok: reason === null && urls.length > 0, reason, repeats, skipped, examples };
}

/** The skipped lines and repeats, said in one line; '' when there are none. */
export function skippedLine(read) {
  const parts = [];
  const { notWebAddress, offSite, tooLong } = read.skipped;
  const n = (count, what) => `${count.toLocaleString()} ${count === 1 ? 'line' : 'lines'} ${what}`;
  if (notWebAddress > 0) parts.push(n(notWebAddress, `left out: ${SKIP_WHY.notWebAddress}`));
  if (offSite > 0) parts.push(n(offSite, `left out: ${SKIP_WHY.offSite}`));
  if (tooLong > 0) parts.push(n(tooLong, `left out: ${SKIP_WHY.tooLong}`));
  if (read.repeats > 0) {
    parts.push(`${read.repeats.toLocaleString()} ${read.repeats === 1 ? 'repeat' : 'repeats'} counted once`);
  }
  return parts.join(' · ');
}

/**
 * Was this stored crawl a list crawl? Read off the crawler's own record of the
 * run — `summary.run.config.listUrls`, which the poll copies from
 * /api/crawl/status exactly as the crawler stored it. This is the marker S27
 * reads: a list crawl never alerts and is never a change-alert baseline.
 */
export function listCrawlSize(summary) {
  const list = summary?.run?.config?.listUrls;
  return Array.isArray(list) && list.length > 0 ? list.length : null;
}
