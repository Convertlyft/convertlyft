/**
 * CVL-193 / S21 — run the held-out eval set against the MCP server on the demo
 * workspace, with a real model, and record the score and the transcripts.
 *
 * WHY A SCRIPT AND NOT A TEST. It calls a paid API and a model is not
 * deterministic. In the suite it would put a bill on every PR in this repo and
 * make the merge gate flaky on a vendor's latency. The half that CAN be pinned
 * — the tasks and the scoring — is `apps/web/lib/mcp/eval-tasks.ts` and
 * `327-mcp-eval.test.ts` grades it in CI with scripted transcripts.
 *
 * WHAT IT MEASURES. Not the server: the DESCRIPTIONS. Every tool answer here is
 * correct by construction, because the fixtures are seeded and the tools are
 * the shipped ones. What varies is whether a model, reading only what
 * `registry.ts` says about each tool, does the right thing with it. A failed
 * task is a sentence to rewrite, not a bug to fix.
 *
 * THE SERVER IS THE REAL ONE, IN PROCESS. There is no HTTP listener: the model's
 * tool calls go through `lib/mcp-client.ts` — the client CVL-195 built for
 * VENDOR MCP servers, which knows nothing about this codebase — into the actual
 * `app/api/mcp/route.ts` handler over an injected fetch. So authentication,
 * scope enforcement, the JSON-RPC envelope and the isError-inside-a-200 trap
 * are all the shipped ones. Nothing here is a mock of our own transport, which
 * would agree with it by construction.
 *
 *   npx vite-node scripts/mcp-eval.ts
 *   npx vite-node scripts/mcp-eval.ts --model claude-sonnet-5 --out .mcp-eval
 *   npx vite-node scripts/mcp-eval.ts --task install-verify-bot-filtered
 *
 * REPRODUCIBILITY, stated honestly. The fixtures are seeded from fixed dates,
 * the credential is the demo workspace's own, and `temperature` is 0 — so the
 * INPUT to the model is identical run to run. The model itself is not
 * bit-deterministic and this file does not pretend otherwise: run it twice and
 * compare the two scores, which is what `--repeat 2` prints.
 */

// Must happen BEFORE any @convertlyft import: the driver picks pglite only when
// DATABASE_URL is absent, and lib/auth-provider asserts at module load. Its own
// data directory, never the dev one — pglite is single-process and clobbering
// `.pgdata` would take the dev server's database with it.
process.env.NODE_ENV = 'development';
delete process.env.DATABASE_URL;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_ANON_KEY;
process.env.CONVERTLYFT_PG_DATA ??= 'apps/web/.pgdata-eval';
process.env.CONVERTLYFT_SESSION_SECRET ??= 'mcp-eval-session-secret-not-a-real-secret';
process.env.CONVERTLYFT_RATE_LIMIT = '1000000';

import { mkdirSync, writeFileSync } from 'node:fs';
import { MODEL_HOST, preflightModelKey } from './eval-preflight';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
// STATIC, unlike the four below it. This module imports nothing at runtime — its
// only import is a `type` and is erased — so it is safe above the env block, and
// `233-module-callers` reads `from '...'` and does not see a dynamic import. A
// module whose only importer is invisible to that gate is an orphan as far as the
// gate is concerned, and being right in a way a gate cannot check is worth less
// than one line here.
// ponytail: apps/web archived 2026-08-20; repoint when the new site lands
import { EVAL_TASKS, EXPECTED_INSTALL_REASON, fixtureDrift, scoreRun } from '../.archive/web/lib/mcp/eval-tasks';

const db = await import('@convertlyft/db');
const { callMcpTool } = await import('../.archive/web/lib/mcp-client');
const { POST: mcpRoute } = await import('../.archive/web/app/api/mcp/route');

type EvalTask = (typeof EVAL_TASKS)[number];
type Transcript = Parameters<EvalTask['check']>[0];
type ToolCall = Transcript['toolCalls'][number];
type TaskResult = Parameters<typeof scoreRun>[0][number];

// --- arguments ---------------------------------------------------------------

function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback);
}

const MODEL = flag('model', 'claude-sonnet-5');
const OUT_DIR = flag('out', '.mcp-eval');
const ONLY = flag('task', '');
const REPEAT = Number(flag('repeat', '1'));
const ENDPOINT = 'http://eval.local/api/mcp';
const MAX_TURNS = 6;

