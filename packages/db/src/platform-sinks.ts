import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PgDriver } from './driver';
import type { CapturedError, CapturedFrame } from './server-errors';
import { maskRecipient } from './platform-sink-client';

/**
 * THE PLATFORM'S OWN SINKS — the database half (admin slice A6, migration 0258).
 *
 * The callers never import this: `server-errors.ts` and the two Resend lanes
 * post to the prod-only internal endpoint (`staging/api/internal/sink.mjs`) via
 * `platform-sink-client.ts`, which keeps them free of `pg`. That endpoint, the
 * Resend webhook (`staging/api/webhooks/resend.mjs`) and the Railway rollup job
 * call these functions. Everything that decides what a row holds is here, once.
 */

// ---------------------------------------------------------------------------
// platform_errors

const MESSAGE_MAX = 500;

/** Collapse whitespace and cap. */
function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A frame worth keying on: our code, not node internals or a dependency. */
function topFrame(frames: CapturedFrame[]): CapturedFrame | null {
  const own = frames.find((f) => !f.file.startsWith('node:') && !f.file.includes('node_modules'));
  return own ?? frames[0] ?? null;
}

/** Numbers, uuids and long hex ids out of a message, so "id 1" and "id 2" are one error. */
function foldMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b[0-9a-f]{12,}\b/gi, '<id>')
    .replace(/\d+/g, '#')
    .slice(0, 200);
}

/** CVL-394: a bundler chunk's content hash (`chunk-PXCVEWKP.mjs`), new on every deploy. */
const CHUNK_HASH = /\bchunk-[A-Za-z0-9_-]{8}(\.[cm]?js)\b/g;
const IS_CHUNK = /\bchunk-[A-Za-z0-9_-]{8}\.[cm]?js\b/;
/** A bundled frame's file with the deploy-specific chunk hash and any line:col folded out. */
export const unhashedFile = (file: string): string => file.replace(CHUNK_HASH, 'chunk-#$1').replace(/(:\d+){1,2}$/, '');

/**
 * CVL-812 (CVA-141/153/155, Orch 2026-11-06): the error classes a failed job's detail names. A failed job has no
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * ponytail: a fixed list of the phrases job_runs details carry; a detail naming none keys by its folded text, as before.
 * Add a phrase here when a running failure keeps raising "New error" on reworded text.
 */
