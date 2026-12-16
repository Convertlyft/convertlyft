import { vi, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { generateKeyPairSync } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import {
  bindNativeConnection,
  listConnections,
  setConnectionAsset,
  type PgDriver,
} from '../lib/connections-store.ts';
import { resetInstallationTokenCacheForTesting } from '../lib/connect-native.ts';
import { createInstallState } from '../lib/github-install.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the GITHUB family, the highest-consequence write in this service.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1 puts `POST /connect/github/push` at the
 * top of its table — "a commit + PR on the customer's repo" — and marks it
 * `🚨 NO CHECK`. Everything else in this rewrite is a row in our own database
 * that another row can correct. This one reaches into somebody else's
 * repository under our GitHub App's installation token and leaves a pull
 * request with our name on it. A missing check here is not a data leak, it is
 * us writing to a stranger's code on a stranger's say-so.
 *
 * SO THE WITNESS IS THE UPSTREAM, NOT THE DATABASE. Every refusal below asserts
 * `githubCalls === 0`: not one request left this process for api.github.com —
 * no installation token minted, no repository read, and therefore no pull
 * request attempted. That is strictly stronger than "no PR", and it is checked
 * that way because the mint is the FIRST thing `resolveTarget` does, so a
 * refusal that let anything through would show up here.
 *
 * AND THE GATE IS PROVEN IN BOTH DIRECTIONS. `mistakes.md` — "a gate never seen
 * to fail is decoration". The control at the bottom drives the owner's push all
 * the way through a fake GitHub that really does serve the file, the ref, the
 * branch and the pull request, so `POST /repos/.../pulls` genuinely happens for
 * an owner. The zeroes above it therefore mean the gate stopped it, not that
 * the fixture could never have got there.
 *
 * THE TWO ROUTES IN `lib/github-routes.ts` ARE GATED DIFFERENTLY FROM EACH
 * OTHER. The webhook is server-to-server: github.com holds no cookie, so its
 * gate is GitHub's HMAC over the raw body and nothing else. The install
 * CALLBACK is not server-to-server — GitHub sends the person's own browser back
 * to us with a top-level GET, which carries our SameSite=Lax `__Host-cvl_account`
 * cookie. So the callback requires that session, requires it to be the account
 * that started the install (the signed state names it), and re-checks the
 * `connections` right. Without that, a workspace owner could mint an install
 * link and send it to somebody else, whose installation would then bind to the
 * sender's workspace. The last describe blocks pin both halves.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

const ENV = {
  ...AUTHZ_ENV,
  CONNECT_STATE_SECRET: 'state-secret',
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
  CONVERTLYFT_GITHUB_APP_SLUG: 'convertlyft-test',
  CONVERTLYFT_GITHUB_CLIENT_ID: 'cid',
  CONVERTLYFT_GITHUB_CLIENT_SECRET: 'csecret',
  CONVERTLYFT_GITHUB_WEBHOOK_SECRET: 'whsec',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal;
let member: Principal;
let stranger: Principal;

/** Every request that left this process for api.github.com. */
let githubCalls: Array<{ method: string; url: string }> = [];
/** The subset that would create something in the customer's repository. */
const writeCalls = () =>
  githubCalls.filter(
    (c) =>
      (c.method === 'POST' && /\/git\/refs$/.test(c.url)) ||
      (c.method === 'PUT' && /\/contents\//.test(c.url)) ||
      (c.method === 'POST' && /\/pulls$/.test(c.url)),
  );
/** The one that opens the pull request. */
const prCalls = () => githubCalls.filter((c) => c.method === 'POST' && /\/pulls$/.test(c.url));

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
/**
 * MULTI-LINE ON PURPOSE. `planSnippetInstall` refuses a shell whose closing
 * `</head>` does not start its own line — it will not insert into the middle of
 * a line it cannot read. A one-line fixture makes the control below answer a
 * typed 409 `refused` and quietly proves nothing.
 */
const SHELL = [
  '<!doctype html>',
  '<html>',
  '  <head>',
  '    <title>t</title>',
  '  </head>',
  '  <body>',
  '    <p>hi</p>',
  '  </body>',
  '</html>',
  '',
].join('\n');

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
const notFound = () =>
  ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not found' }) as unknown as Response;

/**
 * A GitHub that actually completes a snippet-install pull request, so the
 * control at the bottom is a real one. Everything it serves is the minimum the
 * client asks for, in the order `push()` asks for it.
 */
const fetchImpl = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const method = (init?.method ?? 'GET').toUpperCase();
  githubCalls.push({ method, url });

  if (url.includes('/access_tokens')) {
    return ok({ token: 'tok', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
  }
  if (url.includes('/installation/repositories')) {
    return ok({ repositories: [{ full_name: 'owner/alpha' }, { full_name: 'owner/beta' }] });
  }
  // The repository record — `resolveTarget` needs its default branch.
  if (/\/repos\/owner\/alpha$/.test(url)) return ok({ default_branch: 'main' });
  // The one file the injector can write a tag into. Everything else is absent.
  if (url.includes('/contents/index.html') && method === 'GET') return ok({ content: b64(SHELL), sha: 'filesha' });
  if (url.includes('/contents/') && method === 'GET') return notFound();
  if (url.includes('/contents/') && method === 'PUT') return ok({ commit: { sha: 'c1' } }, 201);
  // The branch does not exist yet; the base ref does.
  if (/\/git\/ref\/heads\/convertlyft/.test(url)) return notFound();
  if (/\/git\/ref\/heads\/main$/.test(url)) return ok({ object: { sha: 'basesha' } });
  if (/\/git\/refs$/.test(url) && method === 'POST') return ok({ ref: 'refs/heads/x' }, 201);
  if (/\/pulls$/.test(url) && method === 'POST') {
    return ok({ html_url: 'https://github.com/owner/alpha/pull/1' }, 201);
  }
  if (/\/git\/trees\//.test(url)) return ok({ tree: [], truncated: false });
  if (/\/pulls\?/.test(url)) return ok([]);
  // The install callback's ownership proof: the OAuth code exchange, and the
  // installations the person in the browser can see.
  if (url.includes('/login/oauth/access_token')) return ok({ access_token: 'u2s' });
  if (url.includes('/user/installations')) return ok({ installations: [{ id: 555 }] });
  return notFound();
}) as unknown as typeof fetch;

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

/** The connection row, which is what a revoke and an asset pick actually move. */
const connectionRow = async () => {
  const rows = await listConnections(driver, ws, 'production');
  const row = rows.find((r) => r.provider === 'github');
  return row ? { status: row.status, asset_ref: row.asset_ref, account_ref: row.account_ref } : null;
};

/** Connected AND pointed at a repository — what push and scan need. */
const connectAndPick = async () => {
  await bindNativeConnection(driver, ws, 'github', 'production', '555');
  await setConnectionAsset(driver, ws, 'github', 'production', 'owner/alpha', 'owner/alpha', '555');
};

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
  resetInstallationTokenCacheForTesting();
  await driver.exec('delete from connections');
  githubCalls = [];
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
  /**
   * What the OWNER's success answers. Not always 200: `push` on a repository
   * whose shell the fake serves opens a PR and answers 200, while `scan` on an
   * empty tree answers 200 with no PRs. Where a route's honest owner outcome is
   * a typed 409 it is named here rather than papered over — the case under test
   * is that the ROLE GATE let them through, and a 409 proves that as well as a
   * 200 does while a 403 would not.
   */
  ok?: number;
}

/** What a refusal must leave alone: the row, and the customer's repository. */
const githubState = async () => ({
  row: await connectionRow(),
  githubCalls: githubCalls.length,
  repoWrites: writeCalls().length,
  pullRequests: prCalls().length,
});

const MUTATING: MutatingRoute[] = [
  {
    name: 'POST /connect/github/install',
    setup: async () => {},
    send: (headers) => post('/connect/github/install', { ws }, headers),
    witness: githubState,
  },
  {
    name: 'POST /connect/github/asset',
    setup: async () => {
      await bindNativeConnection(driver, ws, 'github', 'production', '555');
    },
    send: (headers) => post('/connect/github/asset', { ws, asset_ref: 'owner/alpha' }, headers),
    witness: githubState,
  },
  {
    // THE ONE THAT WRITES TO SOMEBODY ELSE'S REPOSITORY.
    name: 'POST /connect/github/push',
    setup: connectAndPick,
    send: (headers) => post('/connect/github/push', { ws }, headers),
    witness: githubState,
  },
  {
    name: 'POST /connect/github/scan',
    setup: connectAndPick,
    send: (headers) => post('/connect/github/scan', { ws }, headers),
    witness: githubState,
  },
  {
    name: 'POST /connect/github/revoke',
    setup: async () => {
      await bindNativeConnection(driver, ws, 'github', 'production', '555');
    },
    send: (headers) => post('/connect/github/revoke', { ws }, headers),
    witness: githubState,
  },
];

for (const route of MUTATING) {
  describe(route.name, () => {
    it('refuses a NON-MEMBER with 403, and nothing reaches GitHub', async () => {
      await route.setup();
      githubCalls = [];
      const before = await route.witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
      expect(githubCalls.length, 'a refused caller reached api.github.com').toBe(0);
    });

    it('refuses a MEMBER with 403, and nothing reaches GitHub', async () => {
      await route.setup();
      githubCalls = [];
      const before = await route.witness();
      expect((await route.send(as(member))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
      expect(githubCalls.length, 'a read-only member reached api.github.com').toBe(0);
    });

    it('lets the OWNER through', async () => {
      await route.setup();
      githubCalls = [];
      expect((await route.send(as(owner))).status).toBe(route.ok ?? 200);
    });

    it('refuses the shared secret alone with 401 — a token is not an identity', async () => {
      await route.setup();
      githubCalls = [];
      const before = await route.witness();
      expect((await route.send(as())).status).toBe(401);
      expect(await route.witness()).toEqual(before);
      expect(githubCalls.length, 'a caller with no identity reached api.github.com').toBe(0);
    });

    it('still refuses an unauthenticated caller with 401', async () => {
      await route.setup();
      githubCalls = [];
      expect((await route.send(anonymous)).status).toBe(401);
      expect(githubCalls.length).toBe(0);
    });
  });
}

/**
 * THE PULL REQUEST, SAID ON ITS OWN AND PROVEN BOTH WAYS.
 *
 * A refusal that still opened a PR would satisfy every status assertion above.
 * These four run the same request through the four principals and count the
 * `POST /repos/owner/alpha/pulls` calls that actually left the process.
 */
describe('POST /connect/github/push — whether a pull request was attempted', () => {
  beforeEach(connectAndPick);

  const push = (headers: Record<string, string>) => post('/connect/github/push', { ws }, headers);

  it('a NON-MEMBER opens no pull request', async () => {
    expect((await push(as(stranger))).status).toBe(403);
    expect(prCalls(), 'a non-member opened a PR on the customer repository').toEqual([]);
    expect(writeCalls()).toEqual([]);
  });

  it('a MEMBER opens no pull request', async () => {
    expect((await push(as(member))).status).toBe(403);
    expect(prCalls(), 'a read-only member opened a PR on the customer repository').toEqual([]);
    expect(writeCalls()).toEqual([]);
  });

  it('the shared secret with no cookie opens no pull request', async () => {
    expect((await push(as())).status).toBe(401);
    expect(prCalls(), 'a caller with no identity opened a PR').toEqual([]);
    expect(writeCalls()).toEqual([]);
  });

  it('THE CONTROL — the owner DOES open one, so the three zeroes above are the gate', async () => {
    const res = await push(as(owner));
    // The body is in the failure message on purpose: when this control breaks it
    // is almost always the FAKE that stopped short, and the route's typed 409
    // says exactly where.
    const body = await res.text();
    expect(res.status, body).toBe(200);
    expect(JSON.parse(body) as { status: string; url: string }).toMatchObject({
      status: 'opened',
      url: 'https://github.com/owner/alpha/pull/1',
    });
    expect(prCalls().length, 'the fixture never reaches a PR, so this suite proves nothing').toBe(1);
  });
});

/** Reads are a MEMBER right, as in the board family. */
describe('GET /connect/github/status — a read', () => {
  beforeEach(connectAndPick);

  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/github/status?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/github/status?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/github/status?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/github/status?ws=${ws}`, as())).status).toBe(401);
  });
});

describe('GET /connect/github/asset — a read, and it costs an upstream call', () => {
  beforeEach(connectAndPick);

  it('refuses a NON-MEMBER with 403, and never mints an installation token', async () => {
    githubCalls = [];
    expect((await get(`/connect/github/asset?ws=${ws}`, as(stranger))).status).toBe(403);
    expect(githubCalls.length).toBe(0);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/github/asset?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/github/asset?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    githubCalls = [];
    expect((await get(`/connect/github/asset?ws=${ws}`, as())).status).toBe(401);
    expect(githubCalls.length).toBe(0);
  });
});

/**
 * THE WEBHOOK, PINNED AS STILL OUTSIDE THE ROLE GATE.
 *
 * GitHub's server has no `__Host-cvl_account` cookie and never will, so gating it
 * must break a committed test, not the integration. (The callback used to be
 * pinned here as open with no cookie — that was the cross-account bind.)
 */
describe('the webhook is still above the gate', () => {
  it('the webhook answers its OWN refusal (a bad HMAC), not the role gate', async () => {
    const res = await fetch(`${base}/connect/github/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'installation' },
      body: JSON.stringify({ action: 'deleted' }),
    });
    expect(res.status, 'the GitHub webhook was put behind a cookie it cannot present').not.toBe(403);
    // Its own gate is the signature, and an absent one is a 401 from
    // `github-webhook.ts` — the same status the role gate uses, so the body is
    // what tells the two apart.
    expect(JSON.stringify(await res.json())).not.toMatch(/authentication required|not a member/);
  });
});

