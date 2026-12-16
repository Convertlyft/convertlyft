/**
 * THE NO-ACCOUNT DOOR'S FOUR TOOLS (Agent Surface S5 — D6, D7, P14).
 *
 * `runPublicTool` is the one implementation. The production MCP door
 * (`.archive/web/lib/mcp/public-door.ts`) calls it directly — with or without
 * a token — because it alone knows the caller's address, whether the client
 * can take progress over a stream, and when the client went away. The catalogue
 * entries below call it too, so the in-process catalogue and the registry stay
 * one list (`registry-drift.test.ts`); there the scan limit is kept per
 * workspace, since no address is known.
 *
 * What a scan says is the crawler's (`packages/db/src/public-scan*.ts`); the
 * limits are `packages/db/src/public-door-limits.ts`.
 */
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import type { PgDriver } from '../../../../packages/db/src/driver';
import { searchDocs, type DocSection } from '../../../../packages/db/src/docs-search';
import {
  logPublicScan,
  scanAllowance,
  spendScan,
  type PublicLimitHit,
} from '../../../../packages/db/src/public-door-limits';
import {
  PublicScanRefused,
  SCAN_ID_PATTERN,
  readPublicAgentReadiness,
  startPublicScan,
  ASK_SCAN_NARROWING,
  watchPublicScan,
  type PublicScanStart,
  type ScanWatch,
} from '../../../../packages/db/src/public-scan';
import { readinessResult, runningResult, scanResult, stoppedText } from '../../../../packages/db/src/public-scan-readout';
import { SHARED_ORDER_FLAG } from '../../../../packages/db/src/fix-first-order';
import { spiderBase, spiderToken } from '../../../../packages/db/src/spider-crawl';
import { nonWebScheme } from '../../../../packages/db/src/crawl-jobs';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { isAskStepCaller } from '../../../../packages/db/src/ask-step-credential';

export const PUBLIC_SITE = 'https://convertlyft.example';

export interface PublicRunOptions {
  db: PgDriver;
  /** Whose scans count against the 5 a day: `ip:<address>`, or `ws:<workspace>`. */
  scanKey: string;
  /** The caller's address to relay to the crawler when `scanKey` is not one (#93). */
  relayIp?: string;
  signal?: AbortSignal;
  onProgress?: (p: { crawled: number; maxPages: number | null }) => void;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  waitMs?: number;
  site?: string;
  /** cvl_docs_search: sections held in code beside the public llms files (skills, install guides, metric definitions). */
  docSections?: readonly DocSection[];
  /** CVL-723: the caller's credential (`pat:<token_id>`) and whether it is the in-process Ask seat: an Ask step's scan
   *  is narrowed (ASK_SCAN_NARROWING), decided in begin() from the credential itself (isAskStepCaller). */
  credential?: string;
  askSeat?: boolean;
}

export type PublicAnswer =
  | { kind: 'ok'; payload: Record<string, unknown>; text: string }
  /** One of the door's own limits: the transport answers HTTP 429 with Retry-After. */
  | { kind: 'limited'; hit: PublicLimitHit }
  /** A refusal the model can act on: a tool error. */
  | { kind: 'refused'; message: string; detail: Record<string, unknown> }
  /** The client went away; nobody is listening for an answer. */
  | { kind: 'cancelled' };

