import { audit, inTransaction } from './admin-store.mjs';
import { isoDate } from './admin-tiles.mjs';

/**
 * The admin writes A5 adds (decisions doc §1.2 "Tag a person … per-workspace treat as
 * customer override: click, audited"; §5 fixed costs, owner-entered and audited; R13
 * proposal decisions). Each one changes its row and writes its admin_audit row in ONE
 * transaction (0253: fail closed — no audit row, no change), with before and after.
 *
 * Input is validated here, at the boundary: a bad field is a `BadInput` the route
 * answers 400 with, naming the field.
 */

export class BadInput extends Error {
  constructor(field) {
    super(`bad ${field}`);
    this.field = field;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TAG_KINDS = ['internal', 'external', 'test', 'partner'];
export const CADENCES = ['month', 'year', 'one_off'];

export function uuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new BadInput(field);
  return value.toLowerCase();
}

/** Optional free text, trimmed, at most `max` characters; '' is null. */
export function text(value, field, { max = 500, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new BadInput(field);
    return null;
  }
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) throw new BadInput(field);
  return value.trim();
}

function date(value, field) {
  const d = isoDate(value);
  if (!d) throw new BadInput(field);
  return d;
}

/** A positive money amount with at most two decimals, as a string for numeric(12,2). */
export function amount(value, field = 'amount') {
  const s = typeof value === 'number' ? String(value) : value;
  if (typeof s !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(s) || Number(s) <= 0) throw new BadInput(field);
  return s;
}

const who = (ctx) => ({ actorId: ctx.session.actorId, actorEmail: ctx.session.email, ip: ctx.ip, userAgent: ctx.userAgent ?? null });

/** Tag a person (R18), or clear the tag (kind null). Before/after in the audit row. */
export async function setAccountTag(ctx, body) {
  const userId = uuid(body?.userId, 'userId');
  const kind = body?.kind === null ? null : body?.kind;
  if (kind !== null && !TAG_KINDS.includes(kind)) throw new BadInput('kind');
  const reason = text(body?.reason, 'reason');
  return inTransaction(async (c) => {
    const { rows: [before] } = await c.query(
      'select kind, set_by, set_at, reason from admin_account_tags where user_id = $1 for update', [userId]);
    if (kind === null) {
      await c.query('delete from admin_account_tags where user_id = $1', [userId]);
    } else {
      await c.query(
        `insert into admin_account_tags (user_id, kind, set_by, set_at, reason) values ($1, $2, $3, now(), $4)
         on conflict (user_id) do update set kind = excluded.kind, set_by = excluded.set_by, set_at = now(), reason = excluded.reason`,
        [userId, kind, ctx.session.actorId, reason]);
    }
    const { rows: [internal] } = await c.query('select public.is_internal_account($1) x', [userId]);
    await audit({
      ...who(ctx), action: kind === null ? 'admin.person.tag_clear' : 'admin.person.tag', targetType: 'user', targetId: userId,
      before: before ? { kind: before.kind } : { kind: null }, after: { kind, internal: internal.x }, reason,
    }, c);
    return { userId, kind, internal: internal.x };
  });
}

/** Per-workspace "treat as customer" (R18): true counts it as a customer whatever its owner's tag. */
export async function setWorkspaceOverride(ctx, body) {
  const workspaceId = uuid(body?.workspaceId, 'workspaceId');
  if (typeof body?.treatAsCustomer !== 'boolean') throw new BadInput('treatAsCustomer');
  const reason = text(body?.reason, 'reason');
  return inTransaction(async (c) => {
    const { rows: [known] } = await c.query(
      `select 1 from admin_entity_registry where kind = 'workspace' and entity_id = $1`, [workspaceId]);
    if (!known) throw new BadInput('workspaceId');
    const { rows: [before] } = await c.query(
      'select treat_as_customer from admin_workspace_overrides where workspace_id = $1 for update', [workspaceId]);
    await c.query(
      `insert into admin_workspace_overrides (workspace_id, treat_as_customer, set_by, set_at, reason) values ($1, $2, $3, now(), $4)
       on conflict (workspace_id) do update set treat_as_customer = excluded.treat_as_customer, set_by = excluded.set_by,
         set_at = now(), reason = excluded.reason`,
      [workspaceId, body.treatAsCustomer, ctx.session.actorId, reason]);
    await audit({
      ...who(ctx), action: 'admin.workspace.treat_as_customer', targetType: 'workspace', targetId: workspaceId,
      before: { treatAsCustomer: before?.treat_as_customer ?? null }, after: { treatAsCustomer: body.treatAsCustomer }, reason,
    }, c);
    return { workspaceId, treatAsCustomer: body.treatAsCustomer };
  });
}

