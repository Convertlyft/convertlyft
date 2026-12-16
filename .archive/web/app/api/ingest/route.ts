import { gunzipSync } from 'node:zlib';
import { eventMakesVisit, fromOldChannel, label, LANDING_PARAM_KEYS, toOldChannel, BOT_SIGNAL_ALL_BITS, LIKELY_BOT_SCORE, botScoreFromMask, extractEntryClickId, getDb, INGEST_BODY_MAX_BYTES, isAdReviewAddress, isBotUserAgent, isDatacenterAddress, googleNetOf, isGoogleBotAddress, isFirstRealSession, looksLikeSecretKey, sendTagInstalled, SESSION_UTM_KEYS, type MappingCandidate, type SessionEntry, type StageResolutionContext } from '@convertlyft/db';
import { isPoolBusy, OCCURRED_AT_MAX_AHEAD_MS, OCCURRED_AT_MAX_BEHIND_MS, originAllowed } from '@convertlyft/db'; // B2: a busy pool answers 503
import { getIngestDb, getSharedDb, withDb } from '@convertlyft/db'; // CVL-462 (c3): ingest's own database role
import { DOGFOOD_PUBLIC_KEY, isOwnSigninReturn } from '@convertlyft/db'; // CRO-1 #2: our sign-in return only
import { cleanFormDesc, formKind, recordTagForm } from '@convertlyft/db'; // forms that are not forms (2026-10-15); Forms S1 (0351)
import { FIRST_TOUCH_EVENT_KEYS } from '@convertlyft/db'; // CVL-442 S3: first_touch stored once
import { errorFacts, type IngestEventInput } from '@convertlyft/db'; // CVL-442 S11: batched writes
import { captureSignalThrottled, refusedBodyFacts, SIGNAL_WINDOW_MS } from '../../../../../packages/db/src/server-errors'; // the spine, PR3
import { pathRulesFrom } from '../../../../../packages/db/src/recording-paths'; // CVL-462 part B: server-side skip / mask
import { isSetAside } from '../../../../../packages/db/src/error-owner'; // CVL-1048: the Errors room's set-aside rule
import { authenticateWorkspaceKey } from '../../../lib/auth';
import { appOrigin } from '../../../lib/auth-provider';
import { clientIp, rateLimit } from '../../../lib/rate-limit';
import { promoteRevenue } from '../../../lib/revenue';
import { enqueue, flushQueued, newIngestBatch, type IngestBatch } from '../../../lib/ingest-queue'; // CVL-442 S11
import { readSessionWorkspaceId } from '../../../lib/session';
import { readAccount, readAccountToken } from '../../../lib/account'; // [removed when published: a note that named a real site or a private business detail]
import { bareSessionId, capTraits, validateIngestBody } from '../../../lib/validate-ingest';

/**
 * Cross-origin event collection: the tracker posts from customer sites, so
 * every response carries ACAO:* and preflight is answered below. The tracker
 * sends text/plain (CORS-safelisted); req.json() parses the body regardless
 * of content-type.
 */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
} as const;

function corsJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: CORS_HEADERS });
}

/**
 * One-time deploy-order alarm (CVL-89 hardening). Sessionization is
 * best-effort and its catch below swallows errors by design — but a
 * missing-column error there is not noise, it is schema skew (code deployed
 * ahead of its migration, e.g. 0034's sessions columns), and swallowed it
 * would silently null out sessionization for every event. Logged ONCE per
 * process (module guard, not per-request spam); the swallow itself is
 * unchanged.
 */
let sessionizeSchemaMismatchLogged = false;

/**
 * The spine, PR3: every refusal here is ANSWERED and none was counted, so a tag that stopped
 * landing and a bot flood both read as silence. Each reason is a throttled warning signal
 * (`ingest.rejected.<reason>`): one capture per instance per minute, with a count. The reason is
 * the whole record — no key, no visitor, no payload.
 */
type IngestRejection = 'malformed' | 'too_large' | 'rate_limited' | 'key' | 'origin' | 'kill_switch' | 'bot';
/** CVL-504: a server (secret key) is told when its event was not stored; a browser tag gets the bare answer it always had. */
const notStored = (keyType: string, reason: 'disabled' | 'skipped') => (keyType === 'secret' ? { stored: false, reason } : {});

/**
 * CVL-513(a): one of OUR tag's failures, to us. The signal is named per error (`tag.error.<fp8>`), so each distinct bug
 * is its own platform_errors row and raises its own "new error" (review of #1672: one name folded every one into one
 * row). The fingerprint comes from a public-key payload, so at most TAG_ERROR_KEYS distinct names a window: the rest
 * count in `tag.error.overflow`. Counts are a lower bound: a serverless instance may end before a trailing count.
 */
const TAG_ERROR_KEYS = 50;
/** CVL-569: what answered a failed request (the tag's rtype, sw), for our own signal only. A public key chooses the payload,
 *  so only a known Response type and a real boolean pass; anything else is null. */
const RESPONSE_TYPES = new Set(['basic', 'cors', 'default', 'error', 'opaque', 'opaqueredirect']);
// CVL-569 (Orch 10 Nov, A): and which published Google list holds the sender (google-ip.ts), never the address: the 504s
// came from 4–9 s visits with no engagement, beside Google data centres.
// CVL-884 (owner Q-884tag = A): and how it was made: elapsed ms (to 10 minutes), the body's size (to 100 MB) and whether it
// was a keepalive send. A public key chooses the payload: a whole number in range or null, a real boolean or null.
const wholeUpTo = (v: unknown, max: number): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : null);
function answeredBy(props: unknown, ip: string): { rtype?: string | null; sw?: boolean | null; net?: string | null; ms?: number | null; bytes?: number | null; ka?: boolean | null } {
  const p = (props ?? {}) as { kind?: unknown; rtype?: unknown; sw?: unknown; ms?: unknown; bytes?: unknown; ka?: unknown };
  if (p.kind !== 'http') return {};
  return { rtype: typeof p.rtype === 'string' && RESPONSE_TYPES.has(p.rtype) ? p.rtype : null, sw: typeof p.sw === 'boolean' ? p.sw : null, net: googleNetOf(ip),
    ms: wholeUpTo(p.ms, 600_000), bytes: wholeUpTo(p.bytes, 100_000_000), ka: typeof p.ka === 'boolean' ? p.ka : null };
}

function signalTagError(prepared: { fingerprint: string; kind: string; title: string }, workspaceId: string, props: unknown, ip: string): void {
  // On globalThis (a route file exports handlers only): a test resets it by deleting __cvlTagErrors.
  const g = globalThis as { __cvlTagErrors?: { at: number; keys: Set<string> } };
  const tagErrors = (g.__cvlTagErrors ??= { at: 0, keys: new Set<string>() });
  const now = Date.now();
  if (now - tagErrors.at >= SIGNAL_WINDOW_MS) { tagErrors.at = now; tagErrors.keys.clear(); }
  const fp8 = prepared.fingerprint.slice(0, 8);
  if (!tagErrors.keys.has(fp8) && tagErrors.keys.size >= TAG_ERROR_KEYS) {
    captureSignalThrottled('web', 'tag.error.overflow', { kind: prepared.kind });
    return;
  }
  tagErrors.keys.add(fp8);
  captureSignalThrottled('web', `tag.error.${fp8}`, { kind: prepared.kind, title: prepared.title.slice(0, 200), workspace: workspaceId.slice(0, 8), ...answeredBy(props, ip) });
}

function noteRejected(reason: IngestRejection, facts: Record<string, string | number | null> = {}): void {
  captureSignalThrottled('web', `ingest.rejected.${reason}`, { lane: 'ingest', ...facts }, { warning: true });
}

/** A best-effort side path that swallows its failure still says so: the class, the pg code. */
function noteSidePathFailed(path: 'sessionize' | 'traits' | 'first_touch' | 'attribution', err: unknown): void {
  const code = (err as { code?: unknown } | null)?.code;
  captureSignalThrottled('web', `ingest.side_path_failed.${path}`, {
    lane: 'ingest',
    error_type: err instanceof Error ? err.name : typeof err,
    pg_code: typeof code === 'string' ? code.slice(0, 10) : null,
  }, { warning: true });
}

/** Sessionization never breaks ingest, but schema skew is said once (see above). */
function noteSessionizeError(err: unknown): void {
  noteSidePathFailed('sessionize', err);
  if (
    !sessionizeSchemaMismatchLogged &&
    err instanceof Error &&
    /column .* does not exist/i.test(err.message)
  ) {
    sessionizeSchemaMismatchLogged = true;
    console.error(
      `ingest sessionize: probable schema mismatch — a sessions column is missing (was migration 0034 applied before this deploy?): ${err.message}`,
    );
  }
}

