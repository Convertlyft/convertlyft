import { vi, beforeEach, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { generateKeyPairSync } from 'node:crypto';
import {
  APP_WORDS,
  GITHUB_NOTES,
  PUSH_WORDS,
  STATUS_WORDS,
  githubAccessTool,
  type GithubAccessPayload,
} from '../lib/ask-github.ts';
import { localAskTools } from '../lib/ask-local.ts';
import { resetInstallationTokenCacheForTesting } from '../lib/connect-native.ts';
import type { ConnectionRow, PgDriver } from '../lib/connections-store.ts';
import type { ToolContext } from '../../mcp-server/lib/registry.ts';

/**
 * `cvl_github_access` (DESIGN.md D6): the row decides what it can, the mint
 * and the repository probe decide the rest, and the payload never carries
 * the token, the repository's name or the installation id.
 */

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_APP_SLUG: 'convertlyft-test',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString(
    'base64',
  ),
};

const TOKEN = 'ghs_SECRET_TOKEN_VALUE';
const INSTALLATION = 'inst-777';
const REPO = 'acme/storefront';

function row(over: Partial<ConnectionRow> = {}): ConnectionRow {
  return {
    id: 'r1',
    provider: 'github',
    pipedream_account_id: null,
    custody: 'native',
    account_ref: INSTALLATION,
    environment: 'production',
    asset_ref: REPO,
    asset_label: REPO,
    status: 'connected',
    connected_at: null,
    last_ok_at: null,
    pending_delete_account_id: null,
    revoke_requested_at: null,
    ...over,
  };
}

function fakeDb(rows: ConnectionRow[]): PgDriver {
  return {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (sql.includes('FROM connections')) return rows.filter((r) => r.environment === params[1]) as T[];
      return [] as T[];
    },
    async exec(): Promise<void> {},
    async transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
      return fn(this);
    },
  };
}

/** A GitHub that answers the mint and the repository probe with the given
 *  statuses, and records every URL it was asked for. */
function github(mint: number, repo = 200) {
  const urls: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    headers.push((init?.headers ?? {}) as Record<string, string>);
    const status = url.includes('/access_tokens') ? mint : repo;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () =>
        url.includes('/access_tokens')
          ? { token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() }
          : { default_branch: 'main' },
      text: async () => `status ${status}`,
    };
  }) as unknown as typeof fetch;
  return { fetchImpl, urls, headers };
}

const ctx = (db: PgDriver): ToolContext =>
  ({
    workspaceId: 'ws-1',
    scopes: [],
    principal: { kind: 'ask', name: 'Ask' },
    credential: 'ask:owner',
    db,
    scopedWorkspaceId: 'ws-1',
  }) as unknown as ToolContext;

const runWith = (rows: ConnectionRow[], env: Record<string, string>, fetchImpl: typeof fetch) =>
  githubAccessTool(env, fetchImpl).run(ctx(fakeDb(rows)), {}) as Promise<GithubAccessPayload>;

beforeEach(() => resetInstallationTokenCacheForTesting());