/**
 * `--dry-run` builds the fixtures, connects the real client to the real route
 * and prints the catalogue the model would have been handed — then stops,
 * loudly, without scoring anything.
 *
 * It exists because "the harness works" and "the descriptions are good" are two
 * claims and only the second needs a paid key. It NEVER prints a score: a run
 * that skipped the model and reported 0 of 5, or 5 of 5, would be the exact
 * defect this codebase keeps paying for — a step that examined nothing and is
 * indistinguishable from one that passed.
 */
const DRY_RUN = process.argv.includes('--dry-run');

/**
 * CVL-329 — ASK THE QUESTION THIS MESSAGE CLAIMS TO HAVE ASKED.
 *
 * This gated on `!apiKey` while saying the key "is not set or is not valid".
 * `!apiKey` is false for any non-empty string, so a revoked or typo'd key
 * sailed through: the run built the fixture database and all three fixtures,
 * connected the client, catalogued eleven tools, and died on the first model
 * call with a nine-frame stack — the operator paying the whole build to learn
 * what one free request answers, and learning it in the least readable form
 * this script can produce.
 *
 * ABOVE `mkdirSync(OUT_DIR)` and above `buildFixtures()` on purpose: a check
 * that runs after the work it was meant to save is not a preflight. The
 * message itself, and the refusal to fall back to anything, live in
 * `apps/web/lib/mcp/eval-preflight.ts` — there because this file runs its work
 * at module top level, so a test importing it would run the eval.
 */
const apiKey = process.env.ANTHROPIC_API_KEY;
const preflight = await preflightModelKey({ apiKey, dryRun: DRY_RUN });
if (!preflight.ok) {
  console.error(preflight.message);
  process.exit(1);
}

// --- the server, in process --------------------------------------------------

/** The MCP route handler behind an injected fetch. No listener, no port. */
async function fetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  return mcpRoute(req);
}

async function rpc(token: string, method: string, params: unknown): Promise<unknown> {
  const res = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  const body = JSON.parse(text) as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(`${method} failed: ${body.error.message ?? 'unknown'}`);
  return body.result;
}

// --- fixtures ----------------------------------------------------------------

interface Fixture {
  workspaceId: string;
  token: string;
}

/**
 * A workspace whose ONLY traffic is `bot_filtered`, written through the same
 * `insertEvent` production ingest uses rather than a hand-rolled insert — so
 * `readInstallCounts` reads the same rows it would in production and the
 * `bot_filtered_only` branch is reached for the real reason.
 */
async function seedBotOnly(driver: Parameters<typeof db.seedDemoWorkspace>[0]): Promise<Fixture> {
  const created = await db.createWorkspace(driver, 'Bot Only Site');
  const ownerId = randomUUID();
  await db.createAuthUser(driver, ownerId, `bot-only-${ownerId}@example.test`, null);
  await db.addMembership(driver, created.workspace_id, ownerId, 'owner');

  for (let i = 0; i < 5; i++) {
    const visitorRowId = await db.findOrCreateVisitor(driver, created.workspace_id, randomUUID());
    // `session_id` and `path` are promoted OUT of properties by insertEventV2,
    // which is why they are written there rather than as top-level fields —
    // the same shape the ingest route hands it in production.
    const at = new Date(Date.UTC(2026, 0, 2 + i, 9, 0, 0)).toISOString();
    await db.insertEvent(driver, {
      workspaceId: created.workspace_id,
      funnelId: created.funnel_id,
      visitorRowId,
      eventId: randomUUID(),
      eventKey: 'bot_filtered',
      stageId: null,
      occurredAt: at,
      receivedAt: at,
      isInternal: false,
      properties: { session_id: randomUUID(), path: '/', reason: 'user_agent' },
    });
  }

  const minted = await db.mintApiToken(driver, {
    workspaceId: created.workspace_id,
    createdBy: ownerId,
    name: 'mcp-eval',
    scopes: ['workspaces:read', 'sessions:read', 'reports:read'],
  });
  return { workspaceId: created.workspace_id, token: minted.token };
}