/** One owner-entered fixed cost (R22). Engineering seeds nothing. */
export async function addFixedCost(ctx, body) {
  const row = {
    vendor: text(body?.vendor, 'vendor', { max: 80, required: true }),
    description: text(body?.description, 'description', { max: 300 }),
    amount: amount(body?.amount),
    currency: typeof body?.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null,
    cadence: CADENCES.includes(body?.cadence) ? body.cadence : null,
    effectiveFrom: date(body?.effectiveFrom, 'effectiveFrom'),
  };
  if (!row.currency) throw new BadInput('currency');
  if (!row.cadence) throw new BadInput('cadence');
  return inTransaction(async (c) => {
    const { rows: [made] } = await c.query(
      `insert into admin_fixed_costs (vendor, description, amount, currency, cadence, effective_from, entered_by)
       values ($1, $2, $3::numeric, $4, $5, $6::date, $7) returning id`,
      [row.vendor, row.description, row.amount, row.currency, row.cadence, row.effectiveFrom, ctx.session.actorId]);
    await audit({ ...who(ctx), action: 'admin.fixed_cost.add', targetType: 'fixed_cost', targetId: made.id, after: row }, c);
    return { id: made.id, ...row };
  });
}

/** End a fixed cost on a date (rows are never deleted). */
export async function endFixedCost(ctx, body) {
  const id = uuid(body?.id, 'id');
  const effectiveTo = date(body?.effectiveTo, 'effectiveTo');
  return inTransaction(async (c) => {
    const { rows: [before] } = await c.query(
      `select effective_from::text effective_from, effective_to::text effective_to from admin_fixed_costs where id = $1 for update`, [id]);
    if (!before) throw new BadInput('id');
    if (effectiveTo < before.effective_from) throw new BadInput('effectiveTo');
    await c.query('update admin_fixed_costs set effective_to = $2::date where id = $1', [id, effectiveTo]);
    await audit({ ...who(ctx), action: 'admin.fixed_cost.end', targetType: 'fixed_cost', targetId: id,
      before: { effectiveTo: before.effective_to }, after: { effectiveTo } }, c);
    return { id, effectiveTo };
  });
}

/** The date paid plans opened: month 12 of the paying-customers trigger counts from it. */
export async function setPaidPlansOpenedOn(ctx, body) {
  const value = date(body?.date, 'date');
  const reason = text(body?.reason, 'reason');
  return inTransaction(async (c) => {
    const { rows: [before] } = await c.query(`select value from admin_settings where key = 'paid_plans_opened_on' for update`);
    await c.query(
      `insert into admin_settings (key, value, set_by, set_at, reason) values ('paid_plans_opened_on', $1, $2, now(), $3)
       on conflict (key) do update set value = excluded.value, set_by = excluded.set_by, set_at = now(), reason = excluded.reason`,
      [value, ctx.session.actorId, reason]);
    await audit({ ...who(ctx), action: 'admin.setting.paid_plans_opened_on', targetType: 'setting', targetId: 'paid_plans_opened_on',
      before: { value: before?.value ?? null }, after: { value }, reason }, c);
    return { key: 'paid_plans_opened_on', value };
  });
}

// ── refund / dispute proposals (R13 A) ───────────────────────────────────────
//
// Dismiss: a reason, recorded. Confirm is a money action (decisions §1.2 "Credit
// grant / clawback: tick + reason, dry-run first"; §2 step-up): Preview runs the A2
// clawback (admin-credits.mjs → packages/db/src/credit-admin.ts) inside BEGIN …
// ROLLBACK and parks the exact request behind a one-time nonce; Confirm, after a fresh
// TOTP, posts that clawback, marks the proposal confirmed and writes the audit row in
// ONE transaction. A plan downgrade is not run here — no admin plan-change action is
// on this build (A3/A7) — and the result says so.

export const PROPOSAL_ACTION = 'money_proposal.confirm';
export const NO_PLAN_CHANGE = 'Plan not changed: there is no admin plan-change action on this build yet (A3/A7).';

async function openProposal(c, id, lock = false) {
  const { rows: [row] } = await c.query(
    `select id, kind, prefill, billing_account_id, status from admin_money_proposals where id = $1${lock ? ' for update' : ''}`, [id]);
  return row && row.status === 'open' ? row : null;
}

