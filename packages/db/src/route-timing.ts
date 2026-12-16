/**
 * A5 (SPEED-SCALE-BUILD) — how long each served route takes, from Vercel's own
 * request logs: every function invocation carries `durationMs` for its route.
 * A daily Railway job (scripts/route-timing.ts) reads the last 24 h, keeps
 * p50/p95/max per route in its `job_runs` row, and the admin Alerts tab shows
 * that row — so "p95 per route for the last 24 h" is one place, on prod.
 *
 * Rooms are pages of one static SPA; what a room waits on is its API reads,
 * which are routes here.
 *
 * ponytail: reads every log row of the day, 50 a call — 2026-10-12's 24 h was
 * [removed when published: a note that named a real site or a private business detail]
 * switch to a Vercel log drain or sample.
 */

/** The parts of a request-log row this reads. */
export interface RequestLogRow {
  functionEvents?: Array<{
    source?: string;
    route?: string;
    pathType?: string;
    httpStatus?: number;
    durationMs?: number;
  }>;
  proxyEvents?: Array<{ targetQuery?: string }>;
  requestPath?: string;
}

/**
 * CVA-127: /api/health?deep=1 answers 503 when another job's heartbeat is stale (rollup_lag and
 * job_missed already alert on those), so it is keyed apart; plain /api/health stays the
 * "web is down" signal.
 */
export const DEEP_HEALTH_ROUTE = '/api/health?deep=1';
const isDeep = (row: RequestLogRow) => (row.proxyEvents ?? []).some((p) => /(^|&)deep=1(&|$)/.test(p.targetQuery ?? ''));

/**
 * CVL-811 (CVA-152): The Chat's doors refuse 503 ask_off while Ask is switched off (ask-routes.ts handleAskRoute), and
 * the dashboard asks /list on every load to learn that (CVL-768). They are served by /api/connect/[provider]/[action],
 * so they are keyed apart: that refusal never reads as the Google, GitHub or Shopify connects failing. Only these:
 * the feed, open and memory doors, and the runner's (start, steps, press…), answer while Ask is off and stay on the
 * connect route. ASK_CHAT_DOORS = ASK_ROUTE_PATHS minus feed, open and memory (scripts/tests/route-timing.test.ts).
 */
export const ASK_CHAT_ROUTE = '/api/connect/ask/[chat]';
export const ASK_CHAT_DOORS = ['list', 'thread', 'turn', 'manage', 'share', 'pins', 'projects'] as const;
const CHAT_DOOR = new RegExp(`^/(?:api/)?connect/ask/(?:${ASK_CHAT_DOORS.join('|')})/?$`);
const isChatDoor = (route: string, row: RequestLogRow) => route.startsWith('/api/connect/') && CHAT_DOOR.test(row.requestPath ?? '');

export interface RouteTiming {
  route: string;
  requests: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  errors_5xx: number;
}

/** Nearest-rank percentile of an ascending list (p in 0..100). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

/** p50/p95/max per route over serverless invocations (middleware left out), slowest p95 first. */
export function routeTimings(rows: readonly RequestLogRow[]): RouteTiming[] {
  const byRoute = new Map<string, { durations: number[]; errors: number }>();
  for (const row of rows) {
    for (const fe of row.functionEvents ?? []) {
      if (fe.source !== 'serverless' || fe.pathType === 'middleware') continue;
      if (typeof fe.route !== 'string' || typeof fe.durationMs !== 'number' || fe.durationMs < 0) continue;
      const route = fe.route === '/api/health' && isDeep(row) ? DEEP_HEALTH_ROUTE : isChatDoor(fe.route, row) ? ASK_CHAT_ROUTE : fe.route;
      const entry = byRoute.get(route) ?? { durations: [], errors: 0 };
      entry.durations.push(fe.durationMs);
      if (typeof fe.httpStatus === 'number' && fe.httpStatus >= 500) entry.errors += 1;
      byRoute.set(route, entry);
    }
  }
  return [...byRoute.entries()]
    .map(([route, { durations, errors }]) => {
      const sorted = durations.sort((a, b) => a - b);
      return {
        route,
        requests: sorted.length,
        p50_ms: percentile(sorted, 50),
        p95_ms: percentile(sorted, 95),
        max_ms: sorted[sorted.length - 1]!,
        errors_5xx: errors,
      };
    })
    .sort((a, b) => b.p95_ms - a.p95_ms || a.route.localeCompare(b.route));
}

export interface FetchLogsOptions {
  projectId: string;
  ownerId: string;
  token: string;
  start: number;
  end: number;
  /** Stops a runaway pager; the result says when it stopped early. */
  maxPages?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** CVL-810 (CVA-164): a 429, a 5xx or a thrown call is asked again this many times before the walk fails. */
const RETRIES = 3;

/**
 * One page, asked again on a 429, a 5xx or a thrown call (a timeout): after Retry-After in seconds, at most 60 s,
 * else 2, 4, 8 s. One 429 at call 617 of a 24 h walk failed the whole run on 2026-11-06.
 */
async function askPage(fetchImpl: typeof fetch, url: string, token: string, sleep: (ms: number) => Promise<void>): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    let res: Response | null = null;
    try {
      res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      if (attempt > RETRIES) throw e;
    }
    if (res && (res.ok || (res.status !== 429 && res.status < 500) || attempt > RETRIES)) return res;
    const after = Number(res?.headers.get('retry-after'));
    await sleep(after > 0 ? Math.min(after, 60) * 1000 : 2 ** attempt * 1000);
  }
}

/**
 * Every request-log row in [start, end]. The endpoint ignores `page` and answers the NEWEST 50 rows
 * at or before endDate (measured 2026-10-12), so the walk moves endDate back to the oldest row each
 * call has seen; a row on that boundary comes back twice and is kept once, by requestId.
 */
export async function fetchRequestLogs(opts: FetchLogsOptions): Promise<{ rows: RequestLogRow[]; pages: number; truncated: boolean }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const maxPages = opts.maxPages ?? 2000;
  const rows: RequestLogRow[] = [];
  const seen = new Set<string>();
  let end = opts.end;
  for (let page = 0; page < maxPages; page += 1) {
    const url =
      `https://vercel.com/api/logs/request-logs?projectId=${encodeURIComponent(opts.projectId)}` +
      `&ownerId=${encodeURIComponent(opts.ownerId)}&startDate=${opts.start}&endDate=${end}`;
    const res = await askPage(fetchImpl, url, opts.token, sleep);
    if (!res.ok) throw new Error(`Vercel request logs answered ${res.status} (call ${page + 1})`);
    const body = (await res.json()) as { rows?: Array<RequestLogRow & { requestId?: string; timestamp?: string }>; hasMoreRows?: boolean };
    const batch = body.rows ?? [];
    let fresh = 0;
    let oldest = end;
    for (const row of batch) {
      const id = row.requestId ?? `${row.timestamp}:${rows.length}`;
      const ts = Date.parse(row.timestamp ?? '');
      if (Number.isFinite(ts)) oldest = Math.min(oldest, ts);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push(row);
      fresh += 1;
    }
    // Done: the window is empty, the endpoint says so, or the walk stopped moving.
    if (!body.hasMoreRows || fresh === 0 || oldest <= opts.start) return { rows, pages: page + 1, truncated: false };
    end = oldest;
  }
  return { rows, pages: maxPages, truncated: true };
}
