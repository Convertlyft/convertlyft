// S23 — ONE REQUEST TO ONE OF THE ROOM'S CRAWL DOORS, AS A HOOK.
//
// The expert layer reads two doors, GET /seo/audit/rows (S50) and
// GET /seo/audit/compare (S23), and both answer ONE PAGE per request. This is
// the read both grids share: it fetches the page a query names, keeps the
// last answer it was given for THAT query only (an answer for the previous
// filter must never be drawn under the new one), and hands back a refusal as
// the door's own status and body — a refusal is something to say, never an
// empty page.

import * as React from 'react';

/** One page from a door, or a thrown `{ status, body }`. Pure, so it is tested without a browser. */
export async function fetchDoor(path, query, fetcher = globalThis.fetch) {
  const res = await fetcher(`${path}?${query}`);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status, body });
  return body;
}

/**
 * `{ state: 'loading' | 'ready' | 'refused', page, status, body }` for `path?query`.
 * A null query reads nothing and stays 'loading'.
 */
export function useDoorPage(path, query) {
  const key = query === null ? null : `${path}?${query}`;
  const [answer, setAnswer] = React.useState({ key: null, state: 'loading', page: null, status: null, body: null });
  React.useEffect(() => {
    if (key === null) return undefined;
    let cancelled = false;
    fetchDoor(path, query)
      .then((page) => { if (!cancelled) setAnswer({ key, state: 'ready', page, status: 200, body: null }); })
      .catch((error) => {
        if (!cancelled) setAnswer({ key, state: 'refused', page: null, status: error?.status ?? null, body: error?.body ?? null });
      });
    return () => { cancelled = true; };
  }, [key, path, query]);
  if (answer.key !== key) return { state: 'loading', page: null, status: null, body: null };
  return answer;
}