/** What Confirm would claw back: the owner's figure if given, else the webhook's prefill; null when nothing. */
function clawbackInput(row, body, reason) {
  if (!row.billing_account_id || row.kind === 'review') return null;
  const asked = body?.credits === undefined || body?.credits === null || body?.credits === '' ? null : Number(body.credits);
  if (asked !== null && (!Number.isSafeInteger(asked) || asked <= 0)) throw new BadInput('credits');
  const credits = asked ?? Number(row.prefill?.clawback_credits ?? 0);
  if (!(credits > 0)) return null;
  return { billingAccountId: row.billing_account_id, grantId: null, credits, reason, allowNegative: false };
}

export async function dismissProposal(ctx, body) {
  const id = uuid(body?.id, 'id');
  const reason = text(body?.reason, 'reason', { max: 1000, required: true });
  return inTransaction(async (c) => {
    const row = await openProposal(c, id, true);
    if (!row) return { ok: false, error: 'not_open' };
    await c.query(
      `update admin_money_proposals set status = 'dismissed', decided_by = $2, decided_at = now(), decision_reason = $3 where id = $1`,
      [id, ctx.session.actorId, reason]);
    await audit({ ...who(ctx), action: 'admin.money_proposal.dismiss', targetType: 'money_proposal', targetId: id,
      before: { status: 'open' }, after: { status: 'dismissed', kind: row.kind }, reason }, c);
    return { ok: true, id, status: 'dismissed' };
  });
}

/** Preview: the clawback dry run (when there is one) and a nonce for Confirm. */
export async function previewProposal(ctx, body, { runCreditAction, clientStore, holdPendingAction }) {
  const id = uuid(body?.id, 'id');
  const reason = text(body?.reason, 'reason', { max: 500, required: true });
  const out = await inTransaction(async (c) => {
    const row = await openProposal(c, id);
    if (!row) return { ok: false, error: 'not_open' };
    const input = clawbackInput(row, body, reason);
    let preview = null;
    if (input) {
      preview = await runCreditAction(clientStore(c), { kind: 'clawback', input },
        { actorUserId: ctx.session.actorId, dryRun: true });
      if (!preview.ok) return { ok: false, error: preview.reason };
    }
    return { ok: true, row, input, preview };
  });
  if (!out.ok) return out;
  const held = await holdPendingAction(ctx, { action: PROPOSAL_ACTION, payload: { id, reason, input: out.input } });
  return { ok: true, id, preview: out.preview, planChange: out.row.kind === 'downgrade' ? NO_PLAN_CHANGE : null,
    nonce: held.nonce, expiresAt: held.expiresAt.toISOString() };
}

/** Confirm: step-up fresh, nonce spent, clawback + proposal + audit in one transaction. */
export async function confirmProposal(ctx, body, { runCreditAction, clientStore, takePendingAction }) {
  const taken = await takePendingAction({ method: 'POST' }, ctx, { nonce: body?.nonce, action: PROPOSAL_ACTION });
  if (!taken.ok) return { ok: false, error: taken.error, status: taken.status };
  const { id, reason, input } = taken.payload;
  try {
    return await inTransaction(async (c) => {
      const row = await openProposal(c, id, true);
      if (!row) return { ok: false, error: 'not_open' };
      let ledger = { ledger: 'not_run', why: 'Nothing to claw back on this proposal.' };
      if (input) {
        const done = await runCreditAction(clientStore(c), { kind: 'clawback', input },
          { actorUserId: ctx.session.actorId, dryRun: false });
        if (!done.ok) throw Object.assign(new Error(done.reason), { refusal: done.reason });
        ledger = { ledger: 'clawback_posted', entry: done.entry, before: done.before, after: done.after };
      }
      const result = { ...ledger, ...(row.kind === 'downgrade' ? { planChange: NO_PLAN_CHANGE } : {}) };
      await c.query(
        `update admin_money_proposals set status = 'confirmed', decided_by = $2, decided_at = now(), decision_reason = $3,
           decision_result = $4::jsonb where id = $1`, [id, ctx.session.actorId, reason, JSON.stringify(result)]);
      await audit({ ...who(ctx), action: 'admin.money_proposal.confirm', targetType: 'money_proposal', targetId: id,
        before: { status: 'open' }, after: { status: 'confirmed', kind: row.kind, result }, reason }, c);
      return { ok: true, id, status: 'confirmed', result };
    });
  } catch (error) {
    if (error?.refusal) return { ok: false, error: error.refusal };
    throw error;
  }
}