describe('cvl_github_access', () => {
  it('is what ask-local registers, under the allowlisted name, as a read', () => {
    const tools = localAskTools(ENV, fetch);
    // THE SEAM CARRIES VERBS TOO SINCE 2026-08-31 (ask-actions.ts), so this
    // pins the READING rather than the length of the list. What it still
    // asserts is the part that matters: this one is a `read` holding no scope.
    const github = tools.find((t) => t.name === 'cvl_github_access');
    expect(github, 'ask-local no longer registers the GitHub check').toBeDefined();
    expect(github?.class).toBe('read');
    expect(github?.scopes).toEqual([]);
  });

  it('answers not installed when there is no github row, and calls GitHub for nothing', async () => {
    const gh = github(200);
    const out = await runWith([], ENV, gh.fetchImpl);
    expect(out).toEqual({
      evidence: 'indexed',
      installed: false,
      app: 'not installed',
      status: 'not connected',
      repository: 'not chosen',
      can_push: false,
      push: 'not yet',
      note: GITHUB_NOTES.disconnected,
    });
    expect(gh.urls).toEqual([]);
  });

  it('a disconnected row and a row in another environment both read as not connected', async () => {
    expect((await runWith([row({ status: 'disconnected' })], ENV, github(200).fetchImpl)).installed).toBe(false);
    expect((await runWith([row({ environment: 'development' })], ENV, github(200).fetchImpl)).installed).toBe(false);
  });

  it('connected with a repository, the mint answers and the repository answers: can_push', async () => {
    const gh = github(200, 200);
    const out = await runWith([row()], ENV, gh.fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'connected', repository: 'chosen', can_push: true, push: 'yes, a draft pull request can be opened' });
    expect(out.note).toBe(GITHUB_NOTES.can_push);
    // The token was USED — on the probe — and only there.
    expect(gh.urls.some((u) => u.includes(`/repos/${REPO}`))).toBe(true);
    expect(gh.headers.some((h) => h.Authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('connected with no repository chosen: not pushable, and the mint is not even tried', async () => {
    const gh = github(200);
    const out = await runWith([row({ asset_ref: null, asset_label: null })], ENV, gh.fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'connected', repository: 'not chosen', can_push: false });
    expect(out.note).toBe(GITHUB_NOTES.no_repository);
    expect(gh.urls).toEqual([]);
  });

  it('a 403 on the mint is the owner\'s own action: needs_reauth', async () => {
    const out = await runWith([row()], ENV, github(403).fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'needs reconnecting', can_push: false, push: 'not yet' });
    expect(out.note).toBe(GITHUB_NOTES.needs_reauth);
  });

  it('a 401 on the mint is OUR key, never blamed on the owner: unavailable', async () => {
    const out = await runWith([row()], ENV, github(401).fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'unknown right now', can_push: false });
    expect(out.note).toBe(GITHUB_NOTES.unavailable);
    expect(out.note).not.toMatch(/reconnect|revoked/i);
  });

  it('a 502 on the repository probe is GitHub not answering: unavailable', async () => {
    const out = await runWith([row()], ENV, github(200, 502).fetchImpl);
    expect(out).toMatchObject({ status: 'unknown right now', can_push: false });
  });

  it('a needs_reauth row is reported as such without touching GitHub', async () => {
    const gh = github(200);
    const out = await runWith([row({ status: 'needs_reauth' })], ENV, gh.fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'needs reconnecting', can_push: false, push: 'not yet' });
    expect(gh.urls).toEqual([]);
  });

  it('says the App is not configured when it is, before any call', async () => {
    const gh = github(200);
    const out = await runWith([row()], {}, gh.fetchImpl);
    expect(out).toMatchObject({ installed: true, status: 'not configured', repository: 'chosen', can_push: false });
    expect(out.note).toBe(GITHUB_NOTES.not_configured);
    expect(gh.urls).toEqual([]);
  });

  it('never puts the token, the repository name or the installation id in the payload', async () => {
    for (const mint of [200, 401, 403]) {
      const text = JSON.stringify(await runWith([row()], ENV, github(mint).fetchImpl));
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(REPO);
      expect(text).not.toContain('acme');
      expect(text).not.toContain(INSTALLATION);
    }
  });

  it('every note carries no digit, so the gate never has to refuse the reading itself', () => {
    for (const note of Object.values(GITHUB_NOTES)) expect(note).not.toMatch(/\d/);
  });
});

/**
 * THE PAYLOAD SPEAKS IN WORDS A SENTENCE CAN HOLD (2026-08-30).
 *
 * Seen on staging that day: the narration read "Connect GitHub to this
 * workspace so no and disconnected show access" — the citations carried the
 * machine tokens ("no", "disconnected", "not chosen") as unit:'text' values
 * and the model dropped them into sentences as if they were nouns. The
 * payload now carries the human words the citation renders verbatim, and the
 * note is one quotable line.
 */
describe('human values, never bare tokens', () => {
  it('status and push read as words; no machine token survives in a string value', async () => {
    const none = await runWith([], ENV, github(200).fetchImpl);
    expect(none.status).toBe('not connected');
    expect(none.push).toBe('not yet');
    const yes = await runWith([row()], ENV, github(200, 200).fetchImpl);
    expect(yes.status).toBe('connected');
    expect(yes.push).toBe('yes, a draft pull request can be opened');
    for (const payload of [none, yes]) {
      const strings = Object.values(payload).filter((v): v is string => typeof v === 'string');
      for (const bare of ['no', 'disconnected', 'needs_reauth', 'not_configured', 'unavailable']) {
        expect(strings, `a bare "${bare}" token would be dropped into a sentence`).not.toContain(bare);
      }
    }
  });

  /** THE HALF THAT WAS LEFT (2026-08-30). `status` and `push` were turned into
   *  phrases; `installed` stayed a boolean and the Ask citation for it rendered
   *  through the `yes_no` transform, so the sheet still carried a bare "no".
   *  `app` is that boolean's words, the same way `push` is `can_push`'s. */
  it('the App state has words of its own, so nothing is left for a transform to word', async () => {
    const none = await runWith([], ENV, github(200).fetchImpl);
    expect(none.installed).toBe(false);
    expect(none.app).toBe(APP_WORDS.no);
    expect(none.app).toBe('not installed');
    const yes = await runWith([row()], ENV, github(200, 200).fetchImpl);
    expect(yes.installed).toBe(true);
    expect(yes.app).toBe('installed');
  });

  it('every word this reader publishes for a state is a phrase, not a token', () => {
    const bare = /^(yes|no|none|off|on|true|false)$/i;
    for (const word of [...Object.values(APP_WORDS), ...Object.values(PUSH_WORDS), ...Object.values(STATUS_WORDS)]) {
      expect(word, `"${word}" would be dropped into a sentence as a noun`).not.toMatch(bare);
    }
  });

  it('every status the tool can answer is a human phrase', async () => {
    expect((await runWith([row()], ENV, github(403).fetchImpl)).status).toBe('needs reconnecting');
    expect((await runWith([row()], ENV, github(401).fetchImpl)).status).toBe('unknown right now');
    expect((await runWith([row()], {}, github(200).fetchImpl)).status).toBe('not configured');
  });

  it('the note is one line the narration can quote directly', async () => {
    const out = await runWith([row()], ENV, github(200, 200).fetchImpl);
    expect(out.note).toBe(GITHUB_NOTES.can_push);
    expect(out.note).not.toContain('\n');
  });
});

