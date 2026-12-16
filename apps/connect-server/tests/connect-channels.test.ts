import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import {
  bindConnection,
  disconnectConnection,
  listConnections,
  setConnectionAsset,
  setPendingDeletes,
  type PgDriver,
} from '../lib/connections-store.ts';
import {
  reconcileChannels,
  resetConnectDebounceForTesting,
  revokeChannel,
  pipedreamSlug,
  type ReconcileDeps,
} from '../lib/connect-channels.ts';
import type { PipedreamAccount, PipedreamClient } from '../lib/pipedream.ts';

// The reconciliation invariants, over a REAL migrated schema (pglite) with a
// fake Pipedream client and a fake asset enumerator: the outage guard, the
// ≤1-account invariant, park-and-retry deletes, the revoke stamp's
// delete-never-bind rule, and single-asset auto-selection.

function fakeClient(accounts: PipedreamAccount[], opts: { failList?: boolean; failDeletes?: string[] } = {}) {
  const deleted: string[] = [];
  const client: PipedreamClient = {
    async mintConnectToken() {
      throw new Error('not used here');
    },
    async listAccounts() {
      if (opts.failList) throw new Error('Pipedream accounts list responded 503');
      return accounts;
    },
    async deleteAccount(id) {
      deleted.push(id);
      return !(opts.failDeletes ?? []).includes(id);
    },
  };
  return { client, deleted };
}

const noAssets: ReconcileDeps['enumerate'] = async () => [];

function acct(id: string, slug: string, healthy = true): PipedreamAccount {
  return { id, app_slug: slug, healthy };
}

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('reconcile test', 'https://site.example')).workspace_id;
});

beforeEach(() => resetConnectDebounceForTesting());

const gscRow = async () =>
  (await listConnections(driver, ws, 'production')).find((r) => r.provider === 'google_search_console');

describe('reconcileChannels', () => {
  it('the outage guard: a failed accounts list transitions ZERO rows', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_keep');
    const { client } = fakeClient([], { failList: true });
    const result = await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    expect(result.stale).toBe(true);
    expect((await gscRow())?.status).toBe('connected');
    expect((await gscRow())?.pipedream_account_id).toBe('apn_keep');
  });

  it('binds the newest healthy account and deletes every other for the provider', async () => {
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    const accounts = [
      acct('apn_new', 'google_search_console'),
      acct('apn_old', 'google_search_console'),
      acct('apn_other_app', 'google_my_business'),
    ];
    const { client, deleted } = fakeClient(accounts);
    const result = await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    expect(result.stale).toBe(false);
    const row = await gscRow();
    expect(row?.status).toBe('connected');
    expect(row?.pipedream_account_id).toBe('apn_new');
    // account_ref IS the Pipedream account id on a brokered row.
    expect(row?.account_ref).toBe('apn_new');
    expect(row?.custody).toBe('pipedream');
    // The duplicate collapses; the other provider's account is untouched.
    expect(deleted).toEqual(['apn_old']);
  });

  it('auto-selects the asset only when the enumeration returns exactly one', async () => {
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    const { client } = fakeClient([acct('apn_one', 'google_search_console')]);
    const oneAsset: ReconcileDeps['enumerate'] = async () => [
      { id: 'https://site.example/', label: 'https://site.example/' },
    ];
    await reconcileChannels(driver, ws, 'production', { client, enumerate: oneAsset });
    expect((await gscRow())?.asset_ref).toBe('https://site.example/');

    // Several assets: connected, awaiting the owner's pick.
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    resetConnectDebounceForTesting();
    const { client: client2 } = fakeClient([acct('apn_two', 'google_search_console')]);
    const twoAssets: ReconcileDeps['enumerate'] = async () => [
      { id: 'sc-domain:site.example', label: 'sc-domain:site.example' },
      { id: 'https://site.example/', label: 'https://site.example/' },
    ];
    await reconcileChannels(driver, ws, 'production', { client: client2, enumerate: twoAssets });
    const row = await gscRow();
    expect(row?.status).toBe('connected');
    expect(row?.asset_ref).toBeNull();
  });

  it('a connected row whose bound account went UNHEALTHY degrades to needs_reauth', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_sick');
    const { client } = fakeClient([acct('apn_sick', 'google_search_console', false)]);
    await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    expect((await gscRow())?.status).toBe('needs_reauth');
  });

  it('a connected row whose account is MISSING from the list keeps its state', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_lag');
    const { client } = fakeClient([]);
    await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    expect((await gscRow())?.status).toBe('connected');
  });

  it('an unresolved revoke deletes matching accounts and NEVER binds them', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_revoked');
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    await setPendingDeletes(driver, ws, 'google_search_console', 'production', ['apn_revoked'], true);

    const { client, deleted } = fakeClient([acct('apn_revoked', 'google_search_console')]);
    await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    const row = await gscRow();
    expect(row?.status).toBe('disconnected');
    expect(deleted).toContain('apn_revoked');
    expect(row?.pipedream_account_id).toBeNull();
  });

  it('a failed delete parks, and the next pass retries it', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_a');
    // Two accounts for one provider: the loser is deleted, but the delete fails.
    const { client } = fakeClient(
      [acct('apn_a', 'google_search_console'), acct('apn_b', 'google_search_console')],
      { failDeletes: ['apn_b'] },
    );
    await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    expect((await gscRow())?.pending_delete_account_id).toBe('apn_b');

    // The retry confirms it and clears the column.
    resetConnectDebounceForTesting();
    const retry = fakeClient([acct('apn_a', 'google_search_console')]);
    await reconcileChannels(driver, ws, 'production', { client: retry.client, enumerate: noAssets });
    expect(retry.deleted).toContain('apn_b');
    expect((await gscRow())?.pending_delete_account_id).toBeNull();
  });

  it('a parked account is never re-bound, even when it is the only one left', async () => {
    await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_bound');
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    await setPendingDeletes(driver, ws, 'google_search_console', 'production', ['apn_parked'], false);

    const { client, deleted } = fakeClient([acct('apn_parked', 'google_search_console')]);
    await reconcileChannels(driver, ws, 'production', { client, enumerate: noAssets });
    const row = await gscRow();
    expect(row?.status).toBe('disconnected');
    expect(deleted).toContain('apn_parked');
  });
});

