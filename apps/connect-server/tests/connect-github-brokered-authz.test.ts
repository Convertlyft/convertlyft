import { vi, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import {
  bindConnection,
  bindNativeConnection,
  setConnectionAsset,
  type PgDriver,
} from '../lib/connections-store.ts';
import { resetConnectDebounceForTesting } from '../lib/connect-channels.ts';
import { resetPipedreamTokenCacheForTesting } from '../lib/pipedream.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * S14 — GITHUB THROUGH PIPEDREAM, at the connect-server HTTP routes.
 *
 * The lane for everyone new (MVP-LAUNCH D14): the person consents at Pipedream,
 * picks ONE repository in our screen, and every GitHub call rides the Connect
 * proxy. The private GitHub App (native custody) is the owner's and is pinned by
 * `github-authz.test.ts`, untouched; the last describe here proves the two
 * lanes cannot take each other's row.
 *
 * NO GITHUB APP IS CONFIGURED IN THIS FILE'S ENV, on purpose. This lane must not
 * need one — a `github_app_not_configured` anywhere below is the failure.
 *
 * THE WITNESS IS THE UPSTREAM, as in the native suite: a refusal asserts that
 * not one request left this process, to Pipedream or through it.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const ENV = {
  ...AUTHZ_ENV,
  PIPEDREAM_CLIENT_ID: 'pd-github-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-github',
};

const GITHUB = 'https://api.github.com';
const SHELL = ['<!doctype html>', '<html>', '  <head>', '    <title>t</title>', '  </head>', '  <body></body>', '</html>', ''].join('\n');

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal;
let member: Principal;
let stranger: Principal;

/** Every outbound call, whoever it was for. */
let vendorCalls: string[] = [];
/** What reached GitHub THROUGH the proxy: method + path. */
let githubCalls: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
/** Pipedream's account list for this workspace. */
let accounts: Array<Record<string, unknown>> = [];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const repo = (full_name: string, push: boolean) => ({ full_name, permissions: { pull: true, push } });
/** Page 1 is FULL (100), so the second page is only seen by a caller that
 *  really paginates. `owner/readonly` is visible to the person and not pushable. */
const PAGE_1 = [
  repo('owner/alpha', true),
  repo('owner/readonly', false),
  ...Array.from({ length: 98 }, (_, i) => repo(`owner/filler-${i}`, false)),
];
const PAGE_2 = [repo('org/beta', true)];
/** What `/user/repos` answers, page by page. Reset before every test. */
let repoPages: Array<Array<ReturnType<typeof repo>>> = [PAGE_1, PAGE_2];

function github(method: string, url: string, rawBody: unknown): Response {
  const path = url.slice(GITHUB.length);
  const body = typeof rawBody === 'string' && rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
  githubCalls.push({ method, path, body });
  if (path.startsWith('/user/repos?')) {
    const page = new URL(url).searchParams.get('page');
    return reply(200, repoPages[Number(page) - 1] ?? []);
  }
  if (path === '/repos/owner/alpha') return reply(200, { default_branch: 'main' });
  if (path.startsWith('/repos/owner/alpha/contents/index.html') && method === 'GET') {
    return reply(200, { content: Buffer.from(SHELL, 'utf8').toString('base64'), sha: 'filesha' });
  }
  if (path.startsWith('/repos/owner/alpha/contents/') && method === 'PUT') return reply(201, {});
  if (path === '/repos/owner/alpha/git/ref/heads/main') return reply(200, { object: { sha: 'basesha' } });
  if (path === '/repos/owner/alpha/git/refs' && method === 'POST') return reply(201, {});
  if (path === '/repos/owner/alpha/pulls' && method === 'POST') {
    return reply(201, { html_url: 'https://github.com/owner/alpha/pull/1' });
  }
  return reply(404, { message: 'Not Found' });
}

/** Pipedream, and GitHub behind its proxy. Nothing else is reachable. */
const fetchImpl = (async (input: unknown, init?: RequestInit) => {
  const u = String(input);
  const method = (init?.method ?? 'GET').toUpperCase();
  vendorCalls.push(`${method} ${u}`);
  if (new URL(u).hostname !== 'api.pipedream.com') throw new Error(`left Pipedream: ${u}`);
  if (u.includes('/oauth/token')) return reply(200, { access_token: 'plat-tok', expires_in: 3600 });
  if (u.endsWith(`/connect/${ENV.PIPEDREAM_PROJECT_ID}/tokens`)) {
    return reply(200, {
      token: 'ct',
      connect_link_url: 'https://pipedream.com/_static/connect.html?token=ct',
      expires_at: '2026-09-20T17:00:00Z',
    });
  }
  if (u.includes('/accounts?external_user_id=')) return reply(200, { data: accounts });
  if (/\/accounts\/[^?]+$/.test(u) && method === 'DELETE') {
    accounts = accounts.filter((a) => !u.endsWith(`/${String(a.id)}`));
    return reply(200, {});
  }
  const proxied = /\/proxy\/([^?]+)/.exec(u);
  if (proxied) return github(method, Buffer.from(proxied[1]!, 'base64url').toString('utf8'), init?.body);
  throw new Error(`unexpected fetch: ${u}`);
}) as unknown as typeof fetch;

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

const githubRow = async () => {
  const [row] = await driver.query<Record<string, unknown>>(
    `select status, custody, account_ref, pipedream_account_id, asset_ref, asset_label,
            revoke_requested_at, pending_delete_account_id
       from connections where workspace_id = $1 and provider = 'github'`,
    [ws],
  );
  return row ?? null;
};

const GH_ACCOUNT = { id: 'apn_gh', healthy: true, created_at: '2026-09-20T00:00:00Z', app: { name_slug: 'github' } };

/** Consent done and seen by reconciliation; no repository picked yet. */
const connected = async () => {
  accounts = [GH_ACCOUNT];
  await bindConnection(driver, ws, 'github', 'production', 'apn_gh');
};
/** …and pointed at the one repository. */
const connectedAndPicked = async () => {
  await connected();
  await setConnectionAsset(driver, ws, 'github', 'production', 'owner/alpha', 'owner/alpha', 'apn_gh');
};

const witness = async () => ({ row: await githubRow(), vendorCalls: vendorCalls.length });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://site.example')).workspace_id;

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');

  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  resetConnectDebounceForTesting();
  resetPipedreamTokenCacheForTesting();
  await driver.exec('delete from connections where workspace_id = $1', [ws]);
  vendorCalls = [];
  githubCalls = [];
  accounts = [];
  repoPages = [PAGE_1, PAGE_2];
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
}

