/**
 * THE FREE SCAN, FROM THE SERVER (Agent Surface S5 — D6, D7, P14).
 *
 * The no-account MCP door asks the crawler exactly what the free /seo-audit
 * page asks it, over the same three anonymous routes, so a scan an AI starts is
 * the scan a person would have seen and opens on that page by its id:
 *
 *   POST /api/scan                         { url } — and nothing else. The
 *        crawler's schema is strict and its lane fixes the crawl: FREE_SCAN_PAGES pages,
 *        robots.txt obeyed, sitemap read, no JavaScript, a 24-hour cache.
 *   GET  /api/scan/stream?scanId=          the live stream; its `summary`
 *        frame is the crawler's closing numbers, built from the stored run.
 *   GET  /api/scan/agent-readiness?scanId= what the same crawl found about AI
 *        agents — no second crawl.
 *
 * NOTHING HERE COMPUTES A FACT ABOUT THE SITE. The summary is passed on as the
 * crawler sent it; `public-scan-readout.ts` only chooses and words it.
 *
 * No crawler token is sent to widen these routes: they are the public lane,
 * and a token would not widen them (the crawler refuses a credentialed write
 * under the public-scan tenant). The one exception is `ScanRelay` below: the
 * token rides on POST /api/scan only to vouch for the caller's address.
 */

export class PublicScanRefused extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = 'PublicScanRefused';
  }
}

/** The shape a scan id takes — the crawler's own pattern for a result link. */
export const SCAN_ID_PATTERN = /^[A-Za-z0-9-]{8,80}$/;

/** About 45 seconds (D7): a fresh scan took 33 in our test. */
export const SCAN_WAIT_MS = 45_000;

type FetchLike = typeof fetch;

export interface PublicScanStart {
  scanId: string;
  target: string;
  cached: boolean;
  /** When the reused scan finished; null for a fresh one. */
  scannedAt: string | null;
  maxPages: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  try {
    const j = (await res.json()) as unknown;
    return typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Who we are starting a scan for. Every MCP scan reaches the crawler from our
 * server's address, so without this all callers share the crawler's one
 * per-address limit. The crawler trusts the address header only beside its own
 * token, so either half missing sends neither (a no-op, not a guess).
 */
export interface ScanRelay {
  token: string;
  clientIp: string;
  /** Backlog 93: `ws:<id>` for a signed-in caller, so the crawler limits per workspace. */
  callerKey?: string;
}

export const CLIENT_IP_HEADER = 'x-convertlyft-client-ip';
export const CALLER_HEADER = 'x-convertlyft-caller';

/** CVL-541: when to come back, from the crawler's own seconds rounded up to whole minutes (never sooner than it said);
 *  without a time from it, `otherwise`. */
export function tryAgainIn(seconds: number | null, otherwise: string): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return otherwise;
  const m = Math.ceil(seconds / 60);
  return `Try again in ${m === 1 ? 'a minute' : `${m} minutes`}.`;
}

/** CVL-723: what an Ask step's scan sends besides its url: it follows no redirect (sp#280's maxRedirects; the crawler's
 *  strict schema refuses anything else, so siteOnly is never sent). */
export const ASK_SCAN_NARROWING = Object.freeze({ maxRedirects: 0 } as const);

export async function startPublicScan(
  base: string, url: string, fetchImpl: FetchLike = fetch, relay?: ScanRelay, narrow?: typeof ASK_SCAN_NARROWING,
): Promise<PublicScanStart> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Backlog 93: the crawler keys its limit on the caller key when one is sent,
  // else on the address; the address still rides beside it when we have one.
  if (relay?.token && (relay.callerKey || relay.clientIp)) {
    headers.authorization = `Bearer ${relay.token}`;
    if (relay.callerKey) headers[CALLER_HEADER] = relay.callerKey;
    if (relay.clientIp) headers[CLIENT_IP_HEADER] = relay.clientIp;
  }
  let res: Response;
  try {
    res = await fetchImpl(`${base}/api/scan`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url, ...narrow }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new PublicScanRefused('The crawler did not answer. This is on our side. Try again later.', 'crawler_unreachable');
  }
  const body = await bodyOf(res);
  // The crawler's refusals are its own sentences about the request, never page text.
  const said = str(body.error);
  if (res.status === 400) throw new PublicScanRefused(said ?? 'That address cannot be scanned.', 'bad_url');
  // CVL-541: the time to come back is the crawler's own, said (and sent on as retry_after_seconds) only when it sent one:
  // its body's retryAfterSeconds, as the pages read it. The queue-full Retry-After header is a constant (60), not when
  // the queue frees, so it is not a time to promise (Orch review of #1869).
  const sent = num(body.retryAfterSeconds);
  const wait = sent !== null && sent > 0 ? sent : null;
  if (res.status === 429) {
    // [removed when published: a note that named a real site or a private business detail]
    const why = body.reason === 'host'
      ? 'This site was scanned several times in the last few minutes, so the crawler will not start another scan of it yet.'
      : 'The crawler is refusing new scans for now: its own limit on how often one caller may start a scan.';
    throw new PublicScanRefused(`${why} ${tryAgainIn(wait, 'Try again later.')}`, 'crawler_rate_limited', wait);
  }
  if (res.status === 503) {
    throw new PublicScanRefused(`${said ?? 'The crawler is at capacity right now.'} ${tryAgainIn(wait, 'Try again later.')}`, 'crawler_busy', wait);
  }
  const scanId = str(body.scanId);
  if (res.status !== 200 || !scanId) {
    throw new PublicScanRefused(said ?? 'The crawler could not start a scan of that site.', 'scan_not_started');
  }
  return {
    scanId,
    target: str(body.target) ?? url,
    cached: body.cached === true,
    scannedAt: body.cached === true ? str(body.scannedAt) : null,
    maxPages: num(body.maxPages),
  };
}

