/**
 * SERVER-SIDE ERROR CAPTURE — the half of D23 (docs/DESIGN.md §13a) the tag
 * cannot do.
 *
 * The Convertlyft tag captures what a browser can see: a JS exception, a Core
 * Web Vital, a rage click. It is loaded BY the page, so a 500 that never
 * rendered a page, a process that died before it answered, and a job that
 * failed with nobody watching are all invisible to it. Those are precisely the
 * failures that matter on the day self-serve signup opens, and `@sentry`
 * appears in no `package.json` in this repository.
 *
 * WHAT THIS IS: one normalized record shape, one sink, and process-level
 * handlers so a dying service says why before it dies. Zero dependencies, so
 * every service can import it by relative path without an install step — the
 * same way `apps/mcp-server` already reaches `packages/db/src/driver`.
 *
 * WHY IT LIVES IN `packages/db/src` AND NOT IN A PACKAGE OF ITS OWN. It was
 * `packages/observability/` for an hour, until `npm ci --dry-run` said
 * "Missing: @convertlyft/observability@0.1.0 from lock file" — every workflow in
 * `.github/workflows` runs `npm ci`, and a new workspace turns all of them red
 * until `package-lock.json` is regenerated, which is not this lane's file to
 * rewrite. `packages/db/src` is already where this repo keeps shared leaves that
 * are not about Postgres at all: `bot-signals.ts` is imported by the browser
 * tag, `ingest-caps.ts` by both sides of ingest, `transactional-email.ts` is a
 * mail client. It is deliberately NOT on the package barrel (`index.ts`), for
 * the same reason those are not: nothing that imports `@convertlyft/db` should
 * drag this in, and nothing that imports this should drag in `pg`.
 *
 * WHY THE SINK IS stderr AND NOT A TABLE. Three destinations were considered
 * and two were refused on evidence:
 *
 *   - `events_v2` via `/api/ingest`, so server errors would land in our own
 *     Errors room beside the client ones. REFUSED: ingest requires a visitor,
 *     and the Errors room counts `people` per issue. A service is not a person,
 *     and a synthetic visitor row would put an invented human in the one set of
 *     numbers this whole design exists to keep honest.
 *   - `job_runs`, the existing "did it run, when, and what happened" table.
 *     REFUSED: `scripts/ci/cron-drift.mjs` reads `distinct on (job)` across the
 *     WHOLE table and marks any job whose newest row carries no
 *     `counts.deployed_sha` as bad. A service writing rows there turns the
 *     cron-health workflow red.
 *   - A new table. Not available: migrations are not this lane's to add, and
 *     0126–0134 are already written and unapplied. (Since 0258 there is one:
 *     the platform errors table, reached by `captureAndSend` through the zero-dep
 *     `platform-sink-client.ts`, never by importing pg here.)
 *
 * So: one line on stderr, tagged, machine-readable. That is where a Vercel
 * function's output is retained, where pm2 keeps a service's log, and where a
 * terminal shows a local crash — and it is one function to repoint the day a
 * real sink exists. The shape deliberately mirrors the client tag's `exception`
 * property (`type` / `value` / `frames`), so the two halves already speak one
 * vocabulary when that day comes.
 */

import { postToSink, requestWaitUntil } from './platform-sink-client';

/** One parsed stack frame, same field names the client tag sends. */
export interface CapturedFrame {
  fn: string;
  file: string;
  line: number;
}

/** What actually gets written. One JSON object per captured error. */
export interface CapturedError {
  /** ISO 8601, UTC. */
  at: string;
  /** Which service: 'connect', 'mcp', 'web-w7', 'live', 'seo'. */
  service: string;
  /** How it reached us. A handled 500 and a dead process are different alarms. */
  kind: 'handled' | 'uncaughtException' | 'unhandledRejection';
  type: string;
  value: string;
  frames: CapturedFrame[];
  /**
   * Names and booleans, never values — the same rule this repo's boot logs
   * already follow. A route path and a method are safe; a query string is not.
   */
  context?: Record<string, string | number | boolean | null>;
}

/** The grep handle. Everything this module writes starts with it. */
export const CAPTURE_TAG = '[cvl-server-error]';

const VALUE_MAX = 500;
const FRAMES_MAX = 20;
const CONTEXT_MAX_KEYS = 12;

/**
 * `    at fn (file:line:col)` and the bare `    at file:line:col` form. Node
 * emits both, and a parser that only knew the first shape would drop every
 * top-level frame — which in an async server is most of them.
 */
