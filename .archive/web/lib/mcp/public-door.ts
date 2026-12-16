import { getDb } from '@convertlyft/db';
import type { PgDriver } from '../../../../packages/db/src/driver';
import { spendPublicCall, type PublicLimitHit } from '../../../../packages/db/src/public-door-limits';
import { PUBLIC_TOOL_NAMES, PUBLIC_TOOL_SPECS } from '../../../../packages/tools/src/public-tool-specs';
import { runPublicTool, type PublicAnswer, type PublicRunOptions } from '../../../../apps/mcp-server/lib/tools/public';
import { UNTRUSTED_META, checkArguments, withUntrustedNote } from './door-shape';
import { doorDocSections } from './docs-sections';
import { selectFields, withinBudget } from './response-budget';

/**
 * THE NO-ACCOUNT DOOR ON THE PRODUCTION PATH (Agent Surface S5 — D6, D7, P14).
 *
 * `transport.ts` hands a `tools/call` for one of the four public tools here,
 * with or without a token. Every other tool keeps S2's HTTP 401 when no token
 * is sent.
 *
 *   NO TOKEN   the anonymous limits are spent first (20 a minute and 200 a day
 * [removed when published: a note that named a real site or a private business detail]
 *              HTTP 429 that names the limit and sends Retry-After.
 *   TOKEN      the caller's own quota was already spent by the transport.
 *   BOTH       5 new scans a day per address (`runPublicTool`).
 *
 * PROGRESS (P14). The wait is up to about 45 seconds. A client that sent a
 * `progressToken` AND accepts `text/event-stream` gets the answer as an SSE
 * stream: one `notifications/progress` per step the crawler reports (pages
 * opened, of at most 16), then the result, then the stream ends. Production can
 * stream: the Vercel function pipes a Response body straight through
 * (`staging/api/_lib/archive-router.mjs` → `sendWebResponse`). Every other
 * client gets one JSON body after the same wait — the spec allows either.
 *
 * The stream opens only once the crawler has reported a first step, so a
 * refusal decided up front (a limit, a bad address) is still a real HTTP
 * status and not an error frame inside a 200.
 *
 * DISCONNECT = CANCEL. A stream the client drops is cancelled (`cancel()`
 * below), and a JSON request carries the client's connection as
 * `req.signal`; either stops the wait. The scan itself keeps running on the
 * crawler — it is cached there for 24 hours and its scan_id still reads.
 */

type JsonRpcId = string | number | null;

const SPECS = new Map(PUBLIC_TOOL_SPECS.map((s) => [s.name, s]));

/** The call names a public tool. */
export function isPublicToolCall(params: unknown): boolean {
  const name = (params as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' && PUBLIC_TOOL_NAMES.has(name);
}

export function limitRefusal(hit: PublicLimitHit): Response {
  return Response.json(
    {
      error: `Limit reached: ${hit.named}. Try again in ${hit.retryAfter} seconds.`,
      code: 'quota_exceeded',
      limit: hit.limit,
      limit_named: hit.named,
      max: hit.max,
      retry_after_seconds: hit.retryAfter,
    },
    { status: 429, headers: { 'retry-after': String(hit.retryAfter) } },
  );
}

/**
 * Backlog #94: the 5-new-scans limit, as a TOOL error the model reads — the
 * code, the limit in words and the seconds to wait. An HTTP 429 here was eaten
 * by the client and read as a dead tool. The per-call limits above stay HTTP
 * 429 + Retry-After: they are about the connection, not this tool.
 */
export function limitResult(hit: PublicLimitHit) {
  const text = `Limit reached: ${hit.named}. Try again in ${hit.retryAfter} seconds. Nothing was scanned.`;
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: { code: 'quota_exceeded', limit: hit.limit, limit_named: hit.named, max: hit.max, retry_after_seconds: hit.retryAfter },
  };
}

/** No token: spend the anonymous limits, then answer. */
export async function publicCallWithoutToken(req: Request, params: unknown, id: JsonRpcId, ip: string): Promise<Response> {
  const db = (await getDb()).rawDriver() as unknown as PgDriver;
  const hit = await spendPublicCall(db, ip);
  if (hit) return limitRefusal(hit);
  return answerPublic(req, params, id, ip, db);
}

const rpc = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0', id, result });

function resultOf(name: string, answer: Exclude<PublicAnswer, { kind: 'limited' | 'cancelled' }>, fields: unknown) {
  if (answer.kind === 'refused') {
    const { http_status: _rest, ...detail } = answer.detail;
    return { isError: true, content: [{ type: 'text', text: answer.message }], structuredContent: detail };
  }
  const spec = SPECS.get(name)!;
  const shaped = selectFields(answer.payload, fields, spec.keepFields ?? []);
  if (!shaped.ok) return { isError: true, content: [{ type: 'text', text: shaped.message }], structuredContent: shaped.detail };
  // The size ceiling, as on every other tool. No account here, so nothing is recorded for cvl_usage.
  const budgeted = withinBudget(spec, withUntrustedNote(shaped.value, Boolean(spec.untrustedContent)));
  if (!budgeted.ok) return { isError: true, content: [{ type: 'text', text: budgeted.message }], structuredContent: budgeted.detail };
  return {
    // First the structured result as JSON (MCP's compatibility block, as every
    // tool on this door sends), then the readout in plain words.
    content: [
      { type: 'text', text: JSON.stringify(budgeted.value, null, 2) },
      { type: 'text', text: answer.text },
    ],
    structuredContent: budgeted.value,
    ...(spec.untrustedContent ? { _meta: UNTRUSTED_META } : {}),
  };
}