/**
 * THE INSTALL CALLBACK BINDS ONLY FOR THE PERSON WHO STARTED THE INSTALL.
 *
 * The attack this pins shut: an owner of workspace A mints an install link (the
 * signed state names A) and sends the github.com URL to somebody else. They
 * install and authorise on GitHub, GitHub returns THEIR browser to our
 * callback, their OAuth code really does hold the installation — and the
 * callback used to bind it to A, after which A's owner could list the victim's
 * repositories and open pull requests on them. The ownership check proved the
 * browser held the installation; nothing proved the browser was A's owner.
 *
 * The browser callback is a top-level navigation to our origin, so it carries
 * the SameSite=Lax `__Host-cvl_account` cookie. Every refusal here is a redirect with
 * a reason (a person is looking at it), and none of them binds a row.
 */
describe('GET /connect/github/callback — bound to the initiating account', () => {
  const callback = (state: string, headers: Record<string, string>, installationId = '555') =>
    fetch(
      `${base}/connect/github/callback?installation_id=${installationId}&code=ok&state=${encodeURIComponent(state)}`,
      { redirect: 'manual', headers },
    );
  const location = (res: Response) => res.headers.get('location') ?? '';

  it('answers a redirect, not 401 — a person is looking at it', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=1&state=nope`, { redirect: 'manual' });
    expect(res.status).toBe(302);
  });

  it('refuses a callback with NO session, and binds nothing', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await callback(state, anonymous);
    expect(res.status).toBe(302);
    expect(location(res)).toContain('github=error&reason=signed_out');
    expect(await connectionRow()).toBeNull();
    expect(githubCalls.length, 'a signed-out callback spent the OAuth code').toBe(0);
  });

  it('refuses a DIFFERENT signed-in account than the one that started the install — the attack', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await callback(state, as(stranger));
    expect(res.status).toBe(302);
    expect(location(res)).toContain('github=error&reason=wrong_account');
    expect(await connectionRow()).toBeNull();
  });

  it('refuses an account without the connections right on the workspace', async () => {
    const state = createInstallState(ws, member.userId, Date.now(), ENV)!;
    const res = await callback(state, as(member));
    expect(location(res)).toContain('github=error&reason=forbidden');
    expect(await connectionRow()).toBeNull();
  });

  it('refuses an installation already bound to a workspace the caller is not a member of', async () => {
    const other = (await db.createWorkspace('someone else', 'https://other.example')).workspace_id;
    await bindNativeConnection(driver, other, 'github', 'production', '555');
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await callback(state, as(owner));
    expect(location(res)).toContain('github=error&reason=already_bound');
    expect(await connectionRow()).toBeNull();
  });

  it("allows an installation already bound to ANOTHER of the caller's own workspaces", async () => {
    const mine = (await db.createWorkspace('my second site', 'https://two.example')).workspace_id;
    await grant(db, mine, owner, 'owner');
    await bindNativeConnection(driver, mine, 'github', 'production', '555');
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await callback(state, as(owner));
    expect(location(res)).toContain('github=connected');
    expect((await connectionRow())?.account_ref).toBe('555');
  });

  it('THE CONTROL — the account that started it, signed in, binds the installation', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await callback(state, as(owner));
    expect(res.status).toBe(302);
    expect(location(res)).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
    expect(await connectionRow()).toMatchObject({ status: 'connected', account_ref: '555' });
  });
});
