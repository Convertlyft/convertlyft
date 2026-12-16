import type http from 'node:http';
import { beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import {
  draftProposal,
  getProposal,
  sendForApproval,
} from '../../../packages/db/src/proposals.ts';
import { handleFixRoute } from '../lib/fix-routes.ts';
import { detectFramework } from '../lib/reports/repo-framework.ts';
import type { RepoTarget } from '../lib/repo-pr.ts';

/**
 * S18 — THE STATE THE QUEUE LANDS IN, not just the bytes the adapter wrote.
 *
 * `repo-apply-s18.test.ts` asserts what reaches the repository. This asserts
 * what reaches the DATABASE, because that is the half an owner reads:
 *
 *   `applied` IS REACHED ON PR OPEN AND READ-BACK. Not on approval, and not on
 *   a 200 from the host.
 *
 *   A REFUSAL LEAVES THE APPROVAL STANDING. The blocks are released and the
 *   owner can paste them; the repository lane is an addition, and reporting a
 *   failure that undid a working approval would be worse than the refusal.
 *
 *   WITHDRAW WALKS `applied -> reverting -> reverted` AND CLOSES THE PULL
 *   REQUEST — through `revertProposal`, so the lock, the in-flight state and
 *   the ledger row are the queue's own.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

const TARGET: RepoTarget = {
  owner: 'someone',
  repo: 'their-site',
  base: 'main',
  siteOrigin: 'https://s.test',
};

const FILES = [
  { path: 'package.json', content: JSON.stringify({ dependencies: { next: '15.0.0' } }) },
  {
    path: 'app/pricing/page.tsx',
    content: "export const metadata = {\n  title: 'Pricing',\n  description: 'Old.',\n};\n",
  },
];

function host(over: { readBack?: string | null } = {}) {
  const branches = new Set<string>();
  const written = new Map<string, string>();
  const calls = { closePr: 0 };
  const base = new Map(FILES.map((f) => [f.path, f.content]));
  return {
    calls,
    client: {
      readFile: async (_t: RepoTarget, path: string) => base.get(path) ?? null,
      branchExists: async (_t: RepoTarget, b: string) => branches.has(b),
      createBranch: async (_t: RepoTarget, b: string) => { branches.add(b); },
      putFile: async (_t: RepoTarget, b: string, path: string, content: string) => {
        written.set(`${b}:${path}`, content);
      },
      openDraftPr: async () => ({ url: 'https://github.com/someone/their-site/pull/1' }),
      readFileOnBranch: async (_t: RepoTarget, b: string, path: string) =>
        (over.readBack !== undefined ? over.readBack : written.get(`${b}:${path}`) ?? null),
      closePr: async () => { calls.closePr += 1; },
    } as never,
  };
}

/** `handleFixRoute` takes four arguments and writes to a ServerResponse. This
 *  captures what it wrote, without booting a server. */
function capture() {
  const out: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    writeHead(status: number) { out.status = status; return res; },
    end(text: string) { out.body = text ? JSON.parse(text) : null; },
  } as unknown as http.ServerResponse;
  return { res, out };
}

const deps = (h: ReturnType<typeof host> | null) => ({
  store: driver,
  readJson: async (req: http.IncomingMessage) => (req as unknown as { body: Record<string, unknown> }).body,
  workspaceFrom: () => ws,
  requireRole: async () => ({ ok: true }) as never,
  repoContext: h
    ? async () => ({ client: h.client, target: TARGET, files: FILES, framework: detectFramework(FILES) })
    : undefined,
});

const post = async (path: string, body: Record<string, unknown>, h: ReturnType<typeof host> | null) => {
  const { res, out } = capture();
  const req = { method: 'POST', body } as unknown as http.IncomingMessage;
  const handled = await handleFixRoute(req, res, new URL(`https://x.test${path}`), deps(h) as never);
  return { handled, ...out };
};

const queued = async (over: Record<string, unknown> = {}) => {
  const { id } = await draftProposal(driver, {
    workspaceId: ws,
    fixIdentity: `crawl:https://s.test/pricing#title-too-short-${Math.random()}`,
    title: 'Title is too short — /pricing',
    detail: { source: 'crawl', finding_id: 'title-too-short', page_url: 'https://s.test/pricing', ...over },
    baseline: null,
    revertPlan: null,
    draftedBy: 'agent',
    blocks: [
      { kind: 'title', pageUrl: 'https://s.test/pricing', content: 'Pricing — plans and what each covers' },
    ],
  });
  await sendForApproval(driver, ws, id);
  return id;
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('s18-lane')).workspace_id;
});

describe('S18 — approval on a repo-backed site', () => {
  it('reaches applied, and the row says so', async () => {
    const h = host();
    const id = await queued();
    const out = await post('/connect/fixes/approve', { proposal: id }, h);
    expect(out.status).toBe(200);
    expect((out.body as { status: string }).status).toBe('applied');
    expect((await getProposal(driver, ws, id))?.status).toBe('applied');
  });

  it('a site with no repository still approves, exactly as before', async () => {
    const id = await queued();
    const out = await post('/connect/fixes/approve', { proposal: id }, null);
    expect((out.body as { status: string }).status).toBe('approved');
    expect((await getProposal(driver, ws, id))?.status).toBe('approved');
  });

  it('a repository that stores something else does not reach applied', async () => {
    // The failure "the request returned 200" cannot see. The approval itself
    // stands — the blocks are released — and the repo lane says it refused.
    const h = host({ readBack: 'something else entirely' });
    const id = await queued();
    const out = await post('/connect/fixes/approve', { proposal: id }, h);
    expect((out.body as { status: string }).status).toBe('approved');
    expect((await getProposal(driver, ws, id))?.status).not.toBe('applied');
  });

  it('a proposal with no page url is not something we can edit a file for', async () => {
    const h = host();
    const id = await queued({ page_url: undefined });
    const out = await post('/connect/fixes/approve', { proposal: id }, h);
    expect((out.body as { status: string }).status).toBe('approved');
  });
});

describe('S18 — withdraw', () => {
  it('walks applied -> reverted and closes the pull request', async () => {
    const h = host();
    const id = await queued();
    await post('/connect/fixes/approve', { proposal: id }, h);
    expect((await getProposal(driver, ws, id))?.status).toBe('applied');

    const out = await post('/connect/fixes/withdraw', { proposal: id }, h);
    expect(out.status).toBe(200);
    expect((await getProposal(driver, ws, id))?.status).toBe('reverted');
    expect(h.calls.closePr, 'the pull request was left open').toBe(1);
  });

  it('a proposal with no pull request still withdraws', async () => {
    // Applied by the owner pasting blocks. Refusing because there was no pull
    // request to close would strand the row in `applied` for ever.
    const h = host();
    const id = await queued();
    await post('/connect/fixes/approve', { proposal: id }, null);
    // Move it to applied the way a copy press does, without a PR url.
    await driver.exec(`update proposals set status = 'applied' where id = $1`, [id]);
    const out = await post('/connect/fixes/withdraw', { proposal: id }, h);
    expect(out.status).toBe(200);
    expect((await getProposal(driver, ws, id))?.status).toBe('reverted');
    expect(h.calls.closePr).toBe(0);
  });
});
