import { adminPool, AdminStoreUnavailable, audit, inTransaction } from './admin-store.mjs';

/**
 * CVL-444 S51 (0453): the runtime flags in the admin room. A list of every flag row (state, when it
 * last changed, by which role, and the admin behind the last admin flip), and one flip with its
 * admin_audit row (who, when, old -> new, why) in the same transaction: no audit row, no flip.
 * The readers (packages/db/src/runtime-flags.ts) see a flip within their cache window.
 */

let flagsModule = null;
/** The reader leaf: vendored in a deploy, read from packages/db in the repo. */
export async function flagsLib() {
  if (!flagsModule) {
    try {
      flagsModule = await import('../../vendor/db/runtime-flags.mjs');
    } catch {
      flagsModule = await import('../../../packages/db/src/runtime-flags.ts');
    }
  }
  return flagsModule;
}

/** The body of POST /api/admin/flags, checked. */
export async function readFlagRequest(body) {
  const { FLAG_NAME } = await flagsLib();
  if (!body || typeof body !== 'object') return { ok: false, error: 'bad_body' };
  if (body.confirm !== true) return { ok: false, error: 'confirm_required', field: 'confirm' };
  if (typeof body.name !== 'string' || !FLAG_NAME.test(body.name)) return { ok: false, error: 'bad_name', field: 'name' };
  if (typeof body.enabled !== 'boolean') return { ok: false, error: 'bad_enabled', field: 'enabled' };
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 1 || reason.length > 500) return { ok: false, error: 'reason_required', field: 'reason' };
  return { ok: true, name: body.name, enabled: body.enabled, reason };
}

/** Set one flag and write its audit row, in one transaction. */
export async function setFlagAudited({ name, enabled, reason }, ctx, meta = {}) {
  return inTransaction(async (q) => {
    // Claim the row first: on a never-written flag `for update` locks nothing, so two first flips would
    // both read "unset". The insert takes the name's key lock; a concurrent first flip waits on it, then
    // reads this one's committed state under `for update`. A rollback takes the claimed row with it.
    const { rows: [claimed] } = await q.query(
      'insert into runtime_flags (name) values ($1) on conflict (name) do nothing returning name', [name]);
    const old = claimed ? undefined
      : (await q.query('select enabled from runtime_flags where name = $1 for update', [name])).rows[0];
    if (old && old.enabled === enabled) return { ok: false, error: 'unchanged' };
    const auditId = await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.flag.set',
      targetType: 'runtime_flag', targetId: name, before: { enabled: old ? old.enabled : null }, after: { enabled },
      reason, ip: ctx.ip, userAgent: meta.userAgent ?? null,
    }, q);
    const { rows: [flag] } = await q.query(
      `insert into runtime_flags (name, enabled, changed_by, audit_id) values ($1, $2, current_user, $3)
       on conflict (name) do update set enabled = excluded.enabled, changed_by = excluded.changed_by, audit_id = excluded.audit_id
       returning name, enabled, changed_at, changed_by, audit_id`,
      [name, enabled, auditId],
    );
    console.log(`[cvl-flags] ${name}: ${old ? old.enabled : 'unset'} -> ${enabled} by ${ctx.session.email ?? ctx.session.actorId} (audit ${auditId})`);
    return { ok: true, flag };
  });
}

/** Every flag row, the most recently changed first, with the admin behind its last admin flip. */
export async function listFlags() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  const { rows } = await p.query(
    `select f.name, f.enabled, f.changed_at, f.changed_by, a.actor_email, a.reason
       from runtime_flags f left join admin_audit a on a.id = f.audit_id
      order by f.changed_at desc, f.name`);
  return rows;
}
