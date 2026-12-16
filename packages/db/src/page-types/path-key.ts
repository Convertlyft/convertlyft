/**
 * THE PATH KEY — the page type store's key, and the one thing every reader joins it on
 * (cvl-pt-work ARCHITECTURE C3). Its SQL twin is `public.cvl_page_path_key(text)` in 0311, and
 * packages/db/tests/page-types-path-key.test.ts holds the two equal on a case table and on
 * generated input.
 *
 * The rules extend `normalizePath` (stage-rules.ts) — lower case, no query, no fragment, no
 * trailing slash — with what a stored key needs:
 *   - an absolute URL keeps its path only (scheme://host[:port] dropped);
 *   - root is "/" (never "");
 *   - runs of slashes collapse;
 *   - percent-encoded UTF-8 is decoded, so /%D8%B9%D9%86 and /عن are one page; a run that is not
 *     valid UTF-8 (or holds a NUL, which Postgres text cannot) is left encoded;
 *   - ONLY ASCII is lower-cased, on both sides: Postgres lower() follows the database locale
 *     (ASCII-only under "C"), and a key that changed with the locale would split history;
 *   - a fragment that starts with "/" is a hash-router route (R14) and is kept, normalised the
 *     same way; any other fragment is an anchor and goes;
 *   - the locale segment is KEPT: /ar/about and /about are different pages with different visits.
 *     Rules v2 strips it for matching only.
 *
 * The order of the steps is the SQL twin's order, and changing one means changing both.
 */

const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Decode each run of %XX that is valid UTF-8; leave any other run as written. */
function decodeRuns(s: string): string {
  return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    const bytes = Uint8Array.from(run.slice(1).split('%'), (h) => parseInt(h, 16));
    if (bytes.includes(0)) return run;
    try {
      return UTF8.decode(bytes);
    } catch {
      return run;
    }
  });
}

function normalisePath(path: string): string {
  let p = decodeRuns(path).replace(/[A-Z]+/g, (m) => m.toLowerCase()).replace(/\/+/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+$/, '');
  return p === '' ? '/' : p;
}

/** The store key of a path or an absolute URL. */
export function pagePathKey(pathOrUrl: string): string {
  const rest = String(pathOrUrl ?? '').replace(ORIGIN, '');
  const hash = rest.indexOf('#');
  const beforeHash = hash < 0 ? rest : rest.slice(0, hash);
  const fragment = hash < 0 ? '' : rest.slice(hash + 1);
  const key = normalisePath(beforeHash.split('?')[0]!);
  return fragment.startsWith('/') ? `${key}#${normalisePath(fragment.split('?')[0]!)}` : key;
}

/**
 * Not a page (owner 2026-10-17): files the crawl follows — images and other media, scripts, styles,
 * fonts, feeds, text and markdown such as /agents.md, and Shopify's /cdn/ — are never typed, so they
 * do not sit in the Page types room as "Not sorted yet". `key` is a page path key.
 */
const FILE_EXT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|mp4|webm|mov|m4v|mp3|wav|ogg|pdf|zip|gz|css|js|mjs|map|json|xml|rss|atom|txt|md|csv|woff2?|ttf|otf|eot)$/i;
export function notAPage(key: string): boolean {
  return FILE_EXT.test(key) || /^\/cdn(?:-cgi)?\//.test(key);
}

/**
 * CVL-399 item 11: is this crawled row a page? The page list counted /llms.txt, /openapi.json and /.well-known/*.json
 * as indexable pages. A content type, when the row carries one, decides (HTML or XHTML only); so does the crawler's
 * own "not a document" (`bodyAudited: false`); otherwise the address, by the rule above.
 */
export function isCrawlPage(row: { url?: unknown; contentType?: unknown; content_type?: unknown; bodyAudited?: unknown; statusCode?: unknown }): boolean {
  const type = typeof row.contentType === 'string' ? row.contentType : typeof row.content_type === 'string' ? row.content_type : '';
  if (type.trim() !== '') return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type);
  // A page answering an error has no body to audit either, and it is still a page — the broken one the owner fixes.
  const failed = typeof row.statusCode === 'number' && row.statusCode >= 400;
  if (row.bodyAudited === false && !failed) return false;
  return typeof row.url === 'string' && !notAPage(pagePathKey(row.url));
}
