// The parts of the SEO view that are plain arithmetic on what DataForSEO and Convertlyft sent,
// shared by the program (seo.mjs) and the screen (seo-view.js).

/** Convertlyft's own tools that are about search: the SEO room's, the public scan, the crawl and the page reads. */
export const SEO_TOOL = /^cvl_(seo_|public_seo_|crawl_|run_crawl$|site_pages$|page_content$)/;

const priced = (n) => n && !Array.isArray(n) && Array.isArray(n.priority_normal);
const costs = (list) => list.map((c) => ({ type: c.cost_type, cost: c.cost }));

/**
 * What the account's own price list (appendix/user_data) says for an endpoint, or null.
 * The list is laid out by API and function (serp → live → advanced), not by the full path, so words
 * of the path the list does not know at that level (the search engine, the kind of search) are passed
 * over. A word it does know is always followed, and the endpoint's own last word must be the priced
 * one: a price is never borrowed from a level above. When nothing matches, the screen says the cost
 * comes with the answer.
 */
export function listedPrice(tree, path) {
  let n = tree, last = false;
  for (const word of String(path).replace(/^\/v3\//, '').split('/')) {
    if (word.startsWith('{')) continue; // a path parameter is not a word to price
    last = !!n && !Array.isArray(n) && Object.hasOwn(n, word);
    if (last) n = n[word];
  }
  if (!last || !priced(n)) return null;
  const normal = costs(n.priority_normal), high = Array.isArray(n.priority_high) ? costs(n.priority_high) : null;
  return high && JSON.stringify(high) !== JSON.stringify(normal) ? { normal, high } : { normal };
}

/** The listed price of one request with this many tasks, in dollars: per-request charges only, as per-result ones depend on the answer. */
export const listedFloor = (price, tasks = 1) => (price ? price.normal.filter((c) => c.type === 'per_request').reduce((a, c) => a + c.cost, 0) * tasks : 0);

/** Dollars as DataForSEO counts them: a dollar or more to the cent, less than that to the millionth it bills in, without trailing zeros. */
export const usd = (v) => (v == null ? '' : `$${Math.abs(v) >= 1 ? Number(v).toFixed(2) : Number(v).toFixed(6).replace(/(\.\d\d\d*?)0+$/, '$1')}`);

const ROWS = 200, COLUMNS = 12, DEPTH = 3;
function flat(o, pre, depth, out) {
  for (const [k, v] of Object.entries(o)) {
    if (v == null || Array.isArray(v)) continue; // lists stay in the raw answer
    if (typeof v === 'object') { if (depth < DEPTH) flat(v, `${pre}${k}.`, depth + 1, out); } else out[`${pre}${k}`] = v;
  }
  return out;
}

/**
 * The table for an answer: the first list of objects in it (a result's items, else the results
 * themselves), with plain values as columns, nested ones by their dotted name up to three levels.
 * At most 200 rows and 12 columns are drawn; `total` says how many rows the answer had.
 */
export function rowsOf(data) {
  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const results = tasks.flatMap((t) => (Array.isArray(t?.result) ? t.result : [])).filter((r) => r && typeof r === 'object');
  const list = (results.find((r) => Array.isArray(r.items) && r.items.length)?.items || results).filter((r) => r && typeof r === 'object' && !Array.isArray(r));
  const shown = list.slice(0, ROWS).map((r) => flat(r, '', 1, {}));
  const columns = [...new Set(shown.slice(0, 50).flatMap((r) => Object.keys(r)))].slice(0, COLUMNS);
  return { columns, rows: shown.map((r) => columns.map((c) => r[c] ?? null)), total: list.length };
}