const FRAME_RE = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):\d+\)?$/;

function parseFrames(stack: string | undefined): CapturedFrame[] {
  if (!stack) return [];
  const out: CapturedFrame[] = [];
  for (const raw of stack.split('\n')) {
    if (out.length >= FRAMES_MAX) break;
    const match = FRAME_RE.exec(raw);
    if (!match) continue;
    out.push({ fn: match[1] ?? '?', file: match[2] ?? '?', line: Number(match[3] ?? 0) });
  }
  return out;
}

/** Collapse whitespace and cap — the same treatment `upsertIssue` gives a title. */
function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function capContext(
  context: Record<string, string | number | boolean | null> | undefined,
): Record<string, string | number | boolean | null> | undefined {
  if (!context) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  let keys = 0;
  for (const [key, value] of Object.entries(context)) {
    if (keys >= CONTEXT_MAX_KEYS) break;
    out[key] = typeof value === 'string' ? oneLine(value, 200) : value;
    keys++;
  }
  return out;
}

/** Anything at all can be thrown in JavaScript. Normalize all of it. */
export function normalizeError(
  service: string,
  error: unknown,
  kind: CapturedError['kind'],
  context?: Record<string, string | number | boolean | null>,
): CapturedError {
  const err = error instanceof Error ? error : undefined;
  const record: CapturedError = {
    at: new Date().toISOString(),
    service,
    kind,
    type: oneLine(err?.name || (error === null ? 'null' : typeof error), 80) || 'Error',
    value: oneLine(err?.message ?? String(error), VALUE_MAX),
    frames: parseFrames(err?.stack),
  };
  const context_ = capContext(context);
  if (context_) record.context = context_;
  return record;
}

const writeToStderr = (record: CapturedError): void => {
  process.stderr.write(`${CAPTURE_TAG} ${JSON.stringify(record)}\n`);
};

/** THE SINK. One place to repoint the day a real destination exists. */
let sink: (record: CapturedError) => void = writeToStderr;

/** Test seam: pass null to restore stderr. */
export function setCaptureSinkForTesting(fake: ((record: CapturedError) => void) | null): void {
  sink = fake ?? writeToStderr;
}

/**
 * Capture one error. NEVER throws — a reporter that can fail is a second outage
 * stacked on the first, and every call site here already sits inside the catch
 * that is the last line of defence.
 */
export function captureServerError(
  service: string,
  error: unknown,
  context?: Record<string, string | number | boolean | null>,
  kind: CapturedError['kind'] = 'handled',
): CapturedError | null {
  try {
    const record = normalizeError(service, error, kind, context);
    sink(record);
    return record;
  } catch {
    return null;
  }
}

/**
 * SENTRY — the real destination (MVP launch D10, owner, 2026-09-20).
 *
 * stderr stays: it is still where a local crash and a platform log are read.
 * This adds one POST of the same record to Sentry's envelope endpoint when
 * `SENTRY_DSN` is set, and does nothing at all when it is not.
 *
 * ponytail: no SDK. The header above is why — this file is imported by
 * relative path and vendored by esbuild into functions that have no install
 * step. One `fetch` covers "tell the owner it broke". It buys no breadcrumbs,
 * no release health, no sampling; adopt `@sentry/node` the day one of those
 * is actually wanted.
 */
const SENTRY_TIMEOUT_MS = 2000;

/** The envelope for one record, or null when the DSN cannot be read. Pure. */
export function sentryEnvelope(dsn: string, record: CapturedError): { url: string; body: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    return null;
  }
  const projectId = parsed.pathname.replace(/^\/+|\/+$/g, '');
  if (!parsed.username || !/^\d+$/.test(projectId)) return null;

  const eventId = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  const event = {
    event_id: eventId,
    timestamp: record.at,
    platform: 'node',
    // A dead process and a handled 500 are different alarms (see `kind`).
    level: record.kind === 'handled' ? 'error' : 'fatal',
    server_name: record.service,
    tags: { service: record.service, kind: record.kind },
    extra: record.context ?? {},
    exception: {
      values: [
        {
          type: record.type,
          value: record.value,
          // Sentry reads oldest frame first; node prints newest first.
          stacktrace: {
            frames: [...record.frames].reverse().map((f) => ({ function: f.fn, filename: f.file, lineno: f.line })),
          },
        },
      ],
    },
  };
  return {
    url: `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/?sentry_key=${parsed.username}&sentry_version=7`,
    body: [JSON.stringify({ event_id: eventId, sent_at: record.at }), JSON.stringify({ type: 'event' }), JSON.stringify(event)].join('\n'),
  };
}