/**
 * S14 — THE SAME READING FOR A PIPEDREAM-CUSTODY ROW (MVP-LAUNCH D14).
 *
 * Everyone new connects GitHub through Pipedream, so a reader that only knew
 * the private App would tell every one of them "not connected" while their
 * push button worked. `can_push` is proved the same way — the repository is
 * asked — but THROUGH THE PROXY: no installation token is minted, because on
 * this lane there is no token of ours to mint.
 */
describe('a row in pipedream custody', () => {
  const PD_ENV = { PIPEDREAM_CLIENT_ID: 'pd', PIPEDREAM_CLIENT_SECRET: 'pd-secret', PIPEDREAM_PROJECT_ID: 'proj' };
  const ACCOUNT = 'apn_SECRETISH';
  const brokered = (over: Partial<ConnectionRow> = {}) =>
    row({ custody: 'pipedream', account_ref: ACCOUNT, pipedream_account_id: ACCOUNT, ...over });

  /** Pipedream, with GitHub behind its proxy answering `repo`. */
  function pipedream(repo: number) {
    const urls: string[] = [];
    const upstreams: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/oauth/token')) return new Response(JSON.stringify({ access_token: 'plat', expires_in: 3600 }));
      const proxied = /\/proxy\/([^?]+)/.exec(url);
      if (!proxied) throw new Error(`unexpected fetch: ${url}`);
      upstreams.push(Buffer.from(proxied[1]!, 'base64url').toString('utf8'));
      return new Response(JSON.stringify({ default_branch: 'main' }), { status: repo });
    }) as unknown as typeof fetch;
    return { fetchImpl, urls, upstreams };
  }

  it('the repository answers through the proxy: can_push, and no installation token is ever asked for', async () => {
    const pd = pipedream(200);
    const out = await runWith([brokered()], PD_ENV, pd.fetchImpl);
    expect(out.can_push).toBe(true);
    expect(out.status).toBe('connected');
    expect(out.note).toBe(GITHUB_NOTES.can_push);
    // The App is not what connected this workspace, and the words say so.
    expect(out.installed).toBe(false);
    expect(out.app).toBe(APP_WORDS.brokered);
    expect(pd.upstreams).toEqual([`https://api.github.com/repos/${REPO}`]);
    for (const url of pd.urls) {
      expect(new URL(url).hostname).toBe('api.pipedream.com');
      expect(url).not.toContain('include_credentials');
    }
    const text = JSON.stringify(out);
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(REPO);
  });

  it('a repository GitHub will not show us reads as needs reconnecting, in this lane’s own words', async () => {
    for (const status of [401, 403, 404]) {
      const out = await runWith([brokered()], PD_ENV, pipedream(status).fetchImpl);
      expect(out.can_push).toBe(false);
      expect(out.status).toBe('needs reconnecting');
      expect(out.note).toBe(GITHUB_NOTES.needs_reauth_brokered);
    }
    expect((await runWith([brokered()], PD_ENV, pipedream(502).fetchImpl)).status).toBe('unknown right now');
  });

  it('no repository chosen, or no broker configured: said as such, and nothing is called', async () => {
    const none = pipedream(200);
    const unpicked = await runWith([brokered({ asset_ref: null })], PD_ENV, none.fetchImpl);
    expect(unpicked.note).toBe(GITHUB_NOTES.no_repository);
    const unconfigured = await runWith([brokered()], {}, none.fetchImpl);
    expect(unconfigured.status).toBe('not configured');
    expect(unconfigured.note).toBe(GITHUB_NOTES.broker_not_configured);
    expect(none.urls).toEqual([]);
  });
});
