// C7 (docs/design/SPEED-SCALE-BUILD.md) — THE FIRST READS, STARTED ALONGSIDE
// THE SESSION CHECK.
//
// The shell (shell/AuthShell.jsx) imports this only for a browser that was
// signed in last time (shell/boot-hint.js), and fires these reads while
// /api/auth/session is still answering. They go into the shared read cache
// (internals/liveCache.js), keyed by the exact url the dashboard reads, so
// the roster, Home's numbers and the sidebar's counts are there when it mounts.
//
// A refused read (a session that expired since) is swallowed: prefetchQuery
// never throws and logs nothing, and `dropStartup` clears what came back when
// the check says nobody is in, so no answer outlives the gate.
import { liveKey, liveQueryClient, markStartupRead, readJson } from './internals/liveCache';
import { summaryUrl } from './internals/useHomeSummary';
import { summaryQuery, todayIso } from './internals/data/calendar';
import { readsSummary } from './internals/frame';
import { parseRoute } from './internals/route';

const ROSTER_URL = '/workspaces';
const BOOT_CTX = { defaultWs: null, workspaceIds: [] };

/** The reads a load of `hash` makes first: the roster always; with a known
 *  workspace (the URL's ?ws=, else the one a bare /app landed on last time),
 *  the sidebar's counts and, on Home, /summary when its window needs no roster. */
export function startupReads(hash, hintWs) {
  const route = parseRoute(hash, BOOT_CTX);
  const ws = route.ws ?? hintWs ?? null;
  if (!ws) return [ROSTER_URL];
  const urls = [ROSTER_URL];
  if (readsSummary(route.page) && route.rangeKey !== 'live') {
    const q = summaryQuery(route.rangeKey, { fromIso: route.fromIso, toIso: route.toIso, firstDay: null, today: todayIso() });
    if (route.rangeKey !== 'custom' || q) urls.push(summaryUrl(ws, q));
  }
  urls.push(`/insights?ws=${ws}`, `/errors-badge?ws=${ws}`);
  return urls;
}

/** Start every read now; resolves when all have answered or failed. Never rejects. */
export function prefetchStartup(urls) {
  return Promise.all(
    urls.map((url) => {
      markStartupRead(url);
      return liveQueryClient.prefetchQuery({ queryKey: liveKey(url), queryFn: () => readJson(url) });
    }),
  );
}

/** Nobody is in: forget every answer the startup reads brought. */
export function dropStartup() {
  liveQueryClient.cancelQueries();
  liveQueryClient.clear();
}
