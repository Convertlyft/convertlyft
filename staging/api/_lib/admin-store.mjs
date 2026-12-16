import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { SUPABASE_SSL } from './supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)
import { refuseProdDbOutsideProduction } from './db.mjs';

/**
 * Every database statement the admin API runs (admin module A1, migration 0253).
 *
 * WHO IT CONNECTS AS. The `cvl_admin` role, through ADMIN_DATABASE_URL — never
 * the gate's `postgres` pool (decisions doc §7: "do not route /api/admin through
 * the postgres gate pool"). cvl_admin holds exactly the grants 0253 lists, so an
 * SQL mistake in an admin route cannot reach a table 0253 did not hand it.
 * No URL, no pool: every caller treats that as a refusal (fail closed).
 */

const POOL_KEY = '__cvlAdminPool__';
const g = globalThis;

/** Test seam: a pg-shaped pool ({ query, connect }) or null to restore. */
export function setAdminPoolForTesting(pool) {
  if (pool) g[POOL_KEY] = pool;
  else delete g[POOL_KEY];
}

export function adminPool() {
  if (!g[POOL_KEY]) {
    const url = process.env.ADMIN_DATABASE_URL;
    if (!url) return null;
    refuseProdDbOutsideProduction(url);
    g[POOL_KEY] = new pg.Pool({ connectionString: url, ssl: SUPABASE_SSL, connectionTimeoutMillis: 10_000, max: 1 });
    g[POOL_KEY].on('error', (error) => console.error('[cvl-admin-db] idle client failed:', error));
  }
  return g[POOL_KEY];
}

/** Thrown when there is no pool: the guard answers 503, never "allowed". */
export class AdminStoreUnavailable extends Error {}

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/** Run `fn(client)` in one transaction. */
export async function inTransaction(fn) {
  const client = await pool().connect();
  let broken;
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (error) {
    // A failed transaction may leave the connection mid-transaction (a client-side
    // query_timeout does not end it): destroy it, never hand it back to the pool.
    // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
    broken = error;
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release(broken);
  }
}

export const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');

// --- rate limit + refusals ----------------------------------------------------

/** One hit on `bucket` in this UTC minute; true when it went over `limit`. */
export async function rateLimitHit(bucket, limit) {
  const { rows } = await pool().query(
    `insert into admin_rate_limits (bucket, window_start, hits)
     values ($1, date_trunc('minute', now()), 1)
     on conflict (bucket, window_start) do update set hits = admin_rate_limits.hits + 1
     returning hits`,
    [bucket.slice(0, 200)],
  );
  const hits = rows[0]?.hits ?? Number.POSITIVE_INFINITY;
  // Old windows are worthless after the minute; one caller in fifty sweeps them.
  if (Math.random() < 0.02) {
    await pool().query(`delete from admin_rate_limits where window_start < now() - interval '1 hour'`).catch(() => {});
  }
  return { over: hits > limit, first: hits === limit + 1 };
}

/** A refusal A8 can alert on. Never throws: the refusal itself is already decided. */
export async function recordRefusal({ reason, path, ip, actorId = null }) {
  try {
    await pool().query('insert into admin_refusals (reason, path, ip, actor_id) values ($1, $2, $3, $4)', [
      String(reason).slice(0, 100), String(path ?? '').slice(0, 200), ip ?? null, actorId,
    ]);
  } catch (error) {
    console.error('[cvl-admin] refusal not recorded:', error?.message ?? error);
  }
}

// --- audit --------------------------------------------------------------------

/**
 * One admin_audit row. `q` is a transaction's client when the change it
 * describes is in the same transaction (fail closed: no row, no change), or
 * omitted to write on its own. Throws on failure — callers decide.
 */
