import { randomUUID } from 'node:crypto';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import type { ErrorFixDeps } from '../lib/error-fix-draft.ts';
import type { PullRequestClient, RepoTarget } from '../lib/repo-pr.ts';

/**
 * Task 16 — what `error-fix-draft.test.ts` and `error-fix-approve.test.ts` share: a small component with a
 * bug, the three-line diff that fixes it, a repository host that keeps what is written to each branch, a
 * stub model, and one pglite workspace to seed issues into. No network anywhere.
 *
 * `fx` is per test FILE (vitest isolates modules per file), and `fx.ws` may be swapped by a test that
 * needs a fresh workspace — every helper reads it at call time.
 */

export const ORIGIN = 'https://shop.example';
export const TARGET: RepoTarget = { owner: 'acme', repo: 'shop', base: 'main', siteOrigin: ORIGIN };
export const CART_PATH = 'src/cart.tsx';
export const CART = [
  "import { useCart } from './store';",
  '',
  'export function Cart() {',
  '  const { items } = useCart();',
  '  return (',
  '    <ul>',
  '      {items.map((item) => (',
  '        <li key={item.id}>{item.name}</li>',
  '      ))}',
  '    </ul>',
  '  );',
  '}',
  '',
].join('\n');
export const FIXED = CART.replace('  const { items } = useCart();', '  const cart = useCart();\n  const items = cart?.items ?? [];');
export const DIFF = [
  `--- a/${CART_PATH}`,
  `+++ b/${CART_PATH}`,
  '@@ -3,2 +3,3 @@',
  ' export function Cart() {',
  '-  const { items } = useCart();',
  '+  const cart = useCart();',
  '+  const items = cart?.items ?? [];',
].join('\n');
export const COST = 0.0123;
export const PR_URL = 'https://github.com/acme/shop/pull/7';

/**
 * A repository host that keeps what is written to each branch, and the pull request on it. `pr` seeds a
 * branch that already exists — its state and the bytes on it — for the "a draft is already there" cases.
 */
export function fakeHost(
  files: Record<string, string>,
  opts: { pr?: { branch: string; state: 'open' | 'closed'; files: Record<string, string> }; readFile?: PullRequestClient['readFile'] } = {},
) {
  const onBranch = new Map<string, Record<string, string>>();
  const prs = new Map<string, 'open' | 'closed'>();
  if (opts.pr) {
    onBranch.set(opts.pr.branch, { ...opts.pr.files });
    prs.set(opts.pr.branch, opts.pr.state);
  }
  const calls = { reads: [] as string[], branches: [] as string[], puts: [] as Array<{ path: string; content: string }>, prs: [] as Array<{ branch: string; title: string; body: string }> };
  const client: PullRequestClient = {
    readFile: opts.readFile ?? (async (_t, path) => { calls.reads.push(path); return files[path] ?? null; }),
    async readFileOnBranch(_t, branch, path) { return onBranch.get(branch)?.[path] ?? null; },
    async branchExists(_t, branch) { return onBranch.has(branch); },
    async createBranch(_t, branch) { calls.branches.push(branch); onBranch.set(branch, {}); },
    async putFile(_t, branch, path, content) { calls.puts.push({ path, content }); onBranch.get(branch)![path] = content; },
    async openDraftPr(_t, branch, title, body) { calls.prs.push({ branch, title, body }); prs.set(branch, 'open'); return { url: PR_URL }; },
    async findPr(_t, branch) { const state = prs.get(branch); return state ? { url: PR_URL, state } : null; },
  };
  return { client, calls };
}

const sse = (lines: string[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(new TextEncoder().encode(`${line}\n`));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

/** A model that answers `reply`, and remembers every request it was sent. */
export function stubModel(reply: string, opts: { finish?: string; cost?: number } = {}) {
  const requests: Array<{ model: string; max_tokens: number; reasoning?: { effort?: string }; messages: Array<{ role: string; content: string }> }> = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return sse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: opts.finish ?? 'stop' }], usage: { cost: opts.cost ?? COST } })}`,
      'data: [DONE]',
    ]);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

export type Frame = { fn?: string; file?: string; line?: number; col?: number; in_app?: unknown };

export const IN_APP: Frame[] = [
  { fn: 'Cart', file: `${ORIGIN}/${CART_PATH}?t=1727650000`, line: 7, col: 14, in_app: true },
  { fn: 'render', file: 'https://cdn.example/react-dom.js', line: 1, col: 1, in_app: false },
];

export const newFp = (): string => randomUUID().replace(/-/g, '').slice(0, 16);

/** The one workspace a test file seeds into. `open()` in `beforeAll`, `close()` in `afterAll`. */
export const fx = {
  db: undefined as unknown as ConvertlyftDb,
  driver: undefined as unknown as PgDriver,
  ws: '',
  funnelId: '',

  async open(): Promise<void> {
    fx.db = await ConvertlyftDb.openInMemory();
    fx.driver = fx.db.rawDriver() as unknown as PgDriver;
    const created = await fx.db.createWorkspace('draft a fix', ORIGIN);
    fx.ws = created.workspace_id;
    fx.funnelId = created.funnel_id;
  },

  close: (): Promise<void> => fx.db.close(),

  depsWith(model: ReturnType<typeof stubModel>, host: ReturnType<typeof fakeHost>, over: Partial<ErrorFixDeps> = {}): ErrorFixDeps {
    return {
      store: fx.driver,
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetchImpl: model.fetchImpl,
      readJson: async () => null,
      workspaceFrom: () => fx.ws,
      requireRole: async () => ({ ok: true }) as never,
      scrape: null,
      repoFor: async () => ({ client: host.client, target: TARGET }),
      ...over,
    };
  },

  async issueWithStack(frames: Frame[] = IN_APP, over: Partial<{ owner: string; status: string; kind: string }> = {}): Promise<string> {
    const fp = newFp();
    await fx.driver.exec(
      `INSERT INTO issue_groups (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
         kind, owner, owner_source, status)
       VALUES ($1,$2,'TypeError: Cannot read properties of undefined (reading ''map'')',$6,'error',now(),now(),1,$3,$4,'rule',$5)`,
      // Ingest names the top frame as the culprit whenever a stack came (error-fingerprint.ts); none, none.
      [fx.ws, fp, over.kind ?? 'exception', over.owner ?? 'yours', over.status ?? 'new', frames.length > 0 ? 'top (stack)' : null],
    );
    const visitor = await fx.db.findOrCreateVisitor(fx.ws, `v-${randomUUID()}`);
    const at = new Date().toISOString();
    await fx.db.insertEvent({
      workspaceId: fx.ws, funnelId: fx.funnelId, eventId: randomUUID(), visitorRowId: visitor, eventKey: 'exception', stageId: null,
      occurredAt: at, receivedAt: at,
      properties: { session_id: randomUUID(), path: '/cart', exception: { type: 'TypeError', value: "Cannot read properties of undefined (reading 'map')", frames } },
      isInternal: false, issueFingerprint: fp,
    });
    return fp;
  },

  proposalsFor: (fp: string) =>
    fx.driver.query<{ id: string; status: string; drafted_by: string; fix_identity: string; detail: Record<string, any>; title: string }>(
      `SELECT id, status, drafted_by, fix_identity, detail, title FROM proposals WHERE workspace_id = $1 AND fix_identity = $2`,
      [fx.ws, `error:${fp}`],
    ),
};