const JOB_FAILURE_CLASSES: ReadonlyArray<readonly [RegExp, (m: RegExpMatchArray) => string]> = [
  [/statement timeout/gi, () => 'statement timeout'],
  [/permission denied for table "?([\w.]+)/gi, (m) => `permission denied: ${m[1]}`],
  [/\b(?:answered|upload|status) (\d{3})\b/gi, (m) => `http ${m[1]}`],
  [/aborted due to timeout|timeout exceeded|connection timeout|read timeout|:timeout\b|timed out/gi, () => 'timeout'],
  [/connection terminated/gi, () => 'connection terminated'],
  [/\bfield\(s\)|\bdiffers\b/gi, () => 'differs'],
];

/** Every class a failed job's detail names, sorted: a set, so a second reason beside a known one is new. */
export function jobFailureClasses(detail: string): string[] {
  const found = new Set<string>();
  for (const [re, name] of JOB_FAILURE_CLASSES) for (const m of detail.matchAll(re)) found.add(name(m));
  return [...found].sort();
}

/** A clause of a job's detail that reports no failure: rollup-parity's note on how it read the large sites. */
const INFORMATIONAL_CLAUSES: readonly RegExp[] = [/^compared as large \(/i];

/** CVL-914: a job's detail without its informational clauses (split as jobFailureKey splits), so a site named only there
 * (rollup-parity's large sites) is not read as a failing one. */
export const failureClauses = (detail: string): string[] => detail.split(/;\s+|\s+\|\s+/).map((c) => c.trim())
  .filter((c) => c && !INFORMATIONAL_CLAUSES.some((re) => re.test(c)));

/**
 * One unknown clause, folded on its own (Orch delta review of #2294): a whole uuid, then a site's 8-character prefix
 * (`${ws.slice(0, 8)}: …`, funnel-daily-cron.ts, heatmap-plan.ts), then foldMessage, capped per clause, never on a join.
 */
const foldClause = (clause: string): string =>
  foldMessage(clause.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/\b[0-9a-f]{8}\b/gi, '<id>'));

/**
 * CVL-812 review (Orch, #2294): a failed job's key. Its detail is split into clauses ("; " and " | ", the way jobs join
 * their units' failures); each names classes, is informational, or is neither. The key is the classes, plus the
 * sorted set of every clause that names none, each folded on its own (foldClause), so a known class never hides an
 * unknown failure beside it ("statement timeout; <site>: column "foo" does not exist" is new). Null when no clause
 * names a class: the folded detail keys, as before.
 * ponytail: one clause holding a known class AND an unknown failure keys by the class alone; split such a job's detail.
 */
export function jobFailureKey(detail: string): string | null {
  const classes = new Set<string>();
  const unknown: string[] = [];
  for (const clause of detail.split(/;\s+|\s+\|\s+/).map((c) => c.trim()).filter(Boolean)) {
    const named = jobFailureClasses(clause);
    if (named.length > 0) named.forEach((c) => classes.add(c));
    else if (!INFORMATIONAL_CLAUSES.some((re) => re.test(clause))) unknown.push(clause);
  }
  if (classes.size === 0) return null;
  // A set, sorted: the same failure on another site, on two sites, in another order or twice is one key.
  const folded = [...new Set(unknown.map(foldClause))].sort();
  return `class:${[...classes].sort().join(',')}${folded.length > 0 ? `\nmsg:${folded.join('; ')}` : ''}`;
}

const failedJobKey = (record: Pick<CapturedError, 'type' | 'value' | 'frames'>): string | null =>
  record.type === 'JobFailed' && record.frames.length === 0 ? jobFailureKey(record.value) : null;

/**
 * The grouping key: service + kind + type + the top frame's function and file.
 * NEVER a line number — a deploy that moves a line must not make a known error
 * new (and re-fire the "new error" alert). With no stack (a failed job's
 * detail), the folded message stands in for the frame.
 *
 * CVL-394: nor a chunk hash. A frame in a bundler chunk is keyed by its unhashed name plus the folded message: one
 * shared chunk holds the database driver, so "Query read timeout" and "Connection terminated" must stay two errors
 * once the hash no longer happens to split them. A frame in a named file keys exactly as before.
 *
 * CVL-812: a failed job whose detail names a known error class keys by jobFailureKey instead of its message.
 */
export function errorFingerprint(record: Pick<CapturedError, 'service' | 'kind' | 'type' | 'value' | 'frames'>): {
  fingerprint: string;
  topFrame: string | null;
} {
  const frame = topFrame(record.frames);
  const raw = frame ? frame.file.replace(/[?#].*$/, '') : null;
  const file = raw === null ? null : unhashedFile(raw);
  const where = frame ? `${frame.fn} @ ${file}` : null;
  // Only a hashed chunk adds the message; a named file whose line:col was trimmed keys as before (Pane 5, #1210).
  const chunked = raw !== null && IS_CHUNK.test(raw);
  const jobKey = failedJobKey(record);
  const key = [record.service, record.kind, record.type, where ?? jobKey ?? `msg:${foldMessage(record.value)}`,
    ...(chunked ? [`msg:${foldMessage(record.value)}`] : [])].join('\n');
  return {
    fingerprint: createHash('sha256').update(key).digest('hex').slice(0, 32),
    topFrame: where ? where.slice(0, 300) : null,
  };
}

/**
 * CVL-394: an error last recorded under a chunk-hashed key (before the fold, or by an older build) is the same error.
 * Its row takes the new key, keeping first_seen and count, so the deploy that ships the fold raises no "New error"
 * (ops-alerter new_error_fingerprint reads first_seen). The newest matching row wins; the rest age out.
 */
async function adoptHashedRow(db: PgDriver, fingerprint: string, record: CapturedError, frame: string | null): Promise<void> {
  if (!frame || !frame.includes('chunk-#')) return;
  const [has] = await db.query<{ n: number }>('select count(*)::int n from platform_errors where fingerprint = $1', [fingerprint]);
  if ((has?.n ?? 0) > 0) return;
  const rows = await db.query<{ fingerprint: string; top_frame: string | null; message: string }>(
    `select fingerprint, top_frame, message from platform_errors
      where service = $1 and kind = $2 and type = $3 and top_frame like '%chunk-%' order by last_seen desc limit 200`,
    [oneLine(record.service, 60), record.kind, oneLine(record.type, 80) || 'Error']);
  const fold = foldMessage(oneLine(record.value, MESSAGE_MAX));
  const old = rows.find((r) => r.fingerprint !== fingerprint && r.top_frame !== null
    && unhashedFile(r.top_frame) === frame && foldMessage(r.message) === fold);
  if (!old) return;
  await db.exec(
    `update platform_errors set fingerprint = $2
      where fingerprint = $1 and not exists (select 1 from platform_errors where fingerprint = $2)`,
    [old.fingerprint, fingerprint]);
}

/**
 * CVL-812: a failed job last recorded under its free-text key (an older build) is the same error when its stored
 * message gives the same jobFailureKey. Its row takes the new key, keeping first_seen and count, so the deploy raises no
 * "New error". The newest matching row wins; the rest age out.
 */
async function adoptJobFailureRow(db: PgDriver, fingerprint: string, record: CapturedError): Promise<void> {
  const want = failedJobKey(record);
  if (want === null) return;
  const [has] = await db.query<{ n: number }>('select count(*)::int n from platform_errors where fingerprint = $1', [fingerprint]);
  if ((has?.n ?? 0) > 0) return;
  const rows = await db.query<{ fingerprint: string; message: string }>(
    `select fingerprint, message from platform_errors
      where service = $1 and kind = $2 and type = 'JobFailed' order by last_seen desc limit 200`,
    [oneLine(record.service, 60), record.kind]);
  const old = rows.find((r) => r.fingerprint !== fingerprint && jobFailureKey(r.message) === want);
  if (!old) return;
  await db.exec(
    `update platform_errors set fingerprint = $2
      where fingerprint = $1 and not exists (select 1 from platform_errors where fingerprint = $2)`,
    [old.fingerprint, fingerprint]);
}

/** A throttled signal's capture stands for this many occurrences (server-errors.ts captureSignalThrottled). */
export const SIGNAL_COUNT_MAX = 10_000;

function occurrences(record: CapturedError): number {
  const n = record.context?.signal ? record.context?.count : undefined;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? Math.min(n, SIGNAL_COUNT_MAX) : 1;
}

/** Upsert occurrences: count + n (one, or a signal's folded count), last_seen now, newest message and context. */
export async function recordPlatformError(db: PgDriver, record: CapturedError): Promise<void> {
  const { fingerprint, topFrame: frame } = errorFingerprint(record);
  await adoptHashedRow(db, fingerprint, record, frame);
  await adoptJobFailureRow(db, fingerprint, record);
  await db.exec(
    `insert into platform_errors (fingerprint, service, kind, type, message, top_frame, last_context, count)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     on conflict (fingerprint) do update
       set count = platform_errors.count + excluded.count,
           last_seen = now(),
           message = excluded.message,
           top_frame = excluded.top_frame,
           last_context = excluded.last_context`,
    [
      fingerprint,
      oneLine(record.service, 60),
      record.kind,
      oneLine(record.type, 80) || 'Error',
      oneLine(record.value, MESSAGE_MAX),
      frame,
      record.context ? JSON.stringify(record.context) : null,
      occurrences(record),
    ],
  );
}

// ---------------------------------------------------------------------------
// email_log

export { maskRecipient };

export interface EmailSendEntry {
  /** welcome, digest, lifecycle, scan_report, token_expiry, team, transactional … */
  lane: string;
  workspaceId?: string | null;
  userId?: string | null;
  category?: string | null;
  /** Raw or already masked; it is masked again here either way. */
  to: string;
  resendId?: string | null;
  idempotencyKey?: string | null;
  ok: boolean;
  error?: string | null;
}

/** 0394's check: an unknown category is stored as null rather than refusing the row. */
const CATEGORIES = new Set(['weekly_report', 'urgent_alerts', 'ready_for_you', 'daily_brief', 'getting_started', 'account']);

/** One row per send. Resend's id is null when the send never reached Resend. */
export async function recordEmailSend(db: PgDriver, entry: EmailSendEntry): Promise<void> {
  await db.exec(
    `insert into email_log (lane, workspace_id, user_id, recipient_masked, resend_id, idempotency_key, status, error, category)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (resend_id) do nothing`,
    [
      entry.lane,
      entry.workspaceId ?? null,
      entry.userId ?? null,
      maskRecipient(entry.to),
      entry.ok ? entry.resendId ?? null : null,
      entry.idempotencyKey ?? null,
      entry.ok ? 'sent' : 'failed',
      entry.ok ? null : oneLine(entry.error ?? 'send failed', MESSAGE_MAX),
      CATEGORIES.has(entry.category ?? '') ? entry.category : null,
    ],
  );
}

export type EmailStatus = 'sent' | 'failed' | 'delivery_delayed' | 'delivered' | 'bounced' | 'complained' | 'suppressed';

/** Resend event types that move a status. opened / clicked / scheduled / received do not. */
export const RESEND_EVENT_STATUS: Readonly<Record<string, EmailStatus>> = {
  'email.sent': 'sent',
  'email.delivery_delayed': 'delivery_delayed',
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.failed': 'failed',
  'email.suppressed': 'suppressed',
  'email.complained': 'complained',
};

/**
 * Monotonic: Resend does not promise event order, so a status only moves up
 * this ladder. A complaint arrives after a delivery; a late "sent" changes
 * nothing.
 */
export const EMAIL_STATUS_RANK: Readonly<Record<EmailStatus, number>> = {
  sent: 1,
  delivery_delayed: 2,
  delivered: 3,
  bounced: 4,
  failed: 4,
  suppressed: 4,
  complained: 5,
};

const RANK_SQL = (col: string) =>
  `case ${col} ${Object.entries(EMAIL_STATUS_RANK).map(([s, r]) => `when '${s}' then ${r}`).join(' ')} else 0 end`;

export type ResendEventOutcome = 'applied' | 'duplicate' | 'unknown' | 'stale' | 'ignored';

/**
 * One webhook event. `unknown`: the id is not one of our sends (another sender
 * on the shared Resend account) — nothing is written. `duplicate`: this svix-id
 * was already handled. `stale`: seen, but it would move the status backwards.
 */
export async function applyResendEvent(
  db: PgDriver,
  event: { svixId: string; resendId: string; eventType: string; at: Date },
): Promise<ResendEventOutcome> {
  const status = RESEND_EVENT_STATUS[event.eventType];
  if (!status) return 'ignored';
  const [row] = await db.query<{ known: number; fresh: number; moved: number }>(
    `with target as (
       select id, status from email_log where resend_id = $1 for update
     ), claimed as (
       insert into email_webhook_events (svix_id, resend_id, event_type)
       select $2, $1, $3 from target
       on conflict (svix_id) do nothing
       returning 1
     ), moved as (
       update email_log l set status = $4, last_event_at = $5
         from target t
        where l.id = t.id and exists (select 1 from claimed)
          and ${RANK_SQL('$4::text')} > ${RANK_SQL('t.status')}
       returning 1
     )
     select (select count(*) from target)::int known,
            (select count(*) from claimed)::int fresh,
            (select count(*) from moved)::int moved`,
    [event.resendId, event.svixId, event.eventType.slice(0, 60), status, event.at.toISOString()],
  );
  if (!row || row.known === 0) return 'unknown';
  if (row.fresh === 0) return 'duplicate';
  return row.moved > 0 ? 'applied' : 'stale';
}

// ---------------------------------------------------------------------------
// Svix signature (the Resend webhook). No SDK: node:crypto, raw body.

/** Seconds either side of now a signed timestamp may be. Svix's own default. */
export const SVIX_TOLERANCE_SECONDS = 300;

export type SvixVerdict = 'ok' | 'malformed' | 'stale' | 'bad_signature';

/**
 * HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` with the base64 key after
 * `whsec_`, compared in constant time against every `v1,` signature in the
 * header (Svix sends several during a secret rotation). The body must be the
 * RAW bytes: a re-serialised JSON body does not verify.
 */
export function verifySvix(
  headers: { id?: string | null; timestamp?: string | null; signature?: string | null },
  rawBody: Buffer | string,
  secret: string,
  nowMs: number = Date.now(),
  toleranceSeconds: number = SVIX_TOLERANCE_SECONDS,
): SvixVerdict {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return 'malformed';
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceSeconds) return 'stale';
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (key.length === 0) return 'bad_signature';
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), body]))
    .digest();
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',', 2);
    if (version !== 'v1' || !value) continue;
    const given = Buffer.from(value, 'base64');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return 'ok';
  }
  return 'bad_signature';
}