export interface CaptureSendOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  /** false: stderr and the platform errors table only (a warning is not a Sentry event). */
  sentry?: boolean;
}

/**
 * Capture AND wait for the post. For a serverless function, where work still
 * in flight when the response goes out may simply be dropped. Bounded, and —
 * like `captureServerError` — it never throws and never rejects.
 */
export async function captureAndSend(
  service: string,
  error: unknown,
  context?: Record<string, string | number | boolean | null>,
  opts: CaptureSendOptions = {},
  kind: CapturedError['kind'] = 'handled',
): Promise<CapturedError | null> {
  closeExpiredSignalWindows(); // CVL-934: any capture closes a signal window that has run out
  const record = captureServerError(service, error, context, kind);
  const toSentry = async () => {
    try {
      const dsn = opts.sentry === false ? undefined : (opts.env ?? process.env).SENTRY_DSN;
      const envelope = record && dsn ? sentryEnvelope(dsn, record) : null;
      if (envelope) {
        await (opts.fetchImpl ?? fetch)(envelope.url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-sentry-envelope' },
          body: envelope.body,
          signal: AbortSignal.timeout(SENTRY_TIMEOUT_MS),
        });
      }
    } catch {
      /* the reporter must never be the second outage */
    }
  };
  // 0258: our own platform errors table, through the prod-only internal sink
  // (one more bounded fetch, so this file still imports nothing). Sentry stays
  // the backstop for the day the database is the thing that is down.
  // A failed post is logged and counted inside postToSink (it cannot be captured: the sink is the capture).
  await Promise.all([toSentry(), record ? postToSink({ type: 'error', record }, opts) : null]);
  return record;
}

/**
 * SIGNALS — the spine, PR3: failures that were RETURNED or SWALLOWED, not
 * thrown (a 401 answered to Stripe, a 503 from a busy pool, an ingest
 * rejection). Nothing reached a catch that captures, so nothing was seen.
 *
 * A signal is a frameless record whose `type` and `value` are one stable class
 * (`stripe.webhook.bad_signature`), with the class again in `context.signal`.
 * No frame means platform-sinks keys the fingerprint on the class itself, so a
 * deploy that moves a line never makes it new, and a rule matches it by name.
 * The class and the context carry route names, opaque ids and counts only —
 * never a customer's data.
 */
export interface SignalOptions extends CaptureSendOptions {
  /** A handled warning: marked `level: warning`, kept out of Sentry. */
  warning?: boolean;
}

export async function captureSignal(
  service: string,
  signal: string,
  context: Record<string, string | number | boolean | null> = {},
  opts: SignalOptions = {},
): Promise<CapturedError | null> {
  const error = new Error(signal);
  error.name = signal;
  error.stack = undefined;
  const { warning, ...send } = opts;
  return captureAndSend(
    service,
    error,
    { signal, ...(warning ? { level: 'warning' } : {}), ...context },
    warning ? { ...send, sentry: false } : send,
  );
}

/** One window per signal per instance: a storm is two captures a minute, not thousands. */
export const SIGNAL_WINDOW_MS = 60_000;
interface SignalWindow {
  opened: number;
  suppressed: number;
  service: string;
  signal: string;
  context: Record<string, string | number | boolean | null>;
  send: SignalOptions;
}
const signalWindows = new Map<string, SignalWindow>();

/** CVL-934: send each run-out window's folded count, once (the window is gone before its capture starts). */
function closeExpiredSignalWindows(now = Date.now()): void {
  for (const [id, w] of signalWindows) {
    if (now - w.opened < SIGNAL_WINDOW_MS) continue;
    signalWindows.delete(id);
    if (w.suppressed > 0) void captureSignal(w.service, w.signal, { ...w.context, count: w.suppressed }, w.send);
  }
}

/**
 * A signal that can arrive in a storm (pool busy, ingest rejections). The first
 * in a window is captured at once with `count: 1`; the rest are counted, and
 * when the window closes one more capture carries `count: <the rest>`. Never
 * throws, never awaits: the caller is usually answering a request.
 * `key` splits one class into separate windows (one per tool name, say).
 *
 * CVL-934: on Vercel a window is closed by the next capture on the instance, never by a timer: a timer fires when a
 * frozen instance thaws, its post outside any live request. Off Vercel (a worker, a cron) the timer closes it, as
 * nothing else may come.
 */