/** The stream's first frame. */
export interface OpenFrame {
  runId?: string;
  startUrl?: string;
  status?: string;
  maxPages?: number;
  startedAt?: number | null;
}

/** The crawler's closing numbers, as `summaryFrame` in its stream route builds them. */
export interface ScanSummary {
  runId?: string;
  pagesOpened?: number;
  severity?: Record<string, number>;
  /** scope 'run' (CVL-446): a site-wide finding, with no member pages. */
  /** `impactClass` and `technical` (CVL-461 S13): the fix-first keys, sent while the crawler's SPIDER_FIXFIRST_V2 is on. */
  topIssues?: Array<{ id: string; title?: string; severity?: string; pageCount?: number; samples?: string[]; scope?: string; impactClass?: string; technical?: boolean }>;
  notMeasured?: string[];
  shellPages?: number;
  /** CVL-461 S53: noindex login, cart and account pages (read from their address) whose noindex the crawler did not raise. */
  onPurpose?: { count: number; reason: string; samples: string[] } | null;
  score?: {
    /** `measured` (CVL-793 Q2, sp#276): the checks that ran, of every check the formula knows; absent from a summary
     *  stored before the crawler sent it. */
    overall: { state: string; value: number | null; display: string; measured?: { ran: number; total: number } | null };
    pillars: Array<{ id: string; label: string; state: string; value: number | null; display: string; floored?: boolean }>;
    fixFirst: Array<{
      issueId: string; title: string; pillarLabel: string; severity: string; inOverall: boolean;
      pointsDisplay: string; pillarPointsDisplay: string; deductionDisplay: string; pillar: string;
      siteLevel: boolean; pagesAffected: number; pagesMeasured: number;
      unconfirmed?: boolean; impactClass?: string; technical?: boolean;
    }>;
  } | null;
  agents?: Record<string, unknown> | null;
  /** CVL-510: every finding's id in the crawler's business order; absent with its flag off. */
  order?: string[];
  /** CVL-510: the pages the scan read (the free page's one plain line). */
  scanned?: { pages: number };
  /** The URLs the site's sitemap lists, and whether that count is only a lower bound (CVL-560: the cap's `next`). */
  sitemapDeclared?: number | null;
  sitemapDeclaredIsLowerBound?: boolean;
}

export type ScanWatch =
  | { state: 'done'; summary: ScanSummary | null; open: OpenFrame | null; /** CVL-560: the last progress frame's pages still queued. */ queued?: number }
  | { state: 'running'; open: OpenFrame | null; crawled: number }
  | { state: 'ended'; status: string; reason: string | null; /** CVL-509: the crawler's failure reason, when it names one (a wall at the start page). */ code?: string | null; open: OpenFrame | null }
  | { state: 'cancelled' };

export interface WatchOptions {
  waitMs?: number;
  /** The caller's request: a client that disconnects cancels the wait. */
  signal?: AbortSignal;
  /** Pages opened so far, reported only when the count moves forward. */
  onProgress?: (p: { crawled: number; maxPages: number | null }) => void;
  fetchImpl?: FetchLike;
}

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'interrupted']);

/**
 * Watch one scan until the crawler's summary arrives, the scan ends some other
 * way, the wait runs out, or the caller goes away. A finished scan replays the
 * whole stream at once, so reading a result later is the same call.
 */