// ---------------------------------------------------------------------------
// The internal sink's body — validated here so the endpoint holds no rules.

const KINDS = new Set<CapturedError['kind']>(['handled', 'uncaughtException', 'unhandledRejection']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANE_RE = /^[a-z][a-z0-9_]{0,39}$/;

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const optStr = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null ? null : str(v, max) ?? undefined;
const optUuid = (v: unknown): string | null | undefined =>
  v === undefined || v === null ? null : typeof v === 'string' && UUID_RE.test(v) ? v : undefined;

function parseRecord(r: unknown): CapturedError | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const service = str(o.service, 60);
  const type = str(o.type, 80);
  if (!service || !type || !KINDS.has(o.kind as CapturedError['kind']) || typeof o.value !== 'string') return null;
  if (!Array.isArray(o.frames) || o.frames.length > 20) return null;
  const frames: CapturedFrame[] = [];
  for (const f of o.frames) {
    const fr = f as Record<string, unknown>;
    const fn = str(fr?.fn, 200);
    const file = str(fr?.file, 300);
    if (!fn || !file || typeof fr.line !== 'number') return null;
    frames.push({ fn, file, line: fr.line });
  }
  let context: CapturedError['context'];
  if (o.context !== undefined && o.context !== null) {
    if (typeof o.context !== 'object' || Array.isArray(o.context)) return null;
    const entries = Object.entries(o.context as Record<string, unknown>);
    if (entries.length > 12) return null;
    context = {};
    for (const [k, v] of entries) {
      if (k.length > 60) return null;
      if (v === null || typeof v === 'number' || typeof v === 'boolean') context[k] = v;
      else if (typeof v === 'string') context[k] = v.slice(0, 200);
      else return null;
    }
  }
  return {
    at: typeof o.at === 'string' ? o.at.slice(0, 40) : new Date().toISOString(),
    service,
    kind: o.kind as CapturedError['kind'],
    type,
    value: o.value.slice(0, MESSAGE_MAX),
    frames,
    ...(context ? { context } : {}),
  };
}