describe('revokeChannel', () => {
  it('flips the row first, deletes every account for the pair, answers complete', async () => {
    await bindConnection(driver, ws, 'google_business_profile', 'production', 'apn_gbp');
    const { client, deleted } = fakeClient([
      acct('apn_gbp', 'google_my_business'),
      acct('apn_stray', 'google_my_business'),
      acct('apn_unrelated', 'google_search_console'),
    ]);
    const outcome = await revokeChannel(driver, ws, 'google_business_profile', 'production', client);
    expect(outcome.revoke_incomplete).toBe(false);
    expect(deleted.sort()).toEqual(['apn_gbp', 'apn_stray']);
    const rows = await listConnections(driver, ws, 'production');
    const row = rows.find((r) => r.provider === 'google_business_profile');
    expect(row?.status).toBe('disconnected');
    expect(row?.pipedream_account_id).toBeNull();
  });

  it('an unreadable accounts list parks the known account and answers incomplete', async () => {
    await bindConnection(driver, ws, 'google_business_profile', 'production', 'apn_known');
    const { client } = fakeClient([], { failList: true });
    const outcome = await revokeChannel(driver, ws, 'google_business_profile', 'production', client);
    expect(outcome.revoke_incomplete).toBe(true);
    const rows = await listConnections(driver, ws, 'production');
    const row = rows.find((r) => r.provider === 'google_business_profile');
    expect(row?.status).toBe('disconnected');
    expect(row?.pending_delete_account_id).toBe('apn_known');
    expect(row?.revoke_requested_at).not.toBeNull();
  });
});

describe('pipedreamSlug', () => {
  it('maps our provider names to the vendor-owned app slugs', () => {
    expect(pipedreamSlug('google_search_console')).toBe('google_search_console');
    expect(pipedreamSlug('google_business_profile')).toBe('google_my_business');
  });
});