const MUTATING: MutatingRoute[] = [
  { name: 'POST /connect/github/link', setup: async () => {}, send: (h) => post('/connect/github/link', { ws }, h) },
  {
    name: 'POST /connect/github/asset',
    setup: connected,
    send: (h) => post('/connect/github/asset', { ws, asset_ref: 'owner/alpha' }, h),
  },
  {
    // THE ONE THAT WRITES TO SOMEBODY ELSE'S REPOSITORY.
    name: 'POST /connect/github/push',
    setup: connectedAndPicked,
    send: (h) => post('/connect/github/push', { ws }, h),
  },
  { name: 'POST /connect/github/revoke', setup: connectedAndPicked, send: (h) => post('/connect/github/revoke', { ws }, h) },
];

for (const route of MUTATING) {
  describe(`${route.name} — pipedream custody`, () => {
    it('refuses a NON-MEMBER with 403, writes nothing, calls nobody', async () => {
      await route.setup();
      const before = await witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await witness()).toEqual(before);
    });

    it('refuses a MEMBER with 403, writes nothing, calls nobody', async () => {
      await route.setup();
      const before = await witness();
      expect((await route.send(as(member))).status).toBe(403);
      expect(await witness()).toEqual(before);
    });

    it('refuses an unauthenticated caller with 401', async () => {
      await route.setup();
      const before = await witness();
      expect((await route.send(anonymous)).status).toBe(401);
      expect(await witness()).toEqual(before);
    });

    it('lets the OWNER through', async () => {
      await route.setup();
      expect((await route.send(as(owner))).status).toBe(200);
      expect(vendorCalls.length, 'the fixture never reached the broker, so the refusals prove nothing').toBeGreaterThan(0);
    });
  });
}

describe('connecting', () => {
  it('the link names the github app, is minted for THIS workspace, and writes no row', async () => {
    const res = await post('/connect/github/link', { ws }, as(owner));
    expect(res.status).toBe(200);
    expect(String(((await res.json()) as { url: string }).url)).toContain('app=github');
    expect(await githubRow()).toBeNull();
  });

  it('reconciliation binds the account Pipedream shows — and picks NO repository for the person', async () => {
    accounts = [GH_ACCOUNT];
    // EXACTLY ONE pushable repository: the case where the Google providers
    // auto-select. A repository is somewhere we write, so the person still picks.
    repoPages = [[repo('owner/alpha', true)]];
    const res = await get(`/connect/channels?ws=${ws}`, as(owner));
    expect(res.status).toBe(200);
    expect(await githubRow()).toMatchObject({
      status: 'connected',
      custody: 'pipedream',
      account_ref: 'apn_gh',
      asset_ref: null,
    });
    const body = (await res.json()) as { rows: Array<{ provider: string }> };
    expect(body.rows.map((r) => r.provider)).toContain('github');
  });

  it('the card’s status read says which custody the row is in', async () => {
    await connectedAndPicked();
    const body = (await (await get(`/connect/github/status?ws=${ws}`, as(member))).json()) as {
      row: Record<string, unknown>;
    };
    expect(body.row).toMatchObject({ custody: 'pipedream', status: 'connected', asset_ref: 'owner/alpha' });
    expect(JSON.stringify(body)).not.toContain('apn_gh');
  });
});