const refused = (message: string, code: string, extra: Record<string, unknown> = {}): PublicAnswer => ({
  kind: 'refused',
  message,
  detail: { code, ...extra },
});

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Start a scan (or reuse the crawler's cached one), counting only a new one. */
async function begin(
  name: string,
  url: string,
  base: string,
  opts: PublicRunOptions,
): Promise<{ hit: PublicLimitHit; started?: never } | { hit?: never; started: PublicScanStart }> {
  const hit = await scanAllowance(opts.db, opts.scanKey);
  if (hit) return { hit };
  // The caller's address is relayed only when the scan key is one (the door's
  // `ip:<address>`); a workspace-keyed call from the catalogue has none to give.
  const clientIp = opts.relayIp ?? (opts.scanKey.startsWith('ip:') ? opts.scanKey.slice(3) : '');
  const token = spiderToken((opts.env ?? process.env) as never);
  // Backlog 93: a signed-in caller is limited per workspace on the crawler too.
  const callerKey = opts.scanKey.startsWith('ws:') ? opts.scanKey : undefined;
  const askStep = await isAskStepCaller(opts.db as never, opts.credential, opts.askSeat ? 'ask' : undefined);
  const started = await startPublicScan(base, url, opts.fetchImpl, { token, clientIp, ...(callerKey ? { callerKey } : {}) },
    askStep ? ASK_SCAN_NARROWING : undefined);
  if (!started.cached) await spendScan(opts.db, opts.scanKey);
  await logPublicScan(opts.db, { scanId: started.scanId, tool: name, target: started.target, cached: started.cached });
  return { started };
}

function watchOpts(opts: PublicRunOptions) {
  return { signal: opts.signal, onProgress: opts.onProgress, fetchImpl: opts.fetchImpl, waitMs: opts.waitMs };
}

function stopped(w: Extract<ScanWatch, { state: 'ended' }>, scanId: string): PublicAnswer {
  return refused(
    stoppedText(w),
    'scan_stopped',
    { scan_id: scanId, run_status: w.status },
  );
}

async function seoScan(name: string, args: Record<string, unknown>, base: string, opts: PublicRunOptions): Promise<PublicAnswer> {
  const site = opts.site ?? PUBLIC_SITE;
  let scanId: string;
  let meta: { target: string | null; cached: boolean | null; scannedAt: string | null };
  if (name === 'cvl_public_seo_scan') {
    const url = text(args.url);
    if (!url) return refused('Send the site to scan as url, like https://example.com.', 'invalid_arguments');
    const began = await begin(name, url, base, opts);
    if (began.hit) return { kind: 'limited', hit: began.hit };
    scanId = began.started.scanId;
    meta = { target: began.started.target, cached: began.started.cached, scannedAt: began.started.scannedAt };
  } else {
    const id = text(args.scan_id);
    if (!id || !SCAN_ID_PATTERN.test(id)) return refused('Send the scan_id cvl_public_seo_scan returned.', 'invalid_arguments');
    scanId = id;
    meta = { target: null, cached: null, scannedAt: null };
  }
  const watch = await watchPublicScan(base, scanId, watchOpts(opts));
  if (watch.state === 'cancelled') return { kind: 'cancelled' };
  if (watch.state === 'ended') return stopped(watch, scanId);
  if (watch.state === 'running') {
    const r = runningResult(scanId, meta.target ?? watch.open?.startUrl ?? null, watch.crawled, site);
    return { kind: 'ok', payload: r.payload, text: r.text };
  }
  // CVL-461 S13 (seo_shared_order): the free scan's top 3 in the one fix-first order, as the room lists them.
  const r = scanResult(scanId, watch, meta, site, { sharedOrder: await isFlagOn(opts.db as never, SHARED_ORDER_FLAG) });
  return { kind: 'ok', payload: r.payload as unknown as Record<string, unknown>, text: r.text };
}

async function readinessTool(name: string, args: Record<string, unknown>, base: string, opts: PublicRunOptions): Promise<PublicAnswer> {
  const site = opts.site ?? PUBLIC_SITE;
  let scanId = text(args.scan_id);
  let target: string | null = null;
  if (scanId) {
    if (!SCAN_ID_PATTERN.test(scanId)) return refused('That is not a scan_id. Send the one cvl_public_seo_scan returned, or a url.', 'invalid_arguments');
  } else {
    const url = text(args.url);
    if (!url) return refused('Send url (the site, like https://example.com) or scan_id (from cvl_public_seo_scan).', 'invalid_arguments');
    const began = await begin(name, url, base, opts);
    if (began.hit) return { kind: 'limited', hit: began.hit };
    scanId = began.started.scanId;
    target = began.started.target;
  }
  const watch = await watchPublicScan(base, scanId, watchOpts(opts));
  if (watch.state === 'cancelled') return { kind: 'cancelled' };
  if (watch.state === 'ended') return stopped(watch, scanId);
  const where = target ?? watch.open?.startUrl ?? null;
  const id = scanId;
  const pending = (crawled: number) => {
    const r = runningResult(id, where, crawled, site, 'cvl_public_agent_readiness');
    return { kind: 'ok' as const, payload: r.payload, text: r.text };
  };
  if (watch.state === 'running') return pending(watch.crawled);
  const read = await readPublicAgentReadiness(base, scanId, opts.fetchImpl);
  if (read.state === 'not-ready') return pending(watch.summary?.pagesOpened ?? 0);
  // CVL-461 S17: when the site's probes were sent, said only while seo_site_probe_cache is on.
  const { checkedAt: _checkedAt, ...unstamped } = read.view;
  const r = readinessResult(scanId, await isFlagOn(opts.db as never, 'seo_site_probe_cache') ? read.view : unstamped, site);
  return { kind: 'ok', payload: r.payload, text: r.text };
}

async function docs(args: Record<string, unknown>, opts: PublicRunOptions): Promise<PublicAnswer> {
  const query = text(args.query);
  if (!query) return refused('Send what to look for as query, like "rate limit".', 'invalid_arguments');
  const out = await searchDocs(query, { fetchImpl: opts.fetchImpl, extra: opts.docSections });
  const lines = out.results.map((r) => `- ${r.title} (${r.url}):\n${r.excerpt}`);
  const said = out.results.length ? `From the Convertlyft docs, best matches for "${query}":\n${lines.join('\n\n')}` : out.note ?? '';
  const missing = out.unread?.length ? `\n(Could not read ${out.unread.join(' and ')} just now; this searched the rest.)` : '';
  return { kind: 'ok', payload: out as unknown as Record<string, unknown>, text: said + missing };
}

export async function runPublicTool(name: string, args: Record<string, unknown>, opts: PublicRunOptions): Promise<PublicAnswer> {
  if (name === 'cvl_docs_search') return docs(args, opts);
  // #95: refused here, before any crawler or counter sees it.
  const scheme = typeof args.url === 'string' ? nonWebScheme(args.url) : null;
  if (scheme) return refused(`Only http and https addresses can be scanned, not ${scheme}:. Nothing was scanned.`, 'bad_url', { http_status: 400 });
  const base = spiderBase((opts.env ?? process.env) as never);
  if (!base) return refused('The scan is not available on this server right now (no crawler is configured). Try https://convertlyft.example/seo-audit in a browser.', 'crawler_not_configured');
  try {
    if (name === 'cvl_public_agent_readiness') return await readinessTool(name, args, base, opts);
    return await seoScan(name, args, base, opts);
  } catch (error) {
    if (error instanceof PublicScanRefused) {
      // #94: the crawler's own limit and capacity carry their status for REST.
      const status = error.code === 'crawler_rate_limited' ? { http_status: 429 } : error.code === 'crawler_busy' ? { http_status: 503 } : {};
      return refused(error.message, error.code, { ...status, ...(error.retryAfter !== null ? { retry_after_seconds: error.retryAfter } : {}) });
    }
    throw error;
  }
}

/**
 * CVL-469 B13: a finished free scan's figures as check_claim evidence (owner question Q35 keeps check_claim off the
 * no-account door, so this serves signed-in callers). The scan id is the scan's capability already: whoever holds it
 * reads this same result through cvl_public_seo_scan_result and cvl_public_agent_readiness, so it grants nothing more.
 * The figures are those two answers' payloads, the window is the crawl's time, the evidence class is "indexed" (a
 * crawl). Null when it is no finished scan (malformed, unknown, expired, stopped or still running): the caller refuses
 * every one of those the same way, as a receipt id. Reads the crawler and the runtime flags, never a workspace.
 */
export async function scanEvidence(
  db: PgDriver,
  scanId: string,
  opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ id: string; figures: Record<string, unknown>; query: Record<string, unknown> } | null> {
  if (!SCAN_ID_PATTERN.test(scanId)) return null;
  const run: PublicRunOptions = { db, scanKey: 'evidence', waitMs: 3_000, ...opts };
  const seo = await runPublicTool('cvl_public_seo_scan_result', { scan_id: scanId }, run).catch(() => null);
  if (seo?.kind !== 'ok' || seo.payload.status !== 'done') return null;
  const ready = await runPublicTool('cvl_public_agent_readiness', { scan_id: scanId }, run).catch(() => null);
  const at = typeof seo.payload.scanned_at === 'string' ? seo.payload.scanned_at : null;
  return {
    id: scanId,
    figures: {
      ...seo.payload,
      ...(ready?.kind === 'ok' && ready.payload.status === 'done' ? { agent_readiness: ready.payload } : {}),
      evidence: 'indexed',
    },
    query: at ? { window: { from: at, to: at } } : {},
  };
}

/** The catalogue's half: the same implementation, the scan limit kept per workspace. */
function catalogueTool(name: string): McpTool {
  return {
    ...spec(name),
    async run(ctx: ToolContext, args: Record<string, unknown>) {
      const answer = await runPublicTool(name, args, { db: ctx.db, scanKey: `ws:${ctx.workspaceId}`, credential: ctx.credential, askSeat: ctx.principal.kind === 'ask' });
      if (answer.kind === 'ok') return answer.payload;
      if (answer.kind === 'limited') {
        throw new ToolFailure(`Limit reached: ${answer.hit.named}. Try again in ${answer.hit.retryAfter} seconds.`, {
          // #94: REST serves this as HTTP 429 with Retry-After (tool-route.ts).
          code: 'quota_exceeded', limit: answer.hit.limit, limit_named: answer.hit.named, max: answer.hit.max, retry_after_seconds: answer.hit.retryAfter, http_status: 429,
        });
      }
      if (answer.kind === 'refused') throw new ToolFailure(answer.message, answer.detail);
      throw new ToolFailure('The call was cancelled.', { code: 'cancelled' });
    },
  };
}

export const PUBLIC_TOOLS: readonly McpTool[] = [
  catalogueTool('cvl_public_seo_scan'),
  catalogueTool('cvl_public_seo_scan_result'),
  catalogueTool('cvl_public_agent_readiness'),
  catalogueTool('cvl_docs_search'),
];