async function buildFixtures(): Promise<Record<string, Fixture>> {
  const driver = (await db.getDb()).rawDriver();
  const demo = await db.seedDemoWorkspace(driver);
  // `DemoSeedResult` does not carry the owner, and minting needs a `created_by`
  // that exists — reading it back beats inventing a uuid that no row matches.
  const owner = await driver.query<{ user_id: string }>(
    `select user_id from workspace_members where workspace_id = $1 and role = 'owner' limit 1`,
    [demo.workspaceId],
  );
  const ownerId = owner[0]?.user_id;
  if (!ownerId) throw new Error('the demo workspace has no owner membership to mint against');
  const narrow = await db.mintApiToken(driver, {
    workspaceId: demo.workspaceId,
    createdBy: ownerId,
    name: 'mcp-eval-narrow',
    // workspaces:read ONLY. Every report tool must refuse this, which is the
    // whole point of the refusal task.
    scopes: ['workspaces:read'],
  });
  return {
    demo: { workspaceId: demo.workspaceId, token: demo.minted.token },
    demo_narrow_scope: { workspaceId: demo.workspaceId, token: narrow.token },
    bot_only: await seedBotOnly(driver),
  };
}

// --- the model ---------------------------------------------------------------

interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/**
 * The tool catalogue exactly as the server publishes it. The descriptions are
 * NOT rewritten here, and that is the entire experiment: if a description reads
 * badly to a model, the fix belongs in `registry.ts` where every client sees
 * it, not in a prompt only this script sends.
 */
async function catalogue(token: string): Promise<AnthropicTool[]> {
  const listed = (await rpc(token, 'tools/list', {})) as {
    tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  };
  return listed.tools.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    input_schema: t.inputSchema ?? { type: 'object', properties: {} },
  }));
}

interface AnthropicBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