export function captureSignalThrottled(
  service: string,
  signal: string,
  context: Record<string, string | number | boolean | null> = {},
  opts: SignalOptions & { key?: string } = {},
): void {
  const { key = '', ...send } = opts;
  const id = `${service}\n${signal}\n${key}`;
  closeExpiredSignalWindows();
  const open = signalWindows.get(id);
  if (open) {
    open.suppressed += 1;
    open.context = context;
    return;
  }
  signalWindows.set(id, { opened: Date.now(), suppressed: 0, service, signal, context, send });
  void captureSignal(service, signal, { ...context, count: 1 }, send);
  if (requestWaitUntil()) return;
  const timer = setTimeout(() => closeExpiredSignalWindows(), SIGNAL_WINDOW_MS);
  // A pending count must not keep a process (a cron, a test run) alive.
  (timer as { unref?: () => void }).unref?.();
}

// CVL-882 (Orch, 12 Nov): what a body an ingest could not read says about itself, for its signal; never its content.
// The browser is family and major only (staging/api/replay/rec.mjs browserOf's rules, in its order); the user-agent is
// read here and never kept. `zlib` is zlib's code for a gzip gunzip refused, or "json". The share of bytes at 0x80 or
// above tells deflate output (about half) from text (near 0) and from text re-encoded as UTF-8 (well above half).
const BROWSERS: [string, RegExp][] = [['edge', /EdgiOS\/(\d{1,4})/], ['chrome', /CriOS\/(\d{1,4})/], ['firefox', /FxiOS\/(\d{1,4})/],
  ['edge', /Edg\/(\d{1,4})/], ['opera', /OPR\/(\d{1,4})|Opera/], ['chrome', /Chrome\/(\d{1,4})/], ['firefox', /Firefox\/(\d{1,4})/],
  ['ios_webview', /FBAN|FBAV|Instagram/], ['safari', /(?:Version\/(\d{1,4})[^]*)?Safari\//]];

export function refusedBodyFacts(raw: Uint8Array, ua: unknown, zlib: string): Record<string, string | number | null> {
  const text = String(ua ?? '').slice(0, 512);
  const [browser, m] = BROWSERS.map(([name, re]) => [name, re.exec(text)] as const).find(([, hit]) => hit) ?? ['other', null];
  let high = 0;
  for (const b of raw) if (b >= 0x80) high++;
  return {
    browser, browser_major: m?.[1] ? Number(m[1]) : null, zlib, bytes: raw.length,
    high_bytes: raw.length ? Math.round((high / raw.length) * 100) / 100 : 0,
  };
}

/** Test seam: forget every open window. */
export function resetSignalThrottleForTesting(): void {
  signalWindows.clear();
}

/** One install per service per process; a second call is a no-op. */
const installed = new Set<string>();

/**
 * Process-level capture: a service that dies says why first.
 *
 * WHY THE LISTENER COUNT IS READ AT THROW TIME, NOT AT INSTALL TIME.
 * Registering an `uncaughtException` listener SUPPRESSES Node's own crash, and
 * registering an `unhandledRejection` one suppresses the throw Node 15+
 * defaults to. A capture module that quietly turned a crash into a zombie
 * process would be strictly worse than no capture at all. So: when we are the
 * only listener we restore Node's behaviour by exiting non-zero; when something
 * else has registered — Next's dev server does — that owner decides what
 * happens and we only observe. Counted inside the handler, because a listener
 * can be added after this call returns.
 */
export function installProcessCapture(service: string): void {
  if (installed.has(service)) return;
  installed.add(service);

  process.on('uncaughtException', (error) => {
    // The post is awaited (bounded) so the process says why to Sentry too, then dies.
    void captureAndSend(service, error, undefined, {}, 'uncaughtException').finally(() => {
      if (process.listenerCount('uncaughtException') === 1) process.exit(1);
    });
  });

  process.on('unhandledRejection', (reason) => {
    void captureAndSend(service, reason, undefined, {}, 'unhandledRejection').finally(() => {
      if (process.listenerCount('unhandledRejection') === 1) process.exit(1);
    });
  });
}

/** Test seam: forget the install guard so a second install can be exercised. */
export function resetProcessCaptureForTesting(): void {
  installed.clear();
}