/**
 * Practice traffic from OUR OWN /try/<key> page (tests/81). The hosted practice
 * [removed when published: a note that named a real site or a private business detail]
 * button sends purchase + revenue — opened without the owner's session cookie
 * (their phone, a teammate, anyone holding the public key) those events used
 * to land unmarked and fabricate revenue in the customer's numbers. The check
 * is server-side because client flags can be dropped or spoofed: same-origin
 * posts carry a full-path Referer under the default referrer policy. Scoped
 * to our own host so a customer site's own /try path stays real traffic, and
 * to the /try path so the landing's dogfood tracker stays real. A stripped
 * Referer degrades to the direct-POST status quo the public key already
 * allows — it can hide the mark, never add fake data the old way couldn't.
 */
function isPracticePageRequest(req: Request): boolean {
  const referer = req.headers.get('referer');
  if (!referer) return false;
  try {
    const ref = new URL(referer);
    if (ref.host !== new URL(req.url).host) return false;
    // /try itself is the marketing site's demo walk-through now (CVL-388 S34), carrying our own tag: its visits are
    // real. Only /try/<key> was the practice page (CRO review 2026-11-03: every /try visit was stored internal).
    return ref.pathname.startsWith('/try/');
  } catch {
    return false;
  }
}

/**
 * CVL-763 (CRO review 2026-11-03, Orch option A1): on OUR OWN marketing site, a visit that STARTS signed in to
 * Convertlyft is a customer on the way to their dashboard, not a prospect. The proof is the account cookie, verified
 * here (signature, expiry, an open session), never the dashboard's localStorage hint; the tag's same-origin ingest
 * request carries it. Ours alone: a customer's site never carries our cookie, and signed in to Convertlyft means
 * nothing there. A session's flag ORs across its events, so the cookie a sign-up hands out mid-visit must never flip
 * the visit that converted, and signup_completed is never marked by it. CVL-763 (7 Nov, the owner's own visit): a
 * visit that started signed out DOES flip when the account is older than the visit, a returning customer who signed
 * in mid-visit; an account created during the visit is a sign-up and leaves it counted.
 */
async function startsSignedInOnOurSite(
  req: Request,
  db: Awaited<ReturnType<typeof getDb>>,
  value: { workspace_key: string; event_key: string; properties?: Record<string, unknown> | null },
  workspaceId: string,
  memo: RequestMemo,
  batch?: IngestBatch,
): Promise<boolean> {
  if (value.workspace_key !== DOGFOOD_PUBLIC_KEY || value.event_key === 'signup_completed') return false;
  const sent = value.properties?.session_id;
  if (typeof sent !== 'string' || !readAccountToken(req)) return false;
  const key = `${workspaceId}:${bareSessionId(sent)}`;
  let known = memo.session.get(key);
  if (!known) {
    await flushQueued(db, batch); // an event queued earlier in this request may have opened it
    try {
      const found = await db.getSession(workspaceId, bareSessionId(sent));
      if (found) memo.session.set(key, found);
      known = found ?? undefined;
    } catch {
      return false; // unknown = counted, as before
    }
  }
  // A visit that started signed in marks its later events too.
  if (known?.is_internal) return true;
  try {
    const account = await readAccount(req);
    if (account === null) return false;
    if (!known) return true;
    // Older than the visit by more than the tag's clock allowance (occurred_at is clamped to now + 5 min), so a
    // sign-up from a fast clock is never taken for a returning customer. auth.users is read on the shared pool, as
    // readAccount does: 0545 never grants the owner's identity to cvl_ingest.
    const older = await (await getSharedDb()).rawDriver().query(
      `SELECT 1 FROM auth.users u JOIN sessions s ON s.workspace_id = $2 AND s.session_id = $3
        WHERE u.id = $1::uuid AND u.created_at < s.started_at - interval '5 minutes'`,
      [account.userId, workspaceId, bareSessionId(sent)],
    );
    return older.length > 0;
  } catch {
    return false;
  }
}

/**
 * A device the owner marked as theirs (Errors room Task 5, docs/design/errors-room-2026-09-25.md
 * §9.4). The session cookie above never rides the tag's cross-site request, so this is how the
 * [removed when published: a note that named a real site or a private business detail]
 * event, and the token is never logged.
 */