describe('CVL-551: the account\'s Search Console permission is kept with the property', () => {
  it('the picker keeps permissionLevel; auto-select stores it; a kept property without one gets it read once', async () => {
    const { listProviderAssets } = await import('../lib/connect-assets.ts');
    const { connectionAssetPermission } = await import('../lib/connections-store.ts');
    const transport = { send: async () => ({ siteEntry: [{ siteUrl: 'https://site.example/', permissionLevel: 'siteOwner' }, { siteUrl: 'sc-domain:x.example', permissionLevel: 'siteUnverifiedUser' }] }) };
    expect(await listProviderAssets('google_search_console', transport as never)).toEqual([
      { id: 'https://site.example/', label: 'https://site.example/', permission: 'siteOwner' },
      { id: 'sc-domain:x.example', label: 'sc-domain:x.example', permission: 'siteUnverifiedUser' },
    ]);

    // Auto-select at the flip to connected stores the permission beside asset_ref.
    await disconnectConnection(driver, ws, 'google_search_console', 'production');
    resetConnectDebounceForTesting();
    const { client } = fakeClient([acct('apn_perm', 'google_search_console')]);
    const one: ReconcileDeps['enumerate'] = async () => [{ id: 'https://site.example/', label: 'https://site.example/', permission: 'siteFullUser' }];
    await reconcileChannels(driver, ws, 'production', { client, enumerate: one });
    expect(await connectionAssetPermission(driver, ws, 'google_search_console', 'production')).toBe('siteFullUser');

    // A property picked before 0500 (no permission stored) gets it read once on the next pass; then never again.
    await driver.exec(`update connections set asset_permission = null where workspace_id = $1 and provider = 'google_search_console'`, [ws]);
    resetConnectDebounceForTesting();
    let calls = 0;
    const owner: ReconcileDeps['enumerate'] = async () => { calls += 1; return [{ id: 'https://site.example/', label: 'https://site.example/', permission: 'siteOwner' }]; };
    await reconcileChannels(driver, ws, 'production', { client, enumerate: owner });
    expect(await connectionAssetPermission(driver, ws, 'google_search_console', 'production')).toBe('siteOwner');
    expect((await gscRow())?.asset_ref).toBe('https://site.example/'); // the pick itself is kept
    resetConnectDebounceForTesting();
    await reconcileChannels(driver, ws, 'production', { client, enumerate: owner });
    expect(calls).toBe(1);

    // An enumeration that fails leaves it unknown (not verified) rather than failing the pass.
    await driver.exec(`update connections set asset_permission = null where workspace_id = $1 and provider = 'google_search_console'`, [ws]);
    resetConnectDebounceForTesting();
    await reconcileChannels(driver, ws, 'production', { client, enumerate: async () => { throw new Error('Google 503'); } });
    expect(await connectionAssetPermission(driver, ws, 'google_search_console', 'production')).toBeNull();
    expect((await gscRow())?.status).toBe('connected');
  });

  it('a permission counts only for the property it was read for: a switch whose write is lost reads as unknown', async () => {
    const { connectionAssetPermission, setConnectionAsset, setConnectionAssetPermission } = await import('../lib/connections-store.ts');
    const perm = () => connectionAssetPermission(driver, ws, 'google_search_console', 'production');
    await driver.exec(`update connections set status = 'connected' where workspace_id = $1 and provider = 'google_search_console'`, [ws]);
    expect(await setConnectionAsset(driver, ws, 'google_search_console', 'production', 'https://p.example/', 'P')).toBe(true);
    await setConnectionAssetPermission(driver, ws, 'google_search_console', 'production', 'https://p.example/', 'siteOwner');
    expect(await perm()).toBe('siteOwner');
    // Switch to Q; its permission write never lands (a pool timeout, or code from before 0500): Q is not P's owner.
    expect(await setConnectionAsset(driver, ws, 'google_search_console', 'production', 'https://q.example/', 'Q')).toBe(true);
    expect(await perm()).toBeNull();
    await setConnectionAssetPermission(driver, ws, 'google_search_console', 'production', 'https://q.example/', 'siteFullUser');
    expect(await perm()).toBe('siteFullUser');
    // A write for a property no longer picked (a slow pick of P landing after the switch) changes nothing: Q keeps its own.
    await setConnectionAssetPermission(driver, ws, 'google_search_console', 'production', 'https://p.example/', 'siteOwner');
    expect(await perm()).toBe('siteFullUser');
  });

  it('only a missing column (before 0500) is swallowed; any other failure of the write is thrown', async () => {
    const { setConnectionAssetPermission } = await import('../lib/connections-store.ts');
    const failing = (code: string) => ({ query: async () => { throw Object.assign(new Error(code), { code }); } });
    await expect(setConnectionAssetPermission(failing('42703') as never, ws, 'google_search_console', 'production', 'x', 'siteOwner')).resolves.toBeUndefined();
    await expect(setConnectionAssetPermission(failing('57014') as never, ws, 'google_search_console', 'production', 'x', 'siteOwner')).rejects.toThrow('57014');
  });
});