function finalResponse(id: JsonRpcId, name: string, answer: PublicAnswer, fields: unknown): Response {
  if (answer.kind === 'limited') return Response.json(rpc(id, limitResult(answer.hit)));
  // Nobody is listening; JSON-RPC's "request cancelled" for the record.
  if (answer.kind === 'cancelled') return Response.json({ jsonrpc: '2.0', id, error: { code: -32800, message: 'request cancelled' } });
  return Response.json(rpc(id, resultOf(name, answer, fields)));
}

function progressTokenOf(params: unknown): string | number | undefined {
  const token = (params as { _meta?: { progressToken?: unknown } } | undefined)?._meta?.progressToken;
  return typeof token === 'string' || typeof token === 'number' ? token : undefined;
}

export async function answerPublic(
  req: Request,
  params: unknown,
  id: JsonRpcId,
  ip: string,
  db: PgDriver,
  run: typeof runPublicTool = runPublicTool,
  extra: Partial<PublicRunOptions> = {},
): Promise<Response> {
  const asked = params as { name: string; arguments?: unknown };
  const spec = SPECS.get(asked.name)!;
  const given =
    typeof asked.arguments === 'object' && asked.arguments !== null && !Array.isArray(asked.arguments)
      ? (asked.arguments as Record<string, unknown>)
      : {};
  const checked = checkArguments(spec.inputSchema as never, given);
  if (!checked.ok) {
    const text = `These arguments do not fit ${spec.name}: ${checked.problems.join('; ')}.`;
    return Response.json(rpc(id, { isError: true, content: [{ type: 'text', text }], structuredContent: { code: 'invalid_arguments', problems: checked.problems } }));
  }
  const args = checked.args;

  const stop = new AbortController();
  const onGone = () => stop.abort();
  if (req.signal.aborted) stop.abort();
  else req.signal.addEventListener('abort', onGone, { once: true });

  const token = progressTokenOf(params);
  const streams = token !== undefined && (req.headers.get('accept') ?? '').includes('text/event-stream');
  const opts: PublicRunOptions = { db, scanKey: `ip:${ip}`, signal: stop.signal, docSections: doorDocSections(), ...extra };

  const settle = async (pending: Promise<PublicAnswer>) => {
    try {
      return finalResponse(id, spec.name, await pending, args.fields);
    } catch (error) {
      console.error(`[cvl-mcp] ${spec.name} threw:`, error);
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32603, message: `${spec.name} failed — this is a fault on our side, not yours` } });
    } finally {
      req.signal.removeEventListener('abort', onGone);
    }
  };

  if (!streams) return settle(run(spec.name, args, opts));

  // Streaming: hold progress until the first step, then open the stream.
  const encoder = new TextEncoder();
  const queued: string[] = [];
  let push: ((frame: string) => void) | null = null;
  let firstStep!: () => void;
  const started = new Promise<'step'>((resolve) => { firstStep = () => resolve('step'); });
  const frame = (msg: unknown) => `event: message\ndata: ${JSON.stringify(msg)}\n\n`;
  const answer = run(spec.name, args, {
    ...opts,
    onProgress: ({ crawled, maxPages }) => {
      const note = frame({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: {
          progressToken: token,
          progress: crawled,
          ...(maxPages !== null ? { total: maxPages } : {}),
          message: `${crawled}${maxPages !== null ? ` of up to ${maxPages}` : ''} pages opened`,
        },
      });
      if (push) push(note);
      else queued.push(note);
      firstStep();
    },
  });

  const first = await Promise.race([answer.then(() => 'done' as const, () => 'done' as const), started]);
  if (first === 'done') return settle(answer);

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      push = (f) => { if (open) controller.enqueue(encoder.encode(f)); };
      for (const f of queued.splice(0)) push(f);
      answer
        .then((a) => {
          if (a.kind === 'cancelled') return;
          // A limit can only be decided before the first step, so it never reaches here.
          const result = a.kind === 'limited' ? limitResult(a.hit) : resultOf(spec.name, a, args.fields);
          push!(frame(rpc(id, result)));
        })
        .catch((error) => {
          console.error(`[cvl-mcp] ${spec.name} threw:`, error);
          push!(frame({ jsonrpc: '2.0', id, error: { code: -32603, message: `${spec.name} failed — this is a fault on our side, not yours` } }));
        })
        .finally(() => {
          open = false;
          req.signal.removeEventListener('abort', onGone);
          try { controller.close(); } catch { /* already closed by a cancel */ }
        });
    },
    cancel() {
      // The client dropped the stream: stop waiting on its behalf.
      stop.abort();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' },
  });
}