describe('picking the one repository', () => {
  beforeEach(connected);

  it('lists /user/repos — every page, the three affiliations, and only what the person can PUSH to', async () => {
    const res = await get(`/connect/github/asset?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: Array<{ id: string; label: string }> };
    expect(body.choices).toEqual([
      { id: 'owner/alpha', label: 'owner/alpha' },
      { id: 'org/beta', label: 'org/beta' },
    ]);
    const lists = githubCalls.filter((c) => c.path.startsWith('/user/repos'));
    expect(lists.map((c) => new URL(GITHUB + c.path).searchParams.get('page'))).toEqual(['1', '2']);
    for (const call of lists) {
      const q = new URL(GITHUB + call.path).searchParams;
      expect(q.get('affiliation')).toBe('owner,collaborator,organization_member');
      expect(q.get('per_page')).toBe('100');
    }
    expect(githubCalls.some((c) => c.path.includes('/installation/repositories'))).toBe(false);
  });

  it('stores a listed repository, in the column the native lane uses', async () => {
    const res = await post('/connect/github/asset', { ws, asset_ref: 'org/beta' }, as(owner));
    expect(res.status).toBe(200);
    expect(await githubRow()).toMatchObject({ asset_ref: 'org/beta', asset_label: 'org/beta', custody: 'pipedream' });
  });

  it('refuses a repository the person cannot push to, and one that is not theirs at all', async () => {
    expect((await post('/connect/github/asset', { ws, asset_ref: 'owner/readonly' }, as(owner))).status).toBe(400);
    expect((await post('/connect/github/asset', { ws, asset_ref: 'someone/elses' }, as(owner))).status).toBe(400);
    expect((await githubRow())?.asset_ref).toBeNull();
  });
});

describe('the pull request', () => {
  beforeEach(connectedAndPicked);

  it('opens ONE DRAFT on the chosen repository, through the proxy, with no GitHub App configured', async () => {
    const res = await post('/connect/github/push', { ws }, as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'opened', url: 'https://github.com/owner/alpha/pull/1' });
    const prs = githubCalls.filter((c) => c.method === 'POST' && c.path.endsWith('/pulls'));
    expect(prs).toHaveLength(1);
    expect(prs[0]!.body).toMatchObject({ draft: true, base: 'main' });
    for (const call of vendorCalls) expect(call).not.toContain('include_credentials');
  });

  it('a request NAMING ANOTHER REPOSITORY is refused, and nothing is sent anywhere', async () => {
    for (const path of ['/connect/github/push', '/connect/github/scan']) {
      vendorCalls = [];
      const res = await post(path, { ws, asset_ref: 'org/beta' }, as(owner));
      expect(res.status, path).toBe(409);
      expect(await res.json()).toEqual({ status: 'wrong_repository' });
      expect(vendorCalls, path).toEqual([]);
    }
    // Naming the chosen one is not a refusal — the rule is "only this one".
    expect((await post('/connect/github/push', { ws, asset_ref: 'owner/alpha' }, as(owner))).status).toBe(200);
  });

  it('no repository picked yet is needs_selection, and nothing reaches GitHub', async () => {
    await driver.exec(`update connections set asset_ref = null, asset_label = null where workspace_id = $1`, [ws]);
    const res = await post('/connect/github/push', { ws }, as(owner));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ status: 'needs_selection' });
    expect(githubCalls).toEqual([]);
  });
});

describe('disconnecting', () => {
  beforeEach(connectedAndPicked);

  it('deletes the account at Pipedream and clears the row — and hands back no App removal link', async () => {
    const res = await post('/connect/github/revoke', { ws }, as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoke_incomplete: false });
    expect(vendorCalls.some((c) => c.startsWith('DELETE ') && c.endsWith('/accounts/apn_gh'))).toBe(true);
    expect(await githubRow()).toMatchObject({ status: 'disconnected', account_ref: null, pipedream_account_id: null });
  });

  it('the reconcile that follows does not resurrect it', async () => {
    await post('/connect/github/revoke', { ws }, as(owner));
    resetConnectDebounceForTesting();
    await get(`/connect/channels?ws=${ws}`, as(owner));
    expect((await githubRow())?.status).toBe('disconnected');
  });
});

/**
 * THE TWO LANES SHARE ONE ROW KEY — (workspace, 'github', environment) — so the
 * thing to prove is that the new lane can never take the owner's installation.
 */
describe('a workspace on the native GitHub App is left alone', () => {
  beforeEach(async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '555');
    await setConnectionAsset(driver, ws, 'github', 'production', 'owner/alpha', 'owner/alpha', '555');
  });

  const nativeRow = { status: 'connected', custody: 'native', account_ref: '555', asset_ref: 'owner/alpha' };

  it('no Pipedream link is minted over a live installation', async () => {
    const res = await post('/connect/github/link', { ws }, as(owner));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'github_app_connected' });
    expect(vendorCalls).toEqual([]);
  });

  it('reconciliation never rebinds it, even when Pipedream holds a github account for the workspace', async () => {
    accounts = [GH_ACCOUNT];
    const res = await get(`/connect/channels?ws=${ws}`, as(owner));
    expect(await githubRow()).toMatchObject(nativeRow);
    // …and the brokered read does not hand out the installation id.
    expect(JSON.stringify(await res.json())).not.toContain('555');
  });
});
