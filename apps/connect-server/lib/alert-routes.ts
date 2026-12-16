/**
 * The Alerts page's writes, and its read-after-write.
 *
 *   GET  /connect/alerts   this workspace's rules and their recent checks
 *   POST /connect/alerts   enable · disable · dismiss · snooze · add
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason lib/board-routes.ts
 * and lib/funnel-routes.ts give: that service is read-only by construction (its
 * dispatcher never looks at `req.method`, it binds 127.0.0.1 with no auth at
 * all, and its header says so). These routes write rows in the production
 * database, so they carry a real check.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * WHY `/connect/...` AND NOT `/alerts` — the preview app calls this service
 * cross-origin in dev but SAME-ORIGIN in staging (`VITE_CONNECT_BASE=''`), and
 * staging/vercel.json only rewrites `/connect/:path*` to the wrapper. A path
 * outside that prefix is a 404 the moment it leaves a developer's machine.
 *
 * THE GET EXISTS BECAUSE THE READ IS CACHED. The page's normal read is
 * `/alerts` off the stats service, which caches for 30 seconds — correct there,
 * and wrong immediately after somebody presses a switch and looks straight back
 * at it. This route answers from the database with no cache, so the page can
 * re-read its own write.
 *
 * NOTHING HERE TOUCHES `alert_notifications`. That table's primary key is the
 * no-double-send contract, and it may only ever be written by the delivery step
 * that actually attempted a send. A button that could write a row there could
 * suppress a real alert.
 *
 * Same contract as the board and funnel handlers: `true` when it handled the
 * request, `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import {
  dismissAlertRule,
  listAlertRules,
  recentAlertChecks,
  setAlertEnabled,
  snoozeAlertRule,
  upsertAlertRule,
} from '../../../packages/db/src/alert-store.ts';
import {
  ALERT_CONDITIONS,
  isAlertConditionKey,
  isDeliverableChannel,
} from '../../../packages/db/src/alerts.ts';
import { ALERT_CHECK_RETENTION_DAYS } from '../../../packages/db/src/alert-store.ts';

export interface AlertRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Owner input we refused, with a sentence they can act on. Anything that is
 *  not one of these is ours and must not be reported as their mistake. */
class AlertInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const ruleId = (body: Record<string, unknown> | null): string | null => {
  const raw = body?.alert_id;
  return typeof raw === 'string' && UUID_RE.test(raw) ? raw : null;
};

/** A subject is a stage key, a path or a provider slug. Capped because it
 *  reaches a text column and a unique index. */
const MAX_SUBJECT = 300;

function readSubject(body: Record<string, unknown> | null): string {
  const raw = body?.subject;
  if (raw == null || raw === '') return '';
  if (typeof raw !== 'string' || raw.length > MAX_SUBJECT) {
    throw new AlertInputError('bad_subject', 'That is not something we can watch.');
  }
  return raw;
}

/** A window in days: a whole number, at least one, and inside a year. A rule
 *  that only fires after two years is a rule nobody will ever see fire. */
function readDays(value: unknown, fallback: number, field: string): number {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    throw new AlertInputError(`bad_${field}`, `${field.replace(/_/g, ' ')} has to be a whole number of days, from 1 to 365.`);
  }
  return n;
}

/**
 * The condition's own numbers, validated per condition.
 *
 * `traffic_outside` carries two independent nullable bounds. Both may not be
 * absent (there would be nothing to judge) and `lower` may not exceed `upper`
 * (nothing could ever sit inside the band, so it would fire every single day).
 * PostHog refuses exactly this at write time, in `Threshold.clean`, with
 * "Lower threshold must be less than upper threshold" — the evaluator ALSO
 * refuses it at read time and returns `bounds_inverted`, because a row can
 * reach the table by a route that is not this one.
 */
function readParams(conditionKey: string, body: Record<string, unknown> | null): Record<string, unknown> {
  const raw = body?.params;
  const given = raw != null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const bound = (name: 'lower' | 'upper'): number | null => {
    const v = given[name];
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      throw new AlertInputError('bad_threshold', 'A visit count has to be a whole number, zero or more.');
    }
    return n;
  };

  if (conditionKey === 'traffic_outside') {
    const lower = bound('lower');
    const upper = bound('upper');
    if (lower === null && upper === null) {
      throw new AlertInputError(
        'no_threshold',
        'This one needs a number to watch. Give it a floor, a ceiling, or both.',
      );
    }
    if (lower !== null && upper !== null && lower > upper) {
      throw new AlertInputError(
        'bounds_inverted',
        'The floor is above the ceiling, so no day could ever sit inside it. Swap the two numbers.',
      );
    }
    return { ...(lower === null ? {} : { lower }), ...(upper === null ? {} : { upper }) };
  }

  if (conditionKey === 'new_error') {
    const v = given.min_people;
    if (v == null || v === '') return {};
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) {
      throw new AlertInputError('bad_threshold', 'That has to be a whole number of people, one or more.');
    }
    return { min_people: n };
  }

  if (conditionKey === 'vitals_regression') {
    const v = given.metric;
    if (v == null || v === '') return {};
    if (v !== 'lcp' && v !== 'inp' && v !== 'cls') {
      throw new AlertInputError('bad_metric', 'That is not a speed measure we take.');
    }
    return { metric: v };
  }

  return {};
}