function parseEmail(e: unknown): EmailSendEntry | null {
  if (!e || typeof e !== 'object') return null;
  const o = e as Record<string, unknown>;
  if (typeof o.lane !== 'string' || !LANE_RE.test(o.lane) || typeof o.ok !== 'boolean') return null;
  const to = str(o.to, 320);
  const workspaceId = optUuid(o.workspaceId);
  const userId = optUuid(o.userId);
  const resendId = optStr(o.resendId, 100);
  const idempotencyKey = optStr(o.idempotencyKey, 255);
  const error = o.error === undefined || o.error === null ? null : typeof o.error === 'string' ? o.error.slice(0, MESSAGE_MAX) : undefined;
  if (!to || workspaceId === undefined || userId === undefined || resendId === undefined || idempotencyKey === undefined || error === undefined) {
    return null;
  }
  // CVL-388 S23: the kind of email; an unknown one is stored as null (writeEmailLog), never refused.
  const category = typeof o.category === 'string' ? o.category.slice(0, 40) : null;
  return { lane: o.lane, to, workspaceId, userId, resendId, idempotencyKey, ok: o.ok, error, category };
}

export type SinkBody = { type: 'error'; record: CapturedError } | { type: 'email'; entry: EmailSendEntry };

/** The one shape the internal sink accepts, or null. */
export function parseSinkBody(body: unknown): SinkBody | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as Record<string, unknown>;
  if (o.type === 'error') {
    const record = parseRecord(o.record);
    return record ? { type: 'error', record } : null;
  }
  if (o.type === 'email') {
    const entry = parseEmail(o.entry);
    return entry ? { type: 'email', entry } : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// api_audit rollup (decision C)

/** Raw api_audit rows are kept this many whole UTC days, then live on in the daily rollup. */
export const API_AUDIT_RAW_DAYS = 90;

/** Roll whole UTC days into api_audit_daily, then prune raw rows past the window. */
export async function runApiAuditRollup(
  db: PgDriver,
  keepDays: number = API_AUDIT_RAW_DAYS,
): Promise<{ daysRolled: number; rowsPruned: number }> {
  const [row] = await db.query<{ days_rolled: number; rows_pruned: string | number }>(
    'select days_rolled, rows_pruned from api_audit_rollup($1)',
    [keepDays],
  );
  return { daysRolled: Number(row?.days_rolled ?? 0), rowsPruned: Number(row?.rows_pruned ?? 0) };
}
