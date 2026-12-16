import * as React from 'react';

// "Show 25 more" for one group of the Errors list (redesign, brief.json change 16): GET /errors-rows reads
// the next page of one group — a lane's `main:<status>` or `fold:<status>`, or a set-aside reason — in the
// room's own order (apps/web/errors-sql.mjs ERRORS_ROWS_SQL). The pages read are kept per group and added
// to the room's rows; a new workspace or window starts over, and a page that lands after that is dropped.

/** The room's rows with every page read since, each issue once. */
export function withPages(issues, extra) {
  const seen = new Set();
  return [...(issues ?? []), ...extra].filter((it) => (seen.has(it.fingerprint) ? false : seen.add(it.fingerprint)));
}

export function useMoreRows(ws, from, to) {
  const [pages, setPages] = React.useState({}); // `${lane}|${group}` → { rows, state: 'idle' | 'busy' | 'failed' }
  const generation = React.useRef(0);
  React.useEffect(() => {
    generation.current += 1;
    setPages({});
  }, [ws, from, to]);

  const load = React.useCallback(async (lane, group, offset) => {
    const key = `${lane}|${group}`;
    const gen = generation.current;
    const put = (fn) => setPages((p) => (gen === generation.current ? { ...p, [key]: fn(p[key]) } : p));
    put((cur) => ({ rows: cur?.rows ?? [], state: 'busy' }));
    try {
      const q = new URLSearchParams({ ws, ...(from && to ? { from, to } : {}), lane, group, offset: String(offset) });
      const res = await fetch(`/errors-rows?${q}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      const got = Array.isArray(body?.issues) ? body.issues : [];
      put((cur) => ({ rows: [...(cur?.rows ?? []), ...got], state: 'idle' }));
    } catch {
      put((cur) => ({ rows: cur?.rows ?? [], state: 'failed' }));
    }
  }, [ws, from, to]);

  const extra = React.useMemo(() => Object.values(pages).flatMap((p) => p.rows), [pages]);
  const more = React.useMemo(() => ({ load, state: (lane, group) => pages[`${lane}|${group}`]?.state }), [load, pages]);
  return { extra, more };
}