/** How far ahead a snooze may reach. Long enough for a holiday, short enough
 *  that "quiet until" cannot quietly become "off forever" — which is what an
 *  unbounded snooze turns into, and the difference matters because a disabled
 *  rule SAYS it is off and a snoozed one says it is still watching. */
const MAX_SNOOZE_DAYS = 90;

/**
 * A snooze is an INSTANT, not a flag.
 *
 * `null` wakes the rule immediately. Anything else must parse, must be in the
 * future — a snooze that has already expired is a no-op that looks to the
 * presser like it worked — and must be inside the cap.
 */
function readSnoozeUntil(body: Record<string, unknown> | null, now: string): string | null {
  const raw = body?.until;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AlertInputError('bad_snooze', 'We could not read that date.');
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) {
    throw new AlertInputError('bad_snooze', 'We could not read that date.');
  }
  const from = Date.parse(now);
  if (at <= from) {
    throw new AlertInputError('snooze_in_the_past', 'That time has already passed, so it would not quiet anything.');
  }
  if (at - from > MAX_SNOOZE_DAYS * 86_400_000) {
    throw new AlertInputError(
      'snooze_too_long',
      `The longest you can quiet an alert is ${MAX_SNOOZE_DAYS} days. To stop it for good, switch it off instead — the page then says it is off rather than still watching.`,
    );
  }
  return new Date(at).toISOString();
}

export async function handleAlertRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AlertRouteDeps,
): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';
  if (path !== '/connect/alerts') return false;

  const now = new Date().toISOString();

  if (method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A READ, so `member`.
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const since = new Date(Date.parse(now) - ALERT_CHECK_RETENTION_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    json(res, 200, {
      rules: await listAlertRules(store, ws),
      checks: await recentAlertChecks(store, ws, since),
    });
    return true;
  }

  if (method !== 'POST') return false;

  const body = await readJson(req);
  const ws = workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
  /**
   * ONE CHECK IN FRONT OF ALL FIVE ACTIONS, and `owner` for every one of them.
   *
   * The damage here is not really the row, it is the SILENCE: `disable` and
   * `snooze` stop a workspace being told its site broke and leave a page that
   * still looks normal, and `dismiss` writes a refusal row precisely so the
   * suggester never offers that alert again. None of the five is a read-only
   * person's to make.
   *
   * Placed before the action is read, so an unknown action and a forbidden one
   * are refused the same way.
   */
  const authz = await requireRole(req, ws, 'experiments');
  if (!authz.ok) return refuse(res, authz);
  const action = typeof body?.action === 'string' ? body.action : '';

  try {
    switch (action) {
      // Enabling a SUGGESTION promotes it to the owner's own and clears any
      // dismissal — that logic lives in the store, next to the index that makes
      // it idempotent, rather than being re-implemented per caller.
      case 'enable':
      case 'disable': {
        const id = ruleId(body);
        if (!id) return json(res, 400, { error: 'bad_alert' }), true;
        const ok = await setAlertEnabled(store, ws, id, action === 'enable', now);
        if (!ok) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, { rules: await listAlertRules(store, ws) }), true;
      }

      // Turning a suggestion down writes a row rather than deleting one, so the
      // suggester cannot offer it again tomorrow.
      case 'dismiss': {
        const id = ruleId(body);
        if (!id) return json(res, 400, { error: 'bad_alert' }), true;
        const ok = await dismissAlertRule(store, ws, id, now);
        if (!ok) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, { rules: await listAlertRules(store, ws) }), true;
      }

      case 'snooze': {
        const id = ruleId(body);
        if (!id) return json(res, 400, { error: 'bad_alert' }), true;
        const until = readSnoozeUntil(body, now);
        const ok = await snoozeAlertRule(store, ws, id, until, now);
        if (!ok) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, { rules: await listAlertRules(store, ws) }), true;
      }

      // The owner's own alert. `origin` is NOT taken from the client: a browser
      // may add a rule, and may not declare that WE suggested it.
      case 'add': {
        const conditionKey = typeof body?.condition_key === 'string' ? body.condition_key : '';
        if (!isAlertConditionKey(conditionKey)) {
          return json(res, 400, { error: 'unknown_condition' }), true;
        }
        const channel = typeof body?.channel === 'string' && body.channel !== '' ? body.channel : 'email';
        if (!isDeliverableChannel(channel)) {
          // Named rather than silently coerced to email: an owner who asked for
          // Slack should be told we cannot do it yet, not quietly given mail.
          return (
            json(res, 400, {
              error: 'unsupported_channel',
              reason: 'Email is the only way we can send an alert today.',
            }),
            true
          );
        }
        const subject = readSubject(body);
        // A condition with no subject of its own must not carry one, or two
        // rules that mean the same thing get two rows in the identity index.
        const wants = ALERT_CONDITIONS[conditionKey].subjectKind !== 'none';
        const id = await upsertAlertRule(
          store,
          ws,
          {
            conditionKey,
            subject: wants ? subject : '',
            params: readParams(conditionKey, body),
            channel,
            forDays: readDays(body?.for_days, 1, 'for_days'),
            throttleDays: readDays(body?.throttle_days, 7, 'throttle_days'),
          },
          now,
        );
        return json(res, 200, { alert_id: id, rules: await listAlertRules(store, ws) }), true;
      }

      default:
        return json(res, 404, { error: 'unknown_action' }), true;
    }
  } catch (error) {
    if (error instanceof AlertInputError) {
      return json(res, 400, { error: error.code, reason: error.message }), true;
    }
    throw error;
  }
}