async function isMarkedDevice(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string,
  token: string | undefined,
  memo: RequestMemo,
  batch?: IngestBatch,
): Promise<boolean> {
  if (!token) return false;
  const key = `${workspaceId}:${token}`;
  if (!memo.deviceMark.has(key)) await flushQueued(db, batch); // S11: the check writes last_seen_at
  try {
    return await once(memo.deviceMark, key, () => db.verifyDeviceMark(workspaceId, token));
  } catch (err) {
    memo.deviceMark.delete(key); // an answer is remembered, a failure is not
    console.error(`ingest: device mark check failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * B4 (SPEED-SCALE-BUILD): what cannot change inside one request is read once
 * per request — the key's workspace row (auth, origin check and kill switch
 * ride it), the default funnel, each event key's mappings, a device mark, and
 * each session's entry attribution (seeded by its first read, then refreshed
 * from every session upsert's RETURNING). Events are still handled one at a
 * time, in order, so every per-event outcome is unchanged; a mixed-key batch
 * simply fills one entry per key.
 */
interface RequestMemo {
  auth: Map<string, ReturnType<typeof authenticateWorkspaceKey>>;
  funnel: Map<string, Promise<string | null>>;
  mappings: Map<string, Promise<MappingCandidate[]>>;
  /** PT25: each page's forms, read once per request for its form events (mappings.ts formCache). */
  forms: NonNullable<StageResolutionContext['formCache']>;
  deviceMark: Map<string, Promise<boolean>>;
  /** Only sessions known to exist; the value is their entry attribution as last read or written. */
  session: Map<string, SessionEntry>;
  /** B5: writes to sessions known to exist, folded into one per session until flushSessions. */
  pending: Map<string, PendingSession>;
}

function newRequestMemo(): RequestMemo {
  return { auth: new Map(), funnel: new Map(), mappings: new Map(), forms: new Map(), deviceMark: new Map(), session: new Map(), pending: new Map() };
}

type Db = Awaited<ReturnType<typeof getDb>>;
type SessionWrite = Parameters<Db['upsertSession']>[0];
interface PendingSession {
  write: SessionWrite & { utm: Record<string, string>; eventCount: number; entryAt: string };
  /** The UTM of the event that first seeded the session's entry UTM, if one in this fold did. */
  seed?: Record<string, string>;
}

const engaged = (ms: number) => Math.max(0, Math.round(ms) || 0);
const hasEntryUtm = (e: SessionEntry) => SESSION_UTM_KEYS.some((k) => e[`entry_${k}` as const] !== null);

/**
 * B5 (SPEED-SCALE-BUILD): one session write per session per request. A session's FIRST
 * event in the request is written at once: it may open the session, and workspace_stats
 * takes last_at at insert. Every later event of a session that exists is folded here with
 * the upsert's own rules (last_at GREATEST, exit_path last, engaged_ms GREATEST, entry
 * fields first non-null, flags OR, event_count +n) and written once by flushSessions: at
 * the end of the request, and before anything that reads other session rows
 * (last-non-direct inheritance, the first-real-session probe). The entry memo is mirrored
 * so later events inherit exactly what a per-event write would have left.
 */
function foldSessionWrite(memo: RequestMemo, key: string, known: SessionEntry, w: SessionWrite): void {
  const utm = (w.utm ?? {}) as Record<string, string>;
  const p = memo.pending.get(key);
  // CVL-1016: only an event at or before the visit's stored first event may fill an entry field, as the upsert decides
  // for a single event (ENTRY_FIRST), so a batch stores what one event per request would. A later event's referrer, UTM
  // or click id never becomes the visit's entry. entryAt is the fold's earliest event time: an early event's, if any.
  const early = !known.started_at || Date.parse(w.at) <= Date.parse(known.started_at);
  const seeds = early && !hasEntryUtm(known) && SESSION_UTM_KEYS.some((k) => typeof utm[k] === 'string');
  if (!p) {
    const entry = early ? { utm: { ...utm } } : {
      utm: {}, channel: null, device: null, browser: null, os: null, clickId: null, clickIdKind: null, inherited: false,
      channelDetail: null, platform: null, referringDomain: null,
    };
    memo.pending.set(key, {
      write: { ...w, ...entry, engagedMs: engaged(w.engagedMs), eventCount: 1, entryAt: w.at },
      ...(seeds ? { seed: utm } : {}),
    });
  } else {
    const f = p.write;
    if (Date.parse(w.at) > Date.parse(f.at)) f.at = w.at;
    f.path = w.path;
    f.engagedMs = Math.max(f.engagedMs, engaged(w.engagedMs));
    if (Date.parse(w.at) < Date.parse(f.entryAt)) f.entryAt = w.at;
    if (early) {
      f.channel = f.channel ?? w.channel;
      f.device = f.device ?? w.device;
      f.browser = f.browser ?? w.browser; // CVL-1057: first value wins, as the upsert's ENTRY_FIRST
      f.os = f.os ?? w.os;
      for (const k of SESSION_UTM_KEYS) if (f.utm[k] === undefined && typeof utm[k] === 'string') f.utm[k] = utm[k];
      f.clickId = f.clickId ?? w.clickId;
      f.clickIdKind = f.clickIdKind ?? w.clickIdKind;
      f.inherited = !!(f.inherited || w.inherited);
      // CVL-340: the label latches first non-null and is_visit ORs, as the upsert does.
      f.channelDetail = f.channelDetail ?? w.channelDetail;
      f.platform = f.platform ?? w.platform;
      f.referringDomain = f.referringDomain ?? w.referringDomain;
    }
    f.isVisit = !!(f.isVisit || w.isVisit);
    f.country = f.country ?? w.country;
    f.city = f.city ?? w.city;
    f.likelyBot = !!(f.likelyBot || w.likelyBot);
    f.isInternal = !!(f.isInternal || w.isInternal);
    f.converted = f.converted || w.converted;
    f.crashed = f.crashed || w.crashed;
    f.hadException = !!(f.hadException || w.hadException);
    f.hadPageview = !!(f.hadPageview || w.hadPageview);
    if (w.pagePaths?.length) f.pagePaths = [...new Set([...(f.pagePaths ?? []), ...w.pagePaths])];
    f.eventCount += 1;
    if (!p.seed && seeds) p.seed = utm;
  }
  // The copy later events of this request read: only an early event fills it, as the flush's upsert will.
  const fill = (stored: string | null, v: string | null | undefined) => stored ?? (early ? v ?? null : null);
  memo.session.set(key, {
    entry_channel: fill(known.entry_channel, w.channel),
    entry_device: fill(known.entry_device, w.device),
    entry_utm_source: fill(known.entry_utm_source, utm.utm_source),
    entry_utm_medium: fill(known.entry_utm_medium, utm.utm_medium),
    entry_utm_campaign: fill(known.entry_utm_campaign, utm.utm_campaign),
    entry_utm_term: fill(known.entry_utm_term, utm.utm_term),
    entry_utm_content: fill(known.entry_utm_content, utm.utm_content),
    is_internal: !!(known.is_internal || w.isInternal),
    started_at: known.started_at ?? null,
  });
}

/** Write every folded session (one upsert each). Never throws: sessionization is best-effort. */
async function flushSessions(db: Db, memo: RequestMemo): Promise<void> {
  for (const [key, p] of [...memo.pending]) {
    memo.pending.delete(key);
    try {
      const { entry } = await db.upsertSession({ ...p.write, repairUtm: p.seed ?? {} });
      memo.session.set(key, entry);
    } catch (err) {
      memo.session.delete(key);
      noteSessionizeError(err);
    }
  }
}

/**
 * CVL-442 S11 (INGEST_BATCHED=1; off by default, and off is the path above unchanged). A batch's
 * events are still handled one at a time, in order, by handleOne — but an event that reaches its
 * insert is QUEUED, and the queue is written at once (db.insertEvents: one transaction, one ledger
 * claim, one events_v2 insert of the winners), then each event's side effects (session, issue) run
 * in order with its own result, exactly as the per-event path runs them.
 *
 * The queue is written ("flushed") before anything that could tell the difference:
 *  - a read of what queued events store or their side effects write: the session lookback, an
 *    error's context (its site check reads pageviews), a session not yet in the memo (its
 *    last-non-direct read sees other sessions);
 *  - any write an event makes before its insert (a new visitor, an identify's merge and traits,
 *    first_touch, a form, a device mark), so a request that fails leaves what the per-event path leaves;
 *  - right after an event whose side effects touch the database (it opens a session or names an
 *    issue) or change the session entry later events copy: the queue closes on it.
 * So inside one write every side effect but the last event's is an in-memory session fold (B5).
 * If the write rolls back (one event breaks a constraint), its events are written again one at a
 * time with insertEvent — the per-event path — and a failure there fails the request as today
 * (lib/ingest-queue.ts).
 *
 * foldsOnly: the event's side effects are only an in-memory session fold that leaves the copied
 * entry as it is, so the queue stays open after it.
 */
function foldsOnly(memo: RequestMemo, workspaceId: string, eventKey: string, props: Record<string, unknown>, namesIssue: boolean): boolean {
  if (namesIssue) return false;
  const sessionId = eventKey !== 'bot_filtered' && typeof props.session_id === 'string' ? props.session_id : null;
  if (!sessionId) return true;
  const known = memo.session.get(`${workspaceId}:${sessionId}`);
  if (!known) return false;
  const adds = (entry: string | null, v: unknown) => entry == null && typeof v === 'string';
  return !adds(known.entry_channel, props.channel_type) && !adds(known.entry_device, props.device_type)
    && !SESSION_UTM_KEYS.some((k) => adds(known[`entry_${k}` as const], props[k]));
}

/**
 * CVL-340 S3: the session's entry label from the event's `entry` inputs (current tag) or, for an old
 * tag's pageview, from the pageview's own fields. Anything malformed reads as absent. Returns the
 * allowlisted landing params beside the label so their UTMs can fill the event.
 */
function labelEntry(props: Record<string, unknown>, eventKey: string, siteUrl: string | null): (ReturnType<typeof label> & { params: Record<string, string>; keepTag?: boolean }) | null {
  const raw = props.entry;
  const fromEntry = !!raw && typeof raw === 'object' && !Array.isArray(raw);
  if (!fromEntry && eventKey !== 'pageview') return null;
  const src = fromEntry ? (raw as Record<string, unknown>) : props;
  const paramSrc = fromEntry ? (src.params && typeof src.params === 'object' && !Array.isArray(src.params) ? (src.params as Record<string, unknown>) : {}) : props;
  const params: Record<string, string> = {};
  for (const k of LANDING_PARAM_KEYS) {
    const v = paramSrc[k];
    if (typeof v === 'string' && v) params[k] = v.slice(0, 255);
  }
  const referrer = typeof src.referrer === 'string' ? src.referrer.slice(0, 2048) : '';
  // An old tag's pageview with nothing to label from keeps what the tag said (its user-agent AI
  // check, say): relabelling it would only ever say direct.
  if (!fromEntry && !referrer && !Object.keys(params).length && typeof props.channel_type === 'string') {
    const channel = fromOldChannel(props.channel_type);
    return { channel, platform: null, referring_domain: '', search_engine: '', params, keepTag: true };
  }
  // The site's own hosts: the workspace's site and the page this event was on.
  const host: string[] = [];
  for (const u of [siteUrl, typeof props.url === 'string' ? props.url : null]) {
    try {
      if (u) host.push(new URL(u).hostname);
    } catch {
      /* an unparseable url adds no host */
    }
  }
  return { ...label({ referrer, params, host }), params };
}

function once<T>(map: Map<string, T>, key: string, read: () => T): T {
  let hit = map.get(key);
  if (hit === undefined) {
    hit = read();
    map.set(key, hit);
  }
  return hit;
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    },
  });
}

/**
 * POST /api/ingest — event collection endpoint.
 *
 * Order of operations: parse -> validate (400, per-field errors) -> auth by
 * workspace_key (401 unknown / 403 revoked) -> idempotent insert on
 * (workspace_id, event_id). The live stream reads the stored rows (B3: no NOTIFY).
 * Rejected events are never written.
 *
 * Contract addition (S5): optional top-level `email` for server-sent
 * identified events. SECURITY: email-based identity resolution is honored
 * ONLY for secret_key callers — the public key is embedded in client-side
 * snippets anyone can copy, so honoring email there would let third parties
 * inject events attributed to arbitrary identities. Public-key callers: an
 * email field is IGNORED when visitor_id is present, and an email-only
 * event is a 400 (visitor_id required), exactly as before S5.
 *
 * Contract addition (S6): the reserved event_key `identify` (login / email
 * capture on the customer's site through the snippet) is the ONE exception
 * to the public-key email rule — identify MUST work client-side, so email
 * is honored for public-key callers when event_key === 'identify'. An
 * identify with a valid email MERGES the anonymous visitor row into the
 * canonical identified row (history unifies; the visitor counts once per
 * stage). Identify without a valid email is a 400. The identify event
 * itself is stored unmapped (audit trail, excluded from reports).
 *
 * Visitor resolution order (secret-key callers):
 *   1. visitor_id present AND already known -> that visitor.
 *   2. visitor_id unknown/absent AND email present -> the identified
 *      (email) visitor row (attribution link; the identify event performs
 *      the actual merge).
 *   3. visitor_id only -> anonymous find-or-create (original behavior).
 */
/**
 * CVL-356 (tracker v2 S7) — the batch lane's server half.
 *
 * The body may be: a single event object (every existing caller, unchanged);
 * a JSON ARRAY of events (the tag's batch lane, one request per ~3s window
 * instead of one per event); and either form may arrive gzip-compressed
 * (native CompressionStream client-side), detected by the 1f 8b magic bytes
 * — no header contract, because intermediaries rewrite encoding headers.
 *
 * A batch is processed PER EVENT through the exact same pipeline a single
 * event takes (`handleOne` is the old POST body, moved verbatim), so auth,
 * kill-switch, bot filter, per-sender rate budget, geo, dedup and stage
 * resolution all keep per-event semantics — the rate limit charges N for a
 * batch of N. One bad sibling never costs the good events: invalid items are
 * reported per index and the rest are stored.
 */
const BATCH_MAX = 100;
// Room for BATCH_MAX events at the 16 KB properties cap plus envelopes, and
// held on BOTH sides of gunzip: a few KB of gzip can inflate to gigabytes,
// and an unbounded gunzipSync would take the whole shared instance with it.
const BODY_MAX_BYTES = INGEST_BODY_MAX_BYTES;
const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

function tooLarge(): Response {
  noteRejected('too_large');
  return corsJson({ errors: [{ field: 'body', message: `request body must be at most ${BODY_MAX_BYTES} bytes (after decompression)` }] }, 413);
}

export async function POST(req: Request): Promise<Response> {
  try {
    // CVL-462 (c3): the whole request on the events lane's database (cvl_ingest once INGEST_EVENTS_ON=1 and INGEST_DB_PASSWORD are set).
    return await withDb(await getIngestDb(), () => ingest(req));
  } catch (err) {
    // B2 (SPEED-SCALE-BUILD): the pool gave up inside its 3 s acquire timeout. Busy, not broken:
    // a fast 503 the tag can retry, with CORS so the browser shows it the status.
    if (isPoolBusy(err)) {
      captureSignalThrottled('web', 'db.pool.busy', { lane: 'ingest' }, { key: 'ingest' });
      return new Response(JSON.stringify({ error: 'busy, try again shortly' }), {
        status: 503,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json', 'retry-after': '2' },
      });
    }
    throw err;
  }
}

async function ingest(req: Request): Promise<Response> {
  let body: unknown;
  let raw: Uint8Array | null = null;
  let zlib = 'json';
  try {
    raw = new Uint8Array(await req.arrayBuffer());
    if (raw.length > BODY_MAX_BYTES) return tooLarge();
    let text: string;
    if (raw.length >= 2 && raw[0] === GZIP_MAGIC_0 && raw[1] === GZIP_MAGIC_1) {
      try {
        text = gunzipSync(raw, { maxOutputLength: BODY_MAX_BYTES }).toString('utf8');
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return tooLarge();
        zlib = String((err as { code?: string }).code ?? 'gzip');
        throw err;
      }
    } else {
      text = new TextDecoder().decode(raw);
    }
    body = JSON.parse(text);
  } catch {
    // CVL-882 (Orch, 12 Nov): what the body says about itself, never its content (server-errors.ts refusedBodyFacts):
    // whether Safari 16 cuts the tag's gzip as it cut the recorder's is read from these rows before any tag fix.
    noteRejected('malformed', raw ? refusedBodyFacts(raw, req.headers.get('user-agent'), zlib) : {});
    return corsJson({ errors: [{ field: 'body', message: 'request body must be valid JSON (optionally gzip-compressed)' }] }, 400);
  }

  if (Array.isArray(body)) {
    if (body.length === 0) {
      noteRejected('malformed');
      return corsJson({ errors: [{ field: 'body', message: 'batch must not be empty' }] }, 400);
    }
    if (body.length > BATCH_MAX) {
      noteRejected('malformed');
      return corsJson({ errors: [{ field: 'body', message: `batch must carry at most ${BATCH_MAX} events` }] }, 400);
    }
    let accepted = 0;
    const rejected: Array<{ index: number; status: number; body: unknown }> = [];
    const memo = newRequestMemo();
    const batch: IngestBatch | undefined = process.env.INGEST_BATCHED === '1' ? newIngestBatch() : undefined;
    try {
      for (let i = 0; i < body.length; i++) {
        const { value, errors } = validateIngestBody(body[i]);
        if (!value) {
          noteRejected('malformed');
          rejected.push({ index: i, status: 400, body: { errors } });
          continue;
        }
        const res = await handleOne(req, value, memo, batch);
        if (res.status < 300) {
          // The kill-switch marker short-circuits the WHOLE batch: the
          // workspace is off, and the tag reads `disabled` off this response.
          try {
            const parsed = (await res.clone().json()) as { disabled?: boolean };
            if (parsed && parsed.disabled) return res;
          } catch { /* non-JSON 2xx cannot carry the marker */ }
          accepted++;
        } else {
          rejected.push({ index: i, status: res.status, body: await res.clone().json().catch(() => null) });
        }
      }
    } finally {
      try {
        if (batch) await flushQueued(await getDb(), batch); // the events before an early return or a throw
      } finally {
        if (memo.pending.size) await flushSessions(await getDb(), memo);
      }
    }
    return corsJson({ accepted, ...(rejected.length ? { rejected } : {}) }, 202);
  }

  const { value, errors } = validateIngestBody(body);
  if (!value) {
    noteRejected('malformed');
    return corsJson({ errors }, 400);
  }
  const memo = newRequestMemo();
  try {
    return await handleOne(req, value, memo);
  } finally {
    if (memo.pending.size) await flushSessions(await getDb(), memo);
  }
}

// originAllowed (audit 1.1/1.2) lives in packages/db/src/ingest-origin.ts: one copy for every lane.

/** The single-event pipeline — the pre-batch POST body, moved verbatim. */
async function handleOne(
  req: Request,
  value: NonNullable<ReturnType<typeof validateIngestBody>['value']>,
  memo: RequestMemo,
  batch?: IngestBatch,
): Promise<Response> {
  // 2026-10-15 (packages/db/src/form-kind.ts): a search box or an Add to cart button reaches us as a
  // form event. It is stored under its own key, with what the tag sent kept in form_event, before
  // anything below reads the key — so it takes no stage and no reader counts it as a form.
  const kind = formKind(value.event_key, value.properties);
  if (kind) {
    value.properties = { ...(value.properties ?? {}), form_event: value.event_key };
    value.event_key = kind;
  }
  // S5 server-side bot filter (same shared denylist as the tracker): accept
  // with 2xx and store NOTHING — no row, no ledger claim, no session, no
  // SSE — so crawlers are never signaled into retrying. Bots are exempt from
  // the rate limit so bot floods don't consume the sender's budget.
  // `bot_filtered` is the tracker REPORTING a drop, so it is the one event
  // this filter must not swallow — swallowing it would pin the owner's bot
  // count at a permanent, fabricated zero. It stays unmapped (no funnel, no
  // visitor count) and carries a sentinel visitor_id.
  // Backlog 72: an ad platform's review loads the page with the ad's click id,
  // sometimes in a plain browser — a published ad-review address is a bot too.
  // clientIp reads the platform-written x-real-ip, never X-Forwarded-For.
  // CVL-569 (owner Q45b): so is an address in Google's published crawler or user-triggered fetcher ranges (google-ip.ts):
  // link scanners and renderers that counted as 4–9 s visits with no engagement.
  // R3 (2026-10-17): a cloud or hosting address is a bot too (datacenter-ip.ts) —
  // unless the owner is on it (a marked device or their session), checked after auth below.
  // CVL-504: a secret key is our own server (sign-ups, tag_installed from Vercel and Railway): never a bot by its user
  // agent or its cloud address. A forged one fails auth below; a public key (the browser tag) keeps both filters.
  const server = looksLikeSecretKey(value.workspace_key);
  // The filters' own verdicts, before the exemption: re-checked after auth, so a claimed server that is not one meets them.
  const botSignal = value.event_key !== 'bot_filtered'
    && (isBotUserAgent(req.headers.get('user-agent') || '') || isAdReviewAddress(clientIp(req)) || isGoogleBotAddress(clientIp(req)));
  const datacenter = !botSignal && value.event_key !== 'bot_filtered' && isDatacenterAddress(clientIp(req));
  const isBot = !server && botSignal;

  // Per-key-PER-SENDER rate limit (docs/STORAGE.md slice 5) — 429 +
  // Retry-After; the tracker drops/queues on 429. Default 1200 events/min,
  // env-tunable.
  //
  // CVL-25 / M3(b): this keyed on the workspace key alone, and that key is
  // PUBLIC — it ships in every customer's page source. So anyone who read the
  // snippet could spend the tenant's whole minute and have their real visitors
  // answered with 429s. Keying on (key, sender) gives each sender their own
  // budget: a flood costs the flooder their share and nobody else theirs.
  //
  // DDoS audit 2026-10: checked BEFORE the key lookup, so a refused event
  // costs no database read.
  //
  // CVL-462 row 23 (NV-12): that bucket includes the caller-chosen key, so fresh keys opened fresh budgets, and bots
  // skipped it, both before the key lookup below. The address's own bucket, across keys and bots included, bounds the
  // lookups one sender can cause; a real sender writes to one site's key, so it never meets it first.
  const limitPerMin = parseInt(process.env.CONVERTLYFT_RATE_LIMIT || '', 10) || 1200;
  const byIp = rateLimit(`ingest-ip|${clientIp(req)}`, 2 * limitPerMin);
  // A bot past the address's bucket is answered as every bot is — 202, nothing stored, no lookup — so a crawler is
  // never signalled to retry (a 429 + Retry-After is exactly that signal; review of #1605).
  if (!byIp.ok && isBot) {
    noteRejected('bot');
    return corsJson({ event_id: value.event_id }, 202);
  }
  if (!byIp.ok || !isBot) {
    const rl = byIp.ok ? rateLimit(`${value.workspace_key}|${clientIp(req)}`, limitPerMin) : byIp;
    if (!rl.ok) {
      noteRejected('rate_limited');
      return Response.json(
        { error: 'rate limited' },
        { status: 429, headers: { ...CORS_HEADERS, 'retry-after': String(rl.retryAfter) } },
      );
    }
  }

  const auth = await once(memo.auth, value.workspace_key, () => authenticateWorkspaceKey(value.workspace_key));
  if (!auth.ok) {
    noteRejected('key');
    return corsJson({ error: auth.error }, auth.status);
  }
  if (!originAllowed(req.headers.get('origin'), (auth.workspace as { site_url?: string | null }).site_url ?? null)) {
    noteRejected('origin');
    return corsJson({ error: 'this key belongs to another site — events are taken only from pages on that site' }, 403);
  }

  // CVL-354 — the operator's emergency stop. While the switch is thrown the
  // workspace's events are accepted and STORED NOWHERE (the bot filter's
  // shape: 2xx so nothing retries), and the response says so — the tag
  // honours `disabled` for the page lifetime and stops sending entirely.
  // Costs the hot path nothing: the flag rides findWorkspaceByKey's
  // existing SELECT *.
  if (auth.workspace.ingest_disabled_at) {
    noteRejected('kill_switch');
    return corsJson({ event_id: value.event_id, disabled: true, ...notStored(auth.keyType, 'disabled') }, 202);
  }

  // CVL-462 part B: the site's "pages to skip / mask" rules, enforced here too, so a tag that sent anyway (a
  // stale or edited copy) never stores a skipped page or an unmasked address. Read off findWorkspaceByKey's
  // existing SELECT * (no query); null — nothing to do — for a site without rules.
  const pathRules = pathRulesFrom((auth.workspace as { tracker_config?: unknown }).tracker_config);
  if (pathRules) {
    const props = value.properties as Record<string, unknown>;
    // The page this event is from, both ways a client can say it: `path` (the tag's here(): the pathname plus a
    // `#/` route) and `url` — so neither can carry an address the other hides (review).
    let origin: string | null = null;
    let urlHere: string | null = null;
    // A resource_error's url is the failed request, not the page (tracker.ts): never judged as the page (review).
    if (typeof props.url === 'string' && value.event_key !== 'resource_error') {
      try {
        const u = new URL(props.url);
        origin = u.origin;
        urlHere = u.pathname + (u.hash.startsWith('#/') ? u.hash : '');
      } catch { /* an unparseable url names no page */ }
    }
    const pathHere = typeof props.path === 'string' ? props.path : null;
    // Skip is the tag's test on location.pathname: the part before any `#`.
    const pathname = (p: string | null) => (p === null ? null : p.split('#')[0]!);
    if ([pathname(pathHere), pathname(urlHere)].some((p) => p !== null && pathRules.skip(p))) {
      return corsJson({ event_id: value.event_id, skipped: true, ...notStored(auth.keyType, 'skipped') }, 202);
    }
    // The first of the two that falls under a mask rule decides the pattern stored.
    let pattern: string | null = null;
    for (const p of [pathHere, urlHere]) {
      if (p !== null && pattern === null && pathRules.mask(p) !== p) pattern = pathRules.mask(p);
    }
    if (pattern) {
      // As the tag's send(): the pattern for the path, origin + pattern for the url, and no title — it can name the
      // thing the address hid.
      props.path = pattern;
      if (typeof props.url === 'string' && value.event_key !== 'resource_error') { if (origin) props.url = origin + pattern; else delete props.url; }
      delete props.title;
    }
    // The first-touch landing rides `first_touch` (tracker.ts firstTouch / identify); an older field, top level.
    const ft = props.first_touch as { ft_landing?: unknown } | undefined;
    if (ft && typeof ft === 'object' && typeof ft.ft_landing === 'string') ft.ft_landing = pathRules.mask(ft.ft_landing);
    if (typeof props.ft_landing === 'string') props.ft_landing = pathRules.mask(props.ft_landing);
    const entry = props.entry as { path?: unknown } | undefined;
    if (entry && typeof entry === 'object' && typeof entry.path === 'string') entry.path = pathRules.mask(entry.path);
  }

  // CVL-355: the bot-signal score is DERIVED HERE from the shared contract's
  // weights, never trusted from the client — a payload can set any _bs it
  // likes and it is overwritten; unknown mask bits are clamped away. Pure
  // observability: nothing filters on it, bot_filtered keeps deciding.
  {
    const bsm = (value.properties as Record<string, unknown>)._bsm;
    if (typeof bsm === 'number' && Number.isFinite(bsm)) {
      const mask = Math.trunc(bsm) & BOT_SIGNAL_ALL_BITS;
      const props = value.properties as Record<string, unknown>;
      if (mask > 0) {
        props._bsm = mask;
        props._bs = botScoreFromMask(mask);
      } else {
        delete props._bsm;
        delete props._bs;
      }
    } else if ((value.properties as Record<string, unknown>)._bs !== undefined) {
      delete (value.properties as Record<string, unknown>)._bs;
    }
  }

  // S5 server-side bot filter: decided at the top of handleOne (isBot), and
  // answered here, after auth, exactly as before. CVL-504: the server exemption holds only for a key that IS secret.
  const asServer = server && auth.keyType === 'secret';
  if (
    (botSignal && !asServer)
    || (datacenter && !asServer
      && readSessionWorkspaceId(req) !== auth.workspace.id
      && !(await isMarkedDevice(await getDb(), auth.workspace.id, value.device_mark, memo, batch)))
  ) {
    noteRejected('bot');
    return corsJson({ event_id: value.event_id }, 202);
  }

  // Server-side geo enrichment — the edge is the ONLY source (CVL-156 S2 adds
  // city/region alongside the country this already carried).
  //
  // Delete before set, for all three. The previous shape only overwrote when a
  // header was present, so a payload that named its own country kept that value
  // for exactly the requests where no edge header contradicted it — the one
  // case where "never trust the client" had to hold and didn't.
  //
  // Vercel URL-encodes the city header (a visitor in São Paulo arrives as
  // `S%C3%A3o%20Paulo`), so it is decoded; a malformed sequence keeps the raw
  // value rather than throwing away the request.
  //
  // Bounded, because this runs AFTER validateIngestBody: the 16 KB / 64-key
  // payload cap has already been applied, so anything written here is written
  // past it. Behind Vercel these headers are platform-set, but the cap must not
  // depend on that being true of every deployment forever. Found by the
  // security audit on this slice.
  const GEO_MAX = 128;
  const decodeEdge = (v: string | null): string | null => {
    if (!v) return null;
    const bounded = v.slice(0, GEO_MAX);
    try {
      return decodeURIComponent(bounded);
    } catch {
      return bounded;
    }
  };
  const geo: Array<[string, string | null]> = [
    ['country', decodeEdge(req.headers.get('x-vercel-ip-country') || req.headers.get('cf-ipcountry'))],
    ['city', decodeEdge(req.headers.get('x-vercel-ip-city'))],
    ['region', decodeEdge(req.headers.get('x-vercel-ip-country-region'))],
  ];
  const geoProps = value.properties as Record<string, unknown>;
  for (const [key, edge] of geo) {
    delete geoProps[key];
    if (edge) geoProps[key] = edge;
  }

  const db = await getDb();
  const workspaceId = auth.workspace.id;

  // S6/S8: identify requires an email or an external_id regardless of key type.
  if (value.event_key === 'identify' && !value.email && !value.external_id) {
    noteRejected('malformed');
    return corsJson(
      { errors: [{ field: 'email', message: 'identify events require a valid email or external_id' }] },
      400,
    );
  }

  // Email/external identity is secret-key-only, EXCEPT for the reserved
  // identify event (S6 — login capture happens client-side through the
  // snippet; S8 extends the same gate to external ids). Public key
  // otherwise: identity fields ignored when visitor_id exists; an
  // identity-only payload is a 400 like pre-S5.
  const identityAllowed = auth.keyType === 'secret' || value.event_key === 'identify';
  let email: string | undefined;
  let externalId: string | undefined;
  if (identityAllowed) {
    email = value.email;
    externalId = value.external_id;
  } else if (value.visitor_id === null) {
    noteRejected('malformed');
    return corsJson(
      { errors: [{ field: 'visitor_id', message: 'required for public-key ingest' }] },
      400,
    );
  }

  const receivedAt = new Date().toISOString();

  // S5 skew clamp: [now - 30d, now + 5min], aligned with the event_ids dedup
  // horizon so every replay the ledger considers legitimate keeps a truthful
  // timestamp. Clamped events keep the original client value + a flag in
  // properties (audit trail); reports window on received_at regardless.
  // Runs BEFORE stage resolution (S3): the session-lookback rule orders the
  // session's events by the same occurred_at that gets stored.
  let occurredAt = new Date(value.occurred_at).toISOString();
  {
    const nowMs = Date.now();
    const occurredMs = Date.parse(occurredAt);
    // CVL-921 S19 (owner, 15 Nov): nor before the site existed, less a day for the site's own day edge. Measured:
    // [removed when published: a note that named a real site or a private business detail]
    const siteMs = new Date(auth.workspace.created_at).getTime() - 86_400_000;
    const floorMs = Math.max(nowMs - OCCURRED_AT_MAX_BEHIND_MS, Number.isFinite(siteMs) ? siteMs : -Infinity);
    const ceilMs = nowMs + OCCURRED_AT_MAX_AHEAD_MS;
    if (occurredMs < floorMs || occurredMs > ceilMs) {
      const props = value.properties as Record<string, unknown>;
      props.occurred_at_original = value.occurred_at;
      props.occurred_at_clamped = true;
      occurredAt = new Date(Math.min(Math.max(occurredMs, floorMs), ceilMs)).toISOString();
    }
  }

  // Internal traffic: the workspace owner browsing their own tracked site
  // (valid session cookie for THIS workspace riding along on the ingest
  // request, or — Errors room Task 5, §9.4 — a device the owner marked as
  // theirs), or anyone on our own /try/<key> practice page (see
  // isPracticePageRequest), or on our own marketing site a visit that starts
  // signed in to Convertlyft (startsSignedInOnOurSite, CVL-763). Marked, never blocked; reports exclude it by
  // default.
  const isInternal =
    readSessionWorkspaceId(req) === workspaceId ||
    isPracticePageRequest(req) ||
    (await isMarkedDevice(db, workspaceId, value.device_mark, memo, batch)) ||
    (await startsSignedInOnOurSite(req, db, value, workspaceId, memo, batch));
  // Forms S1 (0351, packages/db/src/page-types/tag-forms.ts): a form the registry does not hold
  // yet joins form_purposes, named by the shared rules; the event keeps only its fingerprint
  // (form_sig) — before the stage, so the form's first event already finds its row. Best-effort: a failure here costs the form's name, never the event.
  if (value.properties && 'form_desc' in value.properties) {
    const { form_desc: rawDesc, ...rest } = value.properties as Record<string, unknown>;
    value.properties = rest;
    const desc = cleanFormDesc(rawDesc);
    if (desc && typeof rest.form_sig === 'string') {
      await flushQueued(db, batch);
      try {
        // CVL-462 (c3): on the shared pool, as tag_installed is. applySharedName reads and names forms ACROSS sites, which
        // the events lane's role (0545) must never reach; form_purposes stays out of its grants.
        await recordTagForm((await getSharedDb()).rawDriver(), workspaceId, rest.form_sig, desc);
      } catch (err) {
        console.error(`ingest forms: record failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // S3: rule-aware resolution (path patterns, session lookback, secret-key
  // gate) — forward-only; stored rows are never re-resolved.
  const stage = await db.resolveStage(workspaceId, value.event_key, {
    keyType: auth.keyType,
    properties: value.properties,
    occurredAt,
    candidateCache: memo.mappings,
    formCache: memo.forms,
    beforeEventsRead: batch ? () => flushQueued(db, batch) : undefined,
  });
  // No stage-model funnel is not the visitor's problem: the event is stored without one.
  const funnelId = await once(memo.funnel, workspaceId, () => db.findDefaultFunnelId(workspaceId));

  // S3 revenue promotion: purchase-mapped events with a valid amount (or
  // `value` alias) + ISO-4217 currency get properties.revenue; anything
  // invalid stores WITHOUT promotion (stage still counts, revenue hidden).
  if (stage?.stageKey === 'purchase') {
    promoteRevenue(value.properties as Record<string, unknown>);
  }

  let visitorRowId: string;
  if (value.event_key === 'identify' && (email || externalId)) {
    // Merge path: the anonymous row (found-or-created so there is something
    // to stitch) folds into the canonical identified row; the identify
    // event itself attaches to the canonical row. Email wins when both
    // identity fields are present.
    await flushQueued(db, batch); // S11: merges move stored rows; creates write
    batch?.visitors.clear();
    batch?.firstTouch.clear();
    if (value.visitor_id !== null) {
      const anonymousRowId = await db.findOrCreateVisitor(workspaceId, value.visitor_id);
      visitorRowId = email
        ? await db.mergeVisitor(workspaceId, anonymousRowId, email)
        : await db.mergeVisitorByExternalId(workspaceId, anonymousRowId, externalId!);
    } else {
      visitorRowId = email
        ? await db.findOrCreateVisitorByEmail(workspaceId, email)
        : await db.findOrCreateVisitorByExternalId(workspaceId, externalId!);
    }
  } else {
    const visitorKey = `${workspaceId}:${value.visitor_id}`;
    const knownAnonymous =
      value.visitor_id !== null
        ? (batch?.visitors.get(visitorKey) ?? await db.findVisitorByAnonymousId(workspaceId, value.visitor_id))
        : null;
    if (knownAnonymous) {
      visitorRowId = knownAnonymous;
      batch?.visitors.set(visitorKey, knownAnonymous);
    } else if (email) {
      await flushQueued(db, batch);
      visitorRowId = await db.findOrCreateVisitorByEmail(workspaceId, email);
    } else if (externalId) {
      await flushQueued(db, batch);
      visitorRowId = await db.findOrCreateVisitorByExternalId(workspaceId, externalId);
    } else {
      await flushQueued(db, batch);
      visitorRowId = await db.findOrCreateVisitor(workspaceId, value.visitor_id!);
    }
  }

  // S8: traits ride identify payloads only; capped (excess keys dropped,
  // remainder shallow-merged, latest wins per key). Best-effort.
  if (value.event_key === 'identify' && value.traits && Object.keys(value.traits).length > 0) {
    try {
      await db.applyVisitorTraits(visitorRowId, capTraits(value.traits));
    } catch (err) {
      // traits must never fail ingest
      noteSidePathFailed('traits', err);
    }
  }

  // S3: persist the tracker's first-touch snapshot on the visitor row,
  // write-once (only a visitor with no stored snapshot takes it). Visitor
  // row ids are resolved workspace-scoped above. Best-effort.
  // CVL-442 S3: on a pageview/identify whose snapshot the visitor now holds exactly, the event
  // stores no second copy and is flagged first_touch_from_visitor (0449); raw readers put it back from
  // the visitor (events-store.ts withFirstTouch). Nothing else in properties changes.
  let firstTouchFromVisitor = false;
  const ftIn = (value.properties as Record<string, unknown>).first_touch;
  if (ftIn && typeof ftIn === 'object' && !Array.isArray(ftIn)) {
    const ftKey = batch ? `${visitorRowId}\n${JSON.stringify(ftIn)}` : '';
    const ftKnown = batch?.firstTouch.get(ftKey);
    if (ftKnown === undefined) await flushQueued(db, batch); // S11: a write-once write
    try {
      const held = ftKnown ?? await db.setVisitorFirstTouch(visitorRowId, ftIn as Record<string, unknown>);
      batch?.firstTouch.set(ftKey, held);
      if (held && (FIRST_TOUCH_EVENT_KEYS as readonly string[]).includes(value.event_key)) {
        delete (value.properties as Record<string, unknown>).first_touch;
        firstTouchFromVisitor = true;
      }
    } catch (err) {
      // first-touch persistence must never fail ingest
      noteSidePathFailed('first_touch', err);
    }
  }

  // CVL-388 S5: an in-app browser without the "Mobi" token reads as a tablet: the tag's 'ios_webview'
  // (Instagram/Facebook on iOS) and an Android WebView ("; wv)" in the user agent). On a phone-sized
  // screen it is a phone. 0 B on the tag.
  {
    const p = value.properties as Record<string, unknown>;
    const inApp = p.browser === 'ios_webview' || /; wv\)/.test(req.headers.get('user-agent') || '');
    if (p.device_type === 'tablet' && inApp && typeof p.screen_w === 'number' && p.screen_w < 768) {
      p.device_type = 'mobile';
    }
  }

  // Attribution propagation: the tracker sends device_type/channel_type/UTM
  // on pageviews only, so sparse events (scroll, web_vitals, conversions...)
  // inherit the session's entry attribution (S1: entry_utm_* joins
  // entry_device/entry_channel). Written into properties like the country
  // enrichment above, so hot-column promotion picks them up unchanged.
  // The getSession lookup is workspace-scoped — a session_id from another
  // tenant resolves to nothing.
  const propsIn = value.properties as Record<string, unknown>;
  // The id, never the cookie value — before ANYTHING reads it: the attribution
  // lookup below, the event row and the session upsert must agree (S6).
  if (typeof propsIn.session_id === 'string') propsIn.session_id = bareSessionId(propsIn.session_id);
  // GRW-2: OUR sign-up conversion (signup-conversion.ts, secret key, properties.conversion 'signup')
  // JOINS the visit its browser has open and never OPENS one. The marketing and App tags share one
  // session cookie, so an id this workspace never saw would otherwise invent a converted visit no
  // person made. Unknown, or the lookup failed = stored without a visit. Only this event: a
  // customer's server purchase may arrive before the tag's first pageview and opens it as before.
  // CRO-1 #2 (security review of #2115): OUR sign-in return (signup-conversion.ts signinReturnEvent,
  // secret key) likewise: a returning user who signs in from /app carries the App tag's session id,
  // which this workspace never saw, and must not get a marketing visit of it. Ours only: its marker
  // AND our own workspace, so a customer's own `signin_returned` opens its visit as before.
  // CVL-879: OUR App's `signup_completed` (signup-event.js, our public key, producer cvl_app) likewise: it carries the
  // App tag's session id, and opened a visit of one event and no page. Ours only, as above. A forged one loses only
  // its own session id.
  const ownAppSignup = value.event_key === 'signup_completed' && propsIn.producer === 'cvl_app' && auth.workspace.public_key === DOGFOOD_PUBLIC_KEY;
  if (
    typeof propsIn.session_id === 'string' &&
    ((auth.keyType === 'secret' &&
      ((stage?.stageKey === 'purchase' && propsIn.conversion === 'signup')
        || (isOwnSigninReturn(value.event_key, propsIn) && auth.workspace.public_key === DOGFOOD_PUBLIC_KEY)))
      || ownAppSignup)
  ) {
    const key = `${workspaceId}:${propsIn.session_id}`;
    if (!memo.session.has(key)) {
      await flushQueued(db, batch);
      try {
        const found = await db.getSession(workspaceId, propsIn.session_id);
        if (found) memo.session.set(key, found); // the attribution lookup below reads it from here
        else delete propsIn.session_id;
      } catch (err) {
        delete propsIn.session_id;
        noteSidePathFailed('sessionize', err);
      }
    }
  }
  const sessionIdIn = typeof propsIn.session_id === 'string' ? propsIn.session_id : null;
  // CVL-340 S3 (Q5): the server labels the visit from the raw entry inputs the tag sends on every
  // event; an old tag's pageview is labelled from its own fields. The label's tag-era code replaces
  // whatever channel the browser computed (fbclid alone is no longer paid).
  const entryLabel = labelEntry(propsIn, value.event_key, (auth.workspace as { site_url?: string | null }).site_url ?? null);
  if (entryLabel) {
    if (!entryLabel.keepTag) propsIn.channel_type = toOldChannel(entryLabel.channel);
    propsIn.channel_detail = entryLabel.channel;
    if (entryLabel.platform) propsIn.platform = entryLabel.platform;
    for (const k of SESSION_UTM_KEYS) {
      const v = entryLabel.params[k];
      if (typeof propsIn[k] !== 'string' && v) propsIn[k] = v;
    }
  }
  delete propsIn.entry; // raw inputs are read here, never stored on the event
  const missingAttribution = () =>
    typeof propsIn.device_type !== 'string' ||
    typeof propsIn.channel_type !== 'string' ||
    SESSION_UTM_KEYS.some((k) => typeof propsIn[k] !== 'string');
  // Set when this session's attribution was inherited from the visitor's
  // prior non-direct session (see the else-branch below); passed to
  // upsertSession so sessions.entry_inherited records it.
  let attributionInherited = false;
  if (sessionIdIn && (entryLabel || missingAttribution())) {
    // S11: a session not in the memo may lead to the last-non-direct read of other sessions.
    if (!memo.session.has(`${workspaceId}:${sessionIdIn}`)) await flushQueued(db, batch);
    try {
      // A miss is never remembered: until this request's own upsert opens the
      // session, every event asks again, as before (another request may open it).
      // The memo is refreshed only by this request's session upserts (RETURNING): the entry
      // fields are write-once (COALESCE), so nothing else in the request can change them.
      const sessionKey = `${workspaceId}:${sessionIdIn}`;
      let entry = memo.session.get(sessionKey) ?? null;
      if (!entry) {
        entry = await db.getSession(workspaceId, sessionIdIn);
        if (entry) memo.session.set(sessionKey, entry);
      }
      if (entry) {
        if (typeof propsIn.device_type !== 'string' && entry.entry_device) propsIn.device_type = entry.entry_device;
        // An event's channel is its session's (carried) channel, latched at the session's first event.
        if (entry.entry_channel && (entryLabel || typeof propsIn.channel_type !== 'string')) propsIn.channel_type = entry.entry_channel;
        for (const k of SESSION_UTM_KEYS) {
          const entryValue = entry[`entry_${k}` as const];
          if (typeof propsIn[k] !== 'string' && entryValue) propsIn[k] = entryValue;
        }
      } else {
        // Last-non-direct inheritance (mig 0044). getSession returned null, so
        // this is the FIRST event of a new session. Safari ITP / in-app
        // browsers strip referrer + UTMs on return visits, which would count a
        // visitor acquired through an ad as "direct" forever after. When
        // nothing was observed — channel missing or literally 'direct', and no
        // UTM/click-id on the event — inherit the visitor's most recent
        // non-direct session entry (90-day window, GA4/Shopify parity).
        //
        // Observed and resolved are kept SEPARATE on purpose: channel_type
        // becomes the inherited value (so reports count the session under the
        // real channel) while channel_observed keeps what the client actually
        // reported, and attribution_inherited marks the resolution — a report
        // can always split direct into real-direct vs inherited. An observed
        // non-direct channel is NEVER overwritten.
        const observedChannel = typeof propsIn.channel_type === 'string' ? propsIn.channel_type : null;
        const nothingObserved =
          (observedChannel === null || observedChannel === 'direct') &&
          !SESSION_UTM_KEYS.some((k) => typeof propsIn[k] === 'string') &&
          extractEntryClickId(propsIn) === null;
        if (nothingObserved) {
          await flushSessions(db, memo); // it reads other sessions' stored entries
          const inherited = await db.getLastNonDirectSessionEntry(workspaceId, visitorRowId, sessionIdIn);
          if (inherited) {
            propsIn.channel_observed = observedChannel ?? 'direct';
            propsIn.channel_type = inherited.entry_channel;
            for (const k of SESSION_UTM_KEYS) {
              const entryValue = inherited[`entry_${k}` as const];
              if (typeof propsIn[k] !== 'string' && entryValue) propsIn[k] = entryValue;
            }
            if (inherited.entry_click_id && inherited.entry_click_id_kind) {
              propsIn[inherited.entry_click_id_kind] = inherited.entry_click_id;
            }
            propsIn.attribution_inherited = true;
            attributionInherited = true;
          }
        }
      }
    } catch (err) {
      // propagation is best-effort; never fail ingest over it
      noteSidePathFailed('attribution', err);
    }
  }

  // Errors room ingest v2 (docs/design/errors-room-2026-09-25.md §5.1, §6; Task 4). Every error
  // kind — exception, failed resource, failed request — is classified and fingerprinted BEFORE the
  // insert, so its fingerprint is stored on the event row, never re-derived at read time. An own
  // visit keeps it as 'own:<fp>' (Ruling R1) and never creates or counts an issue. Best-effort: a
  // failure here costs the grouping, never the event.
  let prepared: Awaited<ReturnType<typeof db.prepareErrorEvent>> = null;
  if (batch?.queue.length && errorFacts(value.event_key, value.properties)) await flushQueued(db, batch); // S11: its context reads pageviews
  try {
    prepared = await db.prepareErrorEvent(workspaceId, value.event_key, value.properties, auth.workspace.site_url ?? null);
  } catch (err) {
    console.error(`ingest errors: prepare failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // CVL-513(a): a failure of OUR tag, its assets or its endpoints (the classifier's rule 1, owner 'ours': rec.js,
  // heatmap.js, /api/replay/rec 5xx …) is not the site's error. It was filed as the customer's issue and set aside as
  // [removed when published: a note that named a real site or a private business detail]
  // us instead (platform_errors -> ops alerts -> CVA), one signal per error per window, and is never stored as the
  // site's event: not in its errors, its crash-free rate or its visits.
  if (prepared?.owner === 'ours') {
    signalTagError(prepared, workspaceId, value.properties, clientIp(req));
    return corsJson({ event_id: value.event_id }, 202);
  }
  // Task 5 (§9.4): an error on a preview or staging host is an own visit too — on the error path
  // only. `isInternal` is untouched by it, so no analytics number moves.
  const ownVisit = isInternal || prepared?.previewHost === true;

  const input: IngestEventInput = {
    workspaceId,
    funnelId,
    eventId: value.event_id,
    visitorRowId,
    eventKey: value.event_key,
    stageId: stage?.stageId ?? null,
    // Canonical UTC: report window comparisons are string comparisons, so
    // offset forms (+04:00) must never reach storage.
    occurredAt,
    receivedAt,
    properties: value.properties,
    isInternal,
    issueFingerprint: prepared ? `${ownVisit ? 'own:' : ''}${prepared.fingerprint}` : null,
    firstTouchFromVisitor,
  };

  const after = async (result: 'inserted' | 'duplicate'): Promise<void> => {
    if (result === 'inserted') {
      // Sessionize (docs/STORAGE.md slice 1). Best-effort: a session failure must
      // never fail ingestion. session_id comes from the tracker's properties.
      const props = value.properties as Record<string, unknown>;
      // Pricing spike (d), 2026-10-16: bot_filtered skips the UA check, so it never opens a session
      // (sessions are the visits meter; a forged one with a session_id would bill a bot's visit).
      const sessionId = value.event_key !== 'bot_filtered' && typeof props.session_id === 'string' ? props.session_id : null;
      if (sessionId) {
        const mechanism = props.mechanism as { handled?: boolean } | undefined;
        // CVL-1048 (owner Q114): a visit hit an error only through one the Errors room keeps. One it sets aside (a
        // browser's or the network's, isSetAside) marks neither flag. Unclassified (prepare failed) still counts.
        // (a): by the owner the room goes by: the stored issue's (storedOwnerSql: its merge target's, an own visit's
        // too), the classifier's only while the error has no issue (this request stores it below) or the read fails.
        let owner = prepared?.owner ?? null;
        if (value.event_key === 'exception' && prepared) {
          try {
            owner = (await db.storedIssueOwner(workspaceId, prepared.fingerprint)) ?? prepared.owner;
          } catch (err) {
            console.error(`ingest sessions: stored owner read failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const siteError = value.event_key === 'exception' && !(owner !== null && isSetAside(owner));
        let opened = false;
        try {
          const utm: Record<string, string> = {};
          for (const k of SESSION_UTM_KEYS) {
            if (typeof props[k] === 'string') utm[k] = props[k] as string;
          }
          // CVL-89: the tracker promotes the landing URL's click ids to pageview
          // properties; the first pair a session's events carry latches
          // write-once (same COALESCE pattern as the entry UTM above).
          const clickId = extractEntryClickId(props);
          const sessionKey = `${workspaceId}:${sessionId}`;
          const write: SessionWrite = {
            workspaceId,
            sessionId,
            visitorRowId,
            at: occurredAt,
            path: typeof props.path === 'string' ? props.path : null,
            engagedMs: typeof props.engaged_ms === 'number' ? props.engaged_ms : 0,
            channel: typeof props.channel_type === 'string' ? props.channel_type : null,
            // Q3: the REAL entry label (direct included) beside the carried entry_channel above.
            channelDetail: entryLabel?.channel ?? null,
            platform: entryLabel?.platform ?? null,
            referringDomain: entryLabel?.referring_domain || null,
            isVisit: eventMakesVisit(value.event_key, props),
            device: typeof props.device_type === 'string' ? props.device_type : null,
            // CVL-1057: the tag's coarse families; the store keeps a known family or 'other' (browserFamily / osFamily).
            browser: typeof props.browser === 'string' ? props.browser : null,
            os: typeof props.os === 'string' ? props.os : null,
            utm,
            clickId: clickId?.id ?? null,
            clickIdKind: clickId?.kind ?? null,
            inherited: attributionInherited,
            isInternal,
            converted: stage?.stageKey === 'purchase',
            crashed: siteError && mechanism?.handled === false,
            // QA-098 (0397): any non-internal exception the room keeps, handled or not — Recordings' "had an error" facet.
            hadException: siteError && !isInternal,
            // QA-122 (0407): a page view whose path has a "/" (every real path) — the "/" filter, with no row read.
            hadPageview: value.event_key === 'pageview' && !isInternal && typeof props.path === 'string' && props.path.includes('/'),
            // QA-122 (0407): the page view's path (as events_v2.path stores it) for session_paths; an empty one matches no term.
            pagePaths: value.event_key === 'pageview' && !isInternal && typeof props.path === 'string' && props.path ? [props.path] : [],
            // CVL-388 S6: the edge geo set above (never the payload's own), latched first non-null.
            country: typeof props.country === 'string' ? props.country : null,
            city: typeof props.city === 'string' ? props.city : null,
            // CVL-388 S5: _bs is the server's own score (recomputed above from the mask), never the client's.
            likelyBot: typeof props._bs === 'number' && props._bs >= LIKELY_BOT_SCORE,
          };
          const known = memo.session.get(sessionKey);
          if (known) {
            foldSessionWrite(memo, sessionKey, known, write); // B5: written once, by flushSessions
          } else {
            memo.session.delete(sessionKey); // a failed upsert leaves nothing stale behind
            let entry: SessionEntry;
            ({ created: opened, entry } = await db.upsertSession(write));
            memo.session.set(sessionKey, entry);
          }
        } catch (err) {
          noteSessionizeError(err);
        }
        // This workspace's FIRST real session is the dogfood funnel's Loyalty
        // (tag-installed.ts). Only a session that just opened, from outside the
        // team, pays the one probe. Never throws; no key sends nothing.
        if (opened && !isInternal) {
          try {
            await flushSessions(db, memo); // the probe reads other sessions' is_internal
            if (await isFirstRealSession(db.rawDriver(), workspaceId, sessionId)) {
              // [removed when published: a note that named a real site or a private business detail]
              // CVL-462 (c3): the owner's identity is a read across sites; it runs on the process's own pool, never as cvl_ingest.
              if ((await sendTagInstalled({ env: process.env, origin: appOrigin(), workspaceId, db: (await getSharedDb()).rawDriver() })) === 'failed') {
                captureSignalThrottled('web', 'ingest.tag_installed_failed', { lane: 'ingest' }, { warning: true });
              }
            }
          } catch (err) {
            console.error(`ingest tag_installed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }

      // The issue it names (all three kinds) — on EVENT time, which the room's timelines read.
      // CVL-507: not when the session is already the owner's (its cookie came on an earlier beacon; this exception was
      // a credential-less fetch): 0486 marks the event internal, and its issue must not be filed or reopened either.
      const sessionInternal = !!sessionId && memo.session.get(`${workspaceId}:${sessionId}`)?.is_internal === true;
      if (prepared && !ownVisit && !sessionInternal) {
        try {
          await db.upsertErrorIssue(workspaceId, prepared, typeof props.level === 'string' ? props.level : null, occurredAt, sessionId);
        } catch (err) {
          console.error(`ingest errors: issue upsert failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  };
  if (!batch) {
    await after(await db.insertEvent(input));
  } else {
    enqueue(batch, { input, after });
    if (!foldsOnly(memo, workspaceId, value.event_key, value.properties as Record<string, unknown>, !!prepared && !ownVisit)) {
      await flushQueued(db, batch);
    }
  }

  // Duplicate replays take the same 202 path — no second write.
  return corsJson({ event_id: value.event_id, ...(auth.keyType === 'secret' ? { stored: true } : {}) }, 202);
}
