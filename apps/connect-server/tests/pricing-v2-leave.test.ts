import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { attachBillingAccount, setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { runLifecycleSweep } from '../../../packages/db/src/lifecycle-email-sweep.ts';
import { setTransactionalEmailProviderForTesting, type TransactionalMessage } from '../../../packages/db/src/transactional-email.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';
import { AUTHZ_ENV, accountCookie, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PRICING V2 V8 — LEAVING IS EASY (owner decisions 2026-10-16, Q14; promises "Tracking never stops ·
 * No surprise bills · Everything on every plan · Leave any time").
 *
 *   1. paid → Stripe ends the subscription → Free (5k, every feature), tracking uninterrupted, once,
 *      audited; the email says so in plain words (switch on) and is unchanged with the switch off.
 *   2. Settings → close / reopen / delete everything: the billing account's own owner, a recent
 *      sign-in and a typed word; behind CVL_PRICING_V2 (off: 404, nothing changes).
 *   3. After "Delete everything" Stripe's own subscription.deleted for the erased site is
 *      acknowledged, never a 500 that Stripe retries for days.
 * The erase itself (12 months / next pass, runGdpr as the system actor) is
 * packages/db/tests/account-retention-0357.test.ts.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC });

let db: ConvertlyftDb;
let driver: PgDriver;
let base: string;
let server: Server;

const nowSec = () => Math.floor(Date.now() / 1000);
/** A principal whose cookie says they signed in just now (the H3 15-minute rule). */
const fresh = (p: Principal): Principal => ({ ...p, cookie: accountCookie(p.userId, p.email, { iat: nowSec() }) });

async function site(email: string, url: string) {
  const owner = await seedPrincipal(db, email);
  const ws = (await db.createWorkspace(url, `https://${url}`)).workspace_id;
  await grant(db, ws, owner, 'owner');
  await attachBillingAccount(driver as never, ws, owner.userId);
  return { owner, ws };
}

const send = (who: Principal | undefined, method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: as(who), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const accountRow = async (ws: string) =>
  (await driver.query<{ plan: string | null; plan_visits: number | null; closed_at: string | null; purge_after: string | null; delete_requested_at: string | null; ingest: string | null }>(
    `SELECT a.plan, a.plan_visits, a.closed_at::text, a.purge_after::text, a.delete_requested_at::text, w.ingest_disabled_at::text AS ingest
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1`, [ws]))[0]!;

function subscriptionDeleted(id: string, ws: string): string {
  return JSON.stringify({
    id, object: 'event', type: 'customer.subscription.deleted', livemode: false, created: nowSec(),
    data: { object: { id: 'sub_test_fixture', object: 'subscription', status: 'canceled', metadata: { workspace_id: ws } } },
  });
}
const deliver = (raw: string) => {
  const at = Date.now();
  return handleStripeWebhook({ store: driver, stripe: STRIPE, raw, signature: signStripePayload(raw, TEST_WHSEC, at), now: new Date(at) });
};

async function sweepMail(): Promise<TransactionalMessage[]> {
  const sent: TransactionalMessage[] = [];
  await runLifecycleSweep(driver as never, {
    origin: 'https://convertlyft.example',
    enforceQuotas: false,
    sendNotice: async () => ({ ok: true, id: 'n' }),
    sendTransactional: async (m) => {
      sent.push(m);
      return { ok: true, id: 't' };
    },
  });
  return sent;
}

/** Stripe, as the delete route meets it: DELETE /v1/subscriptions/:id (no proration — Stripe's default). */
const stripeCalls: string[] = [];
let stripeFails = false;
const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
  const u = String(input);
  stripeCalls.push(`${init?.method ?? 'GET'} ${u.replace('https://api.stripe.com', '')}`);
  if (stripeFails) return new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500 });
  return new Response(JSON.stringify({ id: u.split('/').pop(), status: 'canceled' }), { status: 200 });
}) as unknown as typeof fetch;
/** The transactional lane, captured. */
const mails: TransactionalMessage[] = [];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  setTransactionalEmailProviderForTesting({ send: async (m) => { mails.push(m); return { ok: true, id: 'mail' }; } });
  server = createConnectServer({
    env: { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC },
    store: driver,
    fetchImpl,
    paidPlansOpen: true,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  setTransactionalEmailProviderForTesting(null);
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('journey 1 — a paid plan that ends drops to Free, tracking uninterrupted', () => {
  it('Stripe ends the subscription: plan free, no step, the site still takes visits, one cancel marker', async () => {
    const { ws } = await site('paid@shopmail.co', 'paid.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    const out = await deliver(subscriptionDeleted('evt_v8_gone', ws));
    expect(out.body).toEqual({ ok: true, applied: 'cancel' });
    expect(await accountRow(ws)).toMatchObject({ plan: 'free', plan_visits: null, ingest: null, closed_at: null });
    expect((await deliver(subscriptionDeleted('evt_v8_gone', ws))).body).toEqual({ ok: true, duplicate: true });
    const markers = await driver.query<{ applied: string }>('SELECT applied FROM stripe_events WHERE event_id = $1', ['evt_v8_gone']);
    expect(markers).toEqual([{ applied: 'cancel' }]);
  });

  it('the email, switch on: "You are on Free now" — 5,000 visits, every feature, tracking never stops, nothing about credits', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { ws } = await site('mailon@shopmail.co', 'mailon.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 10_000);
    await deliver(subscriptionDeleted('evt_v8_mail_on', ws));
    const mail = (await sweepMail()).find((m) => m.idempotencyKey?.startsWith('lifecycle:evt_v8_mail_on:'));
    expect(mail?.subject).toBe('mailon.example: You are on Convertlyft Free now');
    expect(mail?.text).toContain('is on Free: 5,000 visits a month, with every feature.');
    expect(mail?.text).toContain('Tracking never stops, and your history is untouched. Nothing more is charged.');
    expect(mail?.text).toContain('Leave any time: close the account or delete everything in Settings.');
    expect(mail?.text).not.toMatch(/credit|paused/i);
  });

  it('no "You are on Free now" when the plan ended because the owner pressed "Delete everything"', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('deleting@shopmail.co', 'deleting.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 10_000);
    const acct = (await driver.query<{ id: string }>('SELECT billing_account_id::text AS id FROM workspaces WHERE id = $1', [ws]))[0]!.id;
    await driver.query('SELECT public.cvl_account_close($1::uuid, $2::uuid, $3)', [acct, owner.userId, 'delete_now']);
    await deliver(subscriptionDeleted('evt_v8_mail_deleting', ws));
    const mail = (await sweepMail()).find((m) => m.idempotencyKey?.startsWith('lifecycle:evt_v8_mail_deleting:'));
    expect(mail).toBeUndefined();
  });

  it('before 0357 is applied (no cvl_account_deleting) the email goes as today, and the sweep does not fail', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { ws } = await site('premig@shopmail.co', 'premig.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 10_000);
    await deliver(subscriptionDeleted('evt_v8_mail_premig', ws));
    await driver.exec('ALTER FUNCTION public.cvl_account_deleting(uuid) RENAME TO cvl_account_deleting_hidden');
    try {
      const mail = (await sweepMail()).find((m) => m.idempotencyKey?.startsWith('lifecycle:evt_v8_mail_premig:'));
      expect(mail?.subject).toBe('premig.example: You are on Convertlyft Free now');
    } finally {
      await driver.exec('ALTER FUNCTION public.cvl_account_deleting_hidden(uuid) RENAME TO cvl_account_deleting');
    }
  });

  it('the email, switch off: the v1 ending, without the credit sentence (CVL-448)', async () => {
    const { ws } = await site('mailoff@shopmail.co', 'mailoff.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 10_000);
    await deliver(subscriptionDeleted('evt_v8_mail_off', ws));
    const mail = (await sweepMail()).find((m) => m.idempotencyKey?.startsWith('lifecycle:evt_v8_mail_off:'));
    expect(mail?.subject).toBe('mailoff.example: Your Convertlyft paid plan has ended');
    // guard: CVL-448 (a) — the v1 ending named credits (a hidden cost meter); it says only that tracking keeps running.
    expect(mail?.text).toContain('Tracking keeps running');
    expect(mail?.text).not.toMatch(/credit/i);
  });
});

describe('journey 2 — Settings → Leave any time', () => {
  it('switch off: every door is 404 and nothing changes', async () => {
    const { owner, ws } = await site('off@shopmail.co', 'off.example');
    const me = fresh(owner);
    expect((await send(me, 'GET', `/connect/account?ws=${ws}`)).status).toBe(404);
    expect((await send(me, 'POST', '/connect/account/close', { ws, confirm: 'close' })).status).toBe(404);
    expect((await send(me, 'POST', '/connect/account/delete', { ws, confirm: 'delete' })).status).toBe(404);
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, purge_after: null, ingest: null });
  });

  it('who may: no sign-in 401, a member 403, a site owner who is not the account owner 403', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('who@shopmail.co', 'who.example');
    const member = await seedPrincipal(db, 'member@shopmail.co');
    await grant(db, ws, member, 'member');
    // The owner of another site on the same billing account: a site owner, not the account's.
    const coOwner = await seedPrincipal(db, 'coowner@shopmail.co');
    const ws2 = (await db.createWorkspace('who2.example', 'https://who2.example')).workspace_id;
    await grant(db, ws2, coOwner, 'owner');
    await driver.exec('UPDATE workspaces SET billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) WHERE id = $2', [ws, ws2]);
    expect((await send(undefined, 'POST', '/connect/account/delete', { ws, confirm: 'delete' })).status).toBe(401);
    expect((await send(fresh(member), 'POST', '/connect/account/delete', { ws, confirm: 'delete' })).status).toBe(403);
    const co = await send(fresh(coOwner), 'POST', '/connect/account/delete', { ws: ws2, confirm: 'delete' });
    expect(co.status).toBe(403);
    expect(await co.json()).toEqual({ error: 'not_account_owner' });
    expect((await send(fresh(owner), 'GET', `/connect/account?ws=${ws}`)).status).toBe(200);
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, purge_after: null });
  });

  it('the owner: needs a recent sign-in and the typed word', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('confirm@shopmail.co', 'confirm.example');
    const stale = await send(owner, 'POST', '/connect/account/close', { ws, confirm: 'close' });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ error: 'sign_in_again' });
    const old = { ...owner, cookie: accountCookie(owner.userId, owner.email, { iat: nowSec() - 16 * 60 }) };
    expect((await send(old, 'POST', '/connect/account/delete', { ws, confirm: 'delete' })).status).toBe(401);
    const unconfirmed = await send(fresh(owner), 'POST', '/connect/account/delete', { ws, confirm: 'yes' });
    expect(unconfirmed.status).toBe(400);
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, purge_after: null, delete_requested_at: null });
  });

  it('close → kept 12 months, sites stop taking visits; reopen → everything back', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('close@shopmail.co', 'close.example');
    const me = fresh(owner);
    const closed = await send(me, 'POST', '/connect/account/close', { ws, confirm: 'close' });
    expect(closed.status).toBe(200);
    const row = await accountRow(ws);
    expect(row.closed_at).not.toBeNull();
    expect(row.ingest).not.toBeNull();
    const [twelve] = await driver.query<{ ok: boolean }>(
      `SELECT purge_after = closed_at + interval '12 months' AS ok FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id WHERE w.id = $1`, [ws]);
    expect(twelve!.ok).toBe(true);
    const read = (await (await send(me, 'GET', `/connect/account?ws=${ws}`)).json()) as { account: Record<string, unknown> };
    expect(read.account).toMatchObject({ deleting: false, keep_months: 12, plan: 'free', close_refused: null, delete_refused: null });
    expect(read.account.closed_at).not.toBeNull();

    expect((await send(me, 'POST', '/connect/account/reopen', { ws })).status).toBe(200);
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, purge_after: null, ingest: null });
    expect((await send(me, 'POST', '/connect/account/reopen', { ws })).status).toBe(409);
  });

  it('a paid plan: close is refused until it is cancelled (to Free); delete everything is not', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('paidleave@shopmail.co', 'paidleave.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    const me = fresh(owner);
    const close = await send(me, 'POST', '/connect/account/close', { ws, confirm: 'close' });
    expect(close.status).toBe(409);
    expect(await close.json()).toEqual({ error: 'paid_plan_live' });
    expect((await accountRow(ws)).closed_at).toBeNull();

    // The Stripe subscription on file ends at the press (owner ruling: "Your plan ends now").
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_v8_live' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    stripeCalls.length = 0;
    const del = await send(me, 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({ ok: true, deleting: true, plan_ended: true, emailed: true });
    expect(stripeCalls).toEqual(['DELETE /v1/subscriptions/sub_v8_live']);
    const row = await accountRow(ws);
    expect(row.delete_requested_at).not.toBeNull();
    expect(row.ingest).not.toBeNull();
    const [grace] = await driver.query<{ ok: boolean }>(
      `SELECT purge_after = delete_requested_at + interval '72 hours' AS ok FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id WHERE w.id = $1`, [ws]);
    expect(grace!.ok).toBe(true);
    const again = await send(me, 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
    expect(await again.json()).toEqual({ error: 'already_deleting' });
  });

  it('delete: if Stripe cannot end the plan, nothing is recorded and nothing stops', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('stripedown@shopmail.co', 'stripedown.example');
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_v8_down' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    stripeFails = true;
    try {
      const res = await send(fresh(owner), 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ error: 'plan_not_ended' });
    } finally {
      stripeFails = false;
    }
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, delete_requested_at: null, ingest: null });
  });

  it('delete: 72 hours to cancel — the email goes out at once with the way back; Settings shows it; cancel keeps everything', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('grace@shopmail.co', 'grace.example');
    const me = fresh(owner);
    mails.length = 0;
    const del = await send(me, 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
    expect(await del.json()).toMatchObject({ ok: true, deleting: true, plan_ended: false, emailed: true });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe('grace@shopmail.co');
    expect(mails[0]!.subject).toMatch(/^Your Convertlyft account will be deleted on [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2}$/); // TZ-1: site clock, no suffix
    expect(mails[0]!.text).toContain('Your sites stopped recording just now.');
    expect(mails[0]!.text).toContain('You have 72 hours.');
    expect(mails[0]!.text).toContain(`/app/#/settings?ws=${ws}&section=leave`);
    expect(mails[0]!.text).not.toMatch(/credit/i);

    const read = (await (await send(me, 'GET', `/connect/account?ws=${ws}`)).json()) as { account: Record<string, unknown> };
    expect(read.account).toMatchObject({ deleting: true, can_cancel: true, grace_hours: 72 });

    const cancel = await send(me, 'POST', '/connect/account/reopen', { ws });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toEqual({ ok: true, cancelled_deletion: true });
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, purge_after: null, delete_requested_at: null, ingest: null });

    // Past the 72 hours it cannot be cancelled.
    await send(me, 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
    await driver.exec(`UPDATE billing_accounts SET delete_requested_at = delete_requested_at - interval '73 hours', closed_at = closed_at - interval '73 hours',
                              purge_after = purge_after - interval '73 hours' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const late = await send(me, 'POST', '/connect/account/reopen', { ws });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: 'deletion_not_cancellable' });
  });

  it('F3: an owner with an authenticator needs the second factor (aal2) to close, delete or cancel', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('twostep@shopmail.co', 'twostep.example');
    await driver.exec(`create table if not exists auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status text not null)`);
    await driver.exec(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [owner.userId]);
    const aal1 = { ...owner, cookie: accountCookie(owner.userId, owner.email, { iat: nowSec(), aal: 'aal1' }) };
    const aal2 = { ...owner, cookie: accountCookie(owner.userId, owner.email, { iat: nowSec(), aal: 'aal2' }) };
    const presses: Array<[string, Record<string, unknown>]> = [
      ['/connect/account/close', { ws, confirm: 'close' }],
      ['/connect/account/delete', { ws, confirm: 'delete' }],
      ['/connect/account/reopen', { ws }],
    ];
    for (const [path, body] of presses) {
      const res = await send(aal1, 'POST', path, body);
      expect(res.status, path).toBe(403);
      expect(await res.json()).toEqual({ error: 'mfa_required' });
    }
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, delete_requested_at: null });
    // Reading needs no second factor; the same press after it passes goes through.
    expect((await send(aal1, 'GET', `/connect/account?ws=${ws}`)).status).toBe(200);
    expect((await send(aal2, 'POST', '/connect/account/close', { ws, confirm: 'close' })).status).toBe(200);
    expect((await send(aal2, 'POST', '/connect/account/reopen', { ws })).status).toBe(200);
  });

  it('a Shopify-billed account is sent to Shopify, and nothing changes', async () => {
    vi.stubEnv('CVL_PRICING_V2', '1');
    const { owner, ws } = await site('shopleave@shopmail.co', 'shopleave.example');
    await driver.exec(`UPDATE billing_accounts SET billing_source = 'shopify' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const res = await send(fresh(owner), 'POST', '/connect/account/delete', { ws, confirm: 'delete' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'billed_by_shopify' });
    expect(await accountRow(ws)).toMatchObject({ closed_at: null, delete_requested_at: null });
  });
});

describe('journey 3 — after "Delete everything"', () => {
  it("Stripe's subscription.deleted for an erased site is acknowledged, not retried", async () => {
    const { ws } = await site('erased@shopmail.co', 'erased.example');
    await driver.exec('DELETE FROM workspaces WHERE id = $1', [ws]);
    const out = await deliver(subscriptionDeleted('evt_v8_erased', ws));
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true, ignored: 'customer.subscription.deleted', reason: 'workspace_erased' });
  });
});