export async function audit(entry, q = null) {
  const e = entry;
  const { rows } = await (q ?? pool()).query(
    `insert into admin_audit (actor_id, actor_email, action, target_type, target_id, on_behalf_of,
                              before, after, reason, outcome, related_id, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
    [
      e.actorId ?? null, e.actorEmail ?? null, e.action, e.targetType ?? null, e.targetId ?? null,
      e.onBehalfOf ?? null, e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after), e.reason ?? null, e.outcome ?? 'ok',
      e.relatedId ?? null, e.ip ?? null, e.userAgent ? String(e.userAgent).slice(0, 512) : null,
    ],
  );
  return rows[0].id;
}

// --- admins -------------------------------------------------------------------

/** The live admin_users row for a GoTrue user, or null. A system admin (0307) is never one: it cannot sign in. */
export async function findAdmin(userId) {
  const { rows } = await pool().query(
    'select user_id, email, role from admin_users where user_id = $1 and revoked_at is null and not is_system', [userId]);
  return rows[0] ?? null;
}

/**
 * THE ONE-SHOT BOOTSTRAP (R1 A). Writes the first super_admin row, and its audit
 * row in the same transaction, only while admin_users holds no person (0307's
 * system admin does not count: it would otherwise take the owner's first
 * sign-in away). The caller has already checked the confirmed Google sign-in
 * and the exact OWNER_EMAIL match;
 * this checks emptiness under an advisory lock so two sign-ins cannot both win.
 * Returns the admin row, or null when the table already had someone.
 */
export async function bootstrapAdmin({ userId, email, ip, userAgent }) {
  return inTransaction(async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext('cvl_admin_bootstrap'))`);
    const { rows } = await c.query(
      `insert into admin_users (user_id, email, role, created_by)
       select $1, $2, 'super_admin', null where not exists (select 1 from admin_users where not is_system)
       on conflict (user_id) do nothing
       returning user_id, email, role`,
      [userId, email],
    );
    if (rows.length === 0) return null;
    await audit({
      actorId: userId, actorEmail: email, action: 'admin.bootstrap', targetType: 'admin_user', targetId: userId,
      after: { role: 'super_admin' }, reason: 'first sign-in while admin_users was empty (OWNER_EMAIL)', ip, userAgent,
    }, c);
    return rows[0];
  });
}

// --- sessions -----------------------------------------------------------------

/** Absolute and idle limits. 8 h / 30 min, the security cross-check's figures
 *  (crosscheck_critic_security "Admin session cookie"). */
export const SESSION_ABSOLUTE_HOURS = 8;
export const SESSION_IDLE_MINUTES = 30;

/** A new session row; returns { id, token, csrf } — the two raw tokens go into
 *  cookies and only their hashes are stored. */
export async function createSession({ actorId, aal, sealed, ip, userAgent }, q = null) {
  const token = randomToken();
  const csrf = randomToken();
  const { rows } = await (q ?? pool()).query(
    `insert into admin_sessions (token_hash, csrf_hash, actor_id, aal, provider, gotrue_sealed, ip, user_agent,
                                 absolute_expires_at, idle_timeout)
     values ($1, $2, $3, $4, 'google', $5, $6, $7, now() + make_interval(hours => $8), make_interval(mins => $9))
     returning id`,
    [sha256(token), sha256(csrf), actorId, aal, sealed, ip ?? null, userAgent ? String(userAgent).slice(0, 512) : null,
      SESSION_ABSOLUTE_HOURS, SESSION_IDLE_MINUTES],
  );
  return { id: rows[0].id, token, csrf };
}

/**
 * The open session behind a cookie token, touched (idle clock reset), or null.
 * Revoked, past its absolute or idle expiry, or its admin revoked: null. No cache.
 */
export async function loadSession(token) {
  if (typeof token !== 'string' || token.length < 20) return null;
  const { rows } = await pool().query(
    `update admin_sessions s set last_seen_at = now()
       from admin_users u
      where s.token_hash = $1 and s.revoked_at is null
        and s.absolute_expires_at > now() and s.last_seen_at + s.idle_timeout > now()
        and u.user_id = s.actor_id and u.revoked_at is null
      returning s.id, s.actor_id, s.aal, s.step_up_at, s.csrf_hash, s.gotrue_sealed, u.email, u.role`,
    [sha256(token)],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id, actorId: r.actor_id, aal: r.aal, stepUpAt: r.step_up_at ? new Date(r.step_up_at) : null,
    csrfHash: r.csrf_hash, sealed: r.gotrue_sealed, email: r.email, role: r.role,
  };
}

export async function updateSessionTokens(sessionId, sealed) {
  await pool().query('update admin_sessions set gotrue_sealed = $2 where id = $1', [sessionId, sealed]);
}