export async function watchPublicScan(base: string, scanId: string, opts: WatchOptions = {}): Promise<ScanWatch> {
  const { waitMs = SCAN_WAIT_MS, signal, onProgress, fetchImpl = fetch } = opts;
  if (signal?.aborted) return { state: 'cancelled' };
  const stop = new AbortController();
  let why: 'timeout' | 'cancelled' | null = null;
  const timer = setTimeout(() => { why ??= 'timeout'; stop.abort(); }, waitMs);
  const onGone = () => { why ??= 'cancelled'; stop.abort(); };
  signal?.addEventListener('abort', onGone, { once: true });

  let open: OpenFrame | null = null;
  let summary: ScanSummary | null = null;
  let crawled = 0;
  let queued = 0;
  try {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/scan/stream?scanId=${encodeURIComponent(scanId)}`, {
        headers: { accept: 'text/event-stream' },
        signal: stop.signal,
      });
    } catch {
      if (why === 'cancelled') return { state: 'cancelled' };
      if (why === 'timeout') return { state: 'running', open, crawled };
      throw new PublicScanRefused('The crawler did not answer. This is on our side. Try again later.', 'crawler_unreachable');
    }
    if (res.status === 404) {
      throw new PublicScanRefused(`No scan with id ${scanId}. It may be mistyped, or older than the crawler keeps scans.`, 'scan_not_found');
    }
    if (!res.ok || !res.body) {
      throw new PublicScanRefused('The crawler could not open that scan just now. Try again later.', 'crawler_unreachable');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        break;
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: ?(.*)$/m.exec(block)?.[1]?.trim();
        const dataLine = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        let data: Record<string, unknown> | null = null;
        try { data = dataLine ? (JSON.parse(dataLine) as Record<string, unknown>) : null; } catch { data = null; }
        if (!event || !data) continue;
        if (event === 'open') open = data as OpenFrame;
        else if (event === 'progress') {
          const n = num(data.crawled);
          queued = num(data.queued) ?? queued;
          if (n !== null && n > crawled) {
            crawled = n;
            onProgress?.({ crawled: n, maxPages: num(data.maxPages) ?? num(open?.maxPages) });
          }
        } else if (event === 'summary') summary = data as ScanSummary;
        else if (event === 'done') {
          const status = str(data.status) ?? 'unknown';
          // A stream that hit its own wall-clock ceiling ends with the run still going.
          if (!TERMINAL.has(status)) return { state: 'running', open, crawled };
          if (status === 'done') return { state: 'done', summary, open, queued };
          return { state: 'ended', status, reason: str(data.reason), code: str(data.code), open };
        }
      }
    }
    if (why === 'cancelled') return { state: 'cancelled' };
    return { state: 'running', open, crawled };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onGone);
    stop.abort();
  }
}

/** The crawler's public agent-readiness view of one scan (its S39 selection). */
export interface AgentReadinessView {
  scanId: string;
  target: string;
  status: string;
  finishedAt: string | null;
  assessment: {
    level: { code: string | null; name: string; reason: string | null; heldAt: { next: string; because: string; checks: string[] } | null; notMeasured: string[] };
    pillars: Array<{ code: string; name: string; adopted: boolean | null; score: number | null; display: string }>;
    counts: Record<string, number>;
  } | null;
  reason: string | null;
  pagesConsidered: number | null;
  /** CVL-461 S17: when the site's probes were sent (an earlier scan's date when this one reused them); absent when not recorded. */
  checkedAt?: string;
  aiAccess: {
    robotsTxt: boolean | null;
    llmsTxt: boolean | null;
    agents: Array<{ agent: string; vendor: string; purpose: string; robots_allows: boolean | null; live_verdict: string; note: string | null }>;
  } | null;
}

export async function readPublicAgentReadiness(
  base: string,
  scanId: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ state: 'ready'; view: AgentReadinessView } | { state: 'not-ready'; runStatus: string }> {
  let res: Response;
  try {
    res = await fetchImpl(`${base}/api/scan/agent-readiness?scanId=${encodeURIComponent(scanId)}`, { signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new PublicScanRefused('The crawler did not answer. This is on our side. Try again later.', 'crawler_unreachable');
  }
  const body = await bodyOf(res);
  if (res.status === 404) throw new PublicScanRefused(`No scan with id ${scanId}.`, 'scan_not_found');
  if (res.status === 409) return { state: 'not-ready', runStatus: str(body.runStatus) ?? 'unknown' };
  if (!res.ok) throw new PublicScanRefused('The crawler could not read that scan’s agent result just now.', 'crawler_unreachable');
  return { state: 'ready', view: body as unknown as AgentReadinessView };
}
