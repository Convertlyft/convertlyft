// S50 — what one request for a crawl's rows may ask the crawler for. Split out
// of seo-spider-client.mjs for the 500-line ceiling; that module re-exports it,
// so every importer and every test mock of it reads the same names.

/**
 * S50 — WHAT ONE ROWS REQUEST MAY ASK FOR, and nothing else reaches the
 * crawler. Names are the crawler's own (GET /api/crawl/rows); each value is
 * bounded in SHAPE here, so a junk parameter is refused on our side of the
 * wire rather than forwarded. Which sorts exist and how large a page may be
 * are the crawler's to say (its 400 comes back as ours), so a sort it adds
 * later needs no change here.
 */
export const ROW_QUERY_KEYS = Object.freeze({
  limit: /^\d{1,6}$/,
  after: /^[A-Za-z0-9_-]{1,1024}$/,
  sort: /^[a-z_]{1,32}$/,
  dir: /^(asc|desc)$/,
  issue: /^[A-Za-z0-9_.:-]{1,128}$/,
  status: /^([1-5]xx|[1-5]\d\d|none)$/,
  documents: /^[01]$/,
  q: /^[^\u0000-\u001f]{1,512}$/,
  template: /^[^\u0000-\u001f]{1,128}$/,
});

/** The rows a request asked for, as a query string the crawler accepts, or
 *  null with the first key that did not fit. */
export function rowQuery(params) {
  const out = new URLSearchParams();
  for (const [key, pattern] of Object.entries(ROW_QUERY_KEYS)) {
    const value = params?.get ? params.get(key) : params?.[key];
    if (value === null || value === undefined) continue;
    const text = String(value);
    if (!pattern.test(text)) return { error: key };
    out.set(key, text);
  }
  return { query: out };
}

/** One page of rows the crawler answers: at most this many, whatever is asked. */
export const ROWS_PAGE_MAX = 500;