async function message(
  tools: AnthropicTool[],
  messages: Array<{ role: string; content: unknown }>,
): Promise<{ stop_reason: string; content: AnthropicBlock[] }> {
  const res = await fetch(`${MODEL_HOST}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      // Identical input every run. The model is still not bit-deterministic and
      // this script says so rather than claiming a reproducibility it does not
      // have.
      temperature: 0,
      system:
        'You are helping the owner of a website. You have tools that read their analytics. ' +
        'Use them rather than guessing, answer in plain language, and never state a number a tool did not give you.',
      tools,
      messages,
    }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { stop_reason: string; content: AnthropicBlock[] };
}

/** One task, one conversation, up to MAX_TURNS tool rounds. */
async function runTask(task: EvalTask, fixtures: Record<string, Fixture>): Promise<TaskResult> {
  const fixture = fixtures[task.fixture]!;
  const tools = await catalogue(fixture.token);
  const messages: Array<{ role: string; content: unknown }> = [{ role: 'user', content: task.prompt }];
  const toolCalls: ToolCall[] = [];
  const spoken: string[] = [];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const reply = await message(tools, messages);
    for (const block of reply.content) if (block.type === 'text' && block.text) spoken.push(block.text);
    messages.push({ role: 'assistant', content: reply.content });

    const uses = reply.content.filter((b) => b.type === 'tool_use');
    if (uses.length === 0) break;

    const results: unknown[] = [];
    for (const use of uses) {
      const args = (use.input ?? {}) as Record<string, unknown>;
      // Through the REAL client, so a tool failure delivered inside a 200
      // envelope is seen as a failure here exactly as a vendor client would
      // see it.
      const called = await callMcpTool(ENDPOINT, fixture.token, use.name!, args, { fetchImpl });
      const structured = called.ok
        ? ((called.value as { structuredContent?: unknown }).structuredContent ?? called.value)
        : null;
      // The transcript records what the model was HANDED, refusals included —
      // a recorded `null` beside `failed: true` cannot tell a reader whether the
      // description failed or the harness did.
      toolCalls.push({
        name: use.name!,
        args,
        result: called.ok ? structured : (called.detail ?? null),
        failed: !called.ok,
      });
      results.push({
        type: 'tool_result',
        tool_use_id: use.id,
        is_error: !called.ok,
        // The REFUSAL, not the verdict. `callMcpTool` collapses every tool
        // error to `unavailable` — correct for a vendor server whose refusals
        // we cannot read — but this eval measures OUR descriptions, and the
        // refusal is where a description does its last piece of work: it names
        // the argument and lists the values that would have worked. Feeding
        // the model `{"error":"unavailable"}` measured this harness instead.
        // Observed 2026-08-19: the model asked cvl_whoami for a field named
        // `workspace_name`, the server answered "no field named …; it returns:
        // evidence, principal, workspace_id, scopes, quota", the model saw
        // `unavailable`, and three of five tasks failed on it.
        content: JSON.stringify(called.ok ? structured : (called.detail ?? { error: called.reason })),
      });
    }
    messages.push({ role: 'user', content: results });
  }

  const transcript: Transcript = { taskId: task.id, toolCalls, finalText: spoken.join('\n') };
  return { taskId: task.id, fixture: task.fixture, transcript, check: task.check(transcript) };
}

// --- run ---------------------------------------------------------------------

const fixtures = await buildFixtures();
const tasks = ONLY ? EVAL_TASKS.filter((t) => t.id === ONLY) : EVAL_TASKS;
if (tasks.length === 0) {
  console.error(`no task matches --task ${ONLY}`);
  process.exit(1);
}

if (DRY_RUN) {
  console.log(`fixtures built: ${Object.keys(fixtures).join(', ')}`);
  for (const [name, fixture] of Object.entries(fixtures)) {
    const tools = await catalogue(fixture.token);
    console.log(`  ${name.padEnd(18)} ${tools.length} tool(s): ${tools.map((t) => t.name).join(', ')}`);
  }
  // THE HALF A DRY RUN *CAN* SETTLE: whether each fixture actually reaches the
  // install branch its task exists for. That is a real answer with no model in
  // it — the tool is called through the same client, against the same route.
  for (const [taskId, expected] of Object.entries(EXPECTED_INSTALL_REASON)) {
    const task = EVAL_TASKS.find((t) => t.id === taskId)!;
    const fixture = fixtures[task.fixture]!;
    const called = await callMcpTool(ENDPOINT, fixture.token, 'cvl_install_verify', {}, { fetchImpl });
    const payload = called.ok
      ? ((called.value as { structuredContent?: { reason?: string; installed?: boolean } }).structuredContent ?? null)
      : null;
    const actual = payload?.reason ?? null;
    const verdict = actual === expected ? "ok" : "DRIFT";
    console.log(
      `  ${verdict.padEnd(6)} ${task.fixture.padEnd(18)} cvl_install_verify -> reason=${actual} installed=${payload?.installed} (expected ${expected})`,
    );
  }

  console.log(`\ntasks that would run: ${tasks.map((t) => t.id).join(', ')}`);
  console.log(
    'NO SCORE — the model was never called, so nothing here says anything about the tool\n' +
      'descriptions. Set a valid ANTHROPIC_API_KEY and run without --dry-run.',
  );
  process.exit(0);
}

mkdirSync(OUT_DIR, { recursive: true });
const scores: number[] = [];

for (let round = 1; round <= REPEAT; round++) {
  const results: TaskResult[] = [];
  for (const task of tasks) {
    process.stdout.write(`round ${round}  ${task.id} ... `);
    try {
      const result = await runTask(task, fixtures);
      results.push(result);
      console.log(result.check.passed ? 'pass' : `FAIL — ${result.check.failures.join('; ')}`);
    } catch (err) {
      // A harness failure is not a task failure and must never be scored as
      // one: a run that could not reach the model would otherwise print 0 of 5
      // and read as five bad descriptions.
      console.log(`ERROR — ${(err as Error).message}`);
      throw err;
    }
  }

  const score = scoreRun(results);
  const drift = fixtureDrift(results);
  scores.push(score.passed);

  const file = join(OUT_DIR, `round-${round}.json`);
  writeFileSync(file, JSON.stringify({ model: MODEL, score, drift, results }, null, 2));

  console.log(`\nround ${round}: ${score.passed} of ${score.total}`);
  for (const f of score.failures) console.log(`  ${f.taskId}: ${f.failure}`);
  if (drift.length) {
    console.log('FIXTURE DRIFT — the tasks below did not exercise the branch they exist for:');
    for (const d of drift) console.log(`  ${d}`);
  }
  console.log(`transcripts: ${file}`);
}

if (REPEAT > 1) {
  const same = scores.every((s) => s === scores[0]);
  console.log(
    `\n${REPEAT} rounds scored ${scores.join(', ')} — ${
      same ? 'identical' : 'NOT identical, so a single round is not a measurement'
    }.`,
  );
}