/** After a TOTP verify: aal2, the step-up clock, the aal2 tokens. */
export async function markTotpVerified(sessionId, sealed, q = null) {
  await (q ?? pool()).query(
    `update admin_sessions set aal = 'aal2', step_up_at = now(), gotrue_sealed = $2 where id = $1`, [sessionId, sealed]);
}

export async function revokeSession(sessionId, reason) {
  await pool().query(
    `update admin_sessions set revoked_at = now(), revoked_reason = $2 where id = $1 and revoked_at is null`,
    [sessionId, reason]);
}

/**
 * A plain sign-out: this session ends, and this admin's open view-as and amend grants with it (CVL-462, review of
 * #1604). ONE statement (review of #1608): two queries could end the session and then fail on the grants, leaving the
 * very open view this exists to close with no session left to retry from. Grants carry no session, so all of them end.
 * ponytail: an admin holding two sessions at once loses the other's grants too; a session id on the grant is the
 * upgrade if that is ever real. MFA's session drop calls revokeSession alone: a failed second factor on a new session
 * must not close a view another session opened.
 */
export async function signOutSession(sessionId, actorId, reason) {
  await pool().query(
    `with v as (update view_as_grants set ended_at = now() where actor_id = $3 and ended_at is null),
          a as (update amend_grants set ended_at = now() where actor_id = $3 and ended_at is null)
     update admin_sessions set revoked_at = now(), revoked_reason = $2 where id = $1 and revoked_at is null`,
    [sessionId, reason, actorId]);
}

/**
 * "Sign out everywhere": every open session of this admin, and their open view-as and amend grants (a view-as
 * cookie is checked against its grant alone, so it would outlive the sessions). Returns how many sessions.
 */
export async function revokeAllSessions(actorId, reason) {
  const { rows } = await pool().query(
    `with v as (update view_as_grants set ended_at = now() where actor_id = $1 and ended_at is null),
          a as (update amend_grants set ended_at = now() where actor_id = $1 and ended_at is null)
     update admin_sessions set revoked_at = now(), revoked_reason = $2
      where actor_id = $1 and revoked_at is null returning id`, [actorId, reason]);
  return rows.length;
}

// --- pending money actions (step-up nonce) --------------------------------------

export async function insertPendingAction({ sessionId, actorId, action, payload, minutes }) {
  const nonce = randomToken();
  const { rows } = await pool().query(
    `insert into admin_pending_actions (nonce_hash, session_id, actor_id, action, payload, expires_at)
     values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6)) returning expires_at`,
    [sha256(nonce), sessionId, actorId, action, JSON.stringify(payload ?? {}), minutes]);
  return { nonce, expiresAt: new Date(rows[0].expires_at) };
}

/** Spend a nonce: this session, this action, unused, unexpired. One use, atomically. */
export async function consumePendingAction({ sessionId, nonce, action }) {
  const { rows } = await pool().query(
    `update admin_pending_actions set used_at = now()
      where nonce_hash = $1 and session_id = $2 and action = $3 and used_at is null and expires_at > now()
      returning payload`,
    [sha256(nonce), sessionId, action]);
  return rows[0] ? rows[0].payload : null;
}

// --- reads for the screens ------------------------------------------------------

/** §5: workspaces, billing accounts and people are counted separately. */
export async function overviewCounts() {
  const { rows } = await pool().query(
    `select (select count(id) from workspaces)::int as workspaces,
            (select count(id) from billing_accounts)::int as billing_accounts,
            (select count(*) from admin_private.auth_users())::int as people,
            now() as at`);
  return rows[0];
}

const AUDIT_COLUMNS = `id, at, actor_id, actor_email, action, target_type, target_id, on_behalf_of, reason, outcome, ip, redacted_at`;

/** A page of admin_audit, newest first, with the total. */
export async function listAudit({ limit, offset }) {
  const [page, total] = await Promise.all([
    pool().query(`select ${AUDIT_COLUMNS} from admin_audit order by at desc, id desc limit $1 offset $2`, [limit, offset]),
    pool().query('select count(*)::int as n from admin_audit'),
  ]);
  return { rows: page.rows, total: total.rows[0].n };
}

/** Every row, newest first, for the CSV (bounded: the table is append-only and small). */
export async function allAudit(max = 50000) {
  const { rows } = await pool().query(`select ${AUDIT_COLUMNS} from admin_audit order by at desc, id desc limit $1`, [max]);
  return rows;
}
