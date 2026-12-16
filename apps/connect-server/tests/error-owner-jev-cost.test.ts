import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { JEV_USD_PER_INPUT_TOKEN, askClosed, jevCostUsd, type JevUsage } from '../lib/jev';
import { maybeAskJev } from '../lib/error-owner-jev';

/**
 * WHAT ERROR-OWNER PLACEMENT SPENDS AT JEV, ON THE WORKSPACE'S DAILY LEDGER.
 *
 * Every call `maybeAskJev` makes is paid for, and until this none was recorded:
 * the watcher sweep asks up to 5 per workspace per sweep (20/h per workspace,
 * 200/h overall) and nothing summed them. Each reply now carries the vendor's
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * lands on today's `error_owner_jev` row of `operator_runs` — the ledger the
 * per-workspace $5/day ceiling sums — through the same write the SEO pulls use
 * (apps/web/seo-meter.mjs).
 */

const ENV = { TYPESAFE_API_KEY: 'test-key-not-a-real-one' };
const SITE = 'https://shop-a.example';
// Far from real time, as error-owner-jev.test.ts explains: the breaker and rate limits read globally.
const NOW = '2000-03-01T00:00:00.000Z';
const USAGE = { input_tokens: 400, output_tokens: 30 };

const replies = (choice: string, usage?: unknown): typeof fetch =>
  (async () => new Response(
    JSON.stringify({ model: 'jev-1.13.0', answers: { q: { type: 'choice', choice, confidence: 1, probabilities: {} } }, ...(usage ? { usage } : {}) }),
    { status: 200 },
  )) as unknown as typeof fetch;
const failsWith = (status: number): typeof fetch =>
  (async () => new Response('', { status })) as unknown as typeof fetch;

let db: ConvertlyftDb;
let driver: PgDriver;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});

const funnels = new Map<string, string>();

/** One `unknown`, rule-placed error issue (a frame on a host that is nobody's), ready for Jev.
 *  `kind` names the exception type, so two issues in one workspace are two fingerprints. */
async function unknownIssue(existing?: string, kind = 'TypeError'): Promise<{ ws: string; fp: string }> {
  const created = existing ? null : await db.createWorkspace(`jev-cost-${randomUUID()}`, SITE);
  const ws = existing ?? created!.workspace_id;
  if (created) funnels.set(ws, created.funnel_id);
  const properties = {
    exception: { type: kind, value: "Cannot read properties of undefined (reading 'foo')",
      frames: [{ fn: 'render', file: `https://static.unknown-widget-co.test/${randomUUID()}.js`, line: 9, in_app: true }] },
    level: 'error', browser: 'Chrome', browser_version: '128', url: `${SITE}/cart`,
  };
  const visitor = await db.findOrCreateVisitor(ws, `visitor-${randomUUID()}`);
  const prepared = await db.prepareErrorEvent(ws, 'exception', properties);
  await db.insertEvent({
    workspaceId: ws, funnelId: funnels.get(ws)!, eventId: randomUUID(), visitorRowId: visitor,
    eventKey: 'exception', stageId: null, occurredAt: NOW, receivedAt: NOW, properties,
    isInternal: false, issueFingerprint: prepared?.fingerprint ?? null,
  });
  await db.upsertErrorIssue(ws, prepared!, 'error', NOW);
  return { ws, fp: prepared!.fingerprint };
}

const ledger = (ws: string) => driver.query<{ run_type: string; cost_usd: string }>(
  'SELECT run_type, cost_usd::text FROM operator_runs WHERE workspace_id = $1', [ws]);

describe('the price and the usage', () => {
  it('is the published $42 per billion input tokens, output free', () => {
    expect(JEV_USD_PER_INPUT_TOKEN).toBe(42 / 1e9);
    expect(jevCostUsd({ inputTokens: 1_000_000_000, outputTokens: 0 })).toBe(42);
    expect(jevCostUsd({ inputTokens: 0, outputTokens: 1_000_000 })).toBe(0);
  });

  it('askClosed hands the reply\'s own usage to onUsage, whether or not the answer is in the set', async () => {
    const seen: JevUsage[] = [];
    const onUsage = (u: JevUsage) => { seen.push(u); };
    expect(await askClosed('q', 's', ['a', 'b'], { env: ENV, fetchImpl: replies('a', USAGE), onUsage })).toBe('a');
    expect(await askClosed('q', 's', ['a', 'b'], { env: ENV, fetchImpl: replies('zzz', USAGE), onUsage })).toBeNull();
    expect(seen).toEqual([{ inputTokens: 400, outputTokens: 30 }, { inputTokens: 400, outputTokens: 30 }]);
  });

  it('a failure, or a reply without whole-number usage, reports none', async () => {
    const seen: JevUsage[] = [];
    const onUsage = (u: JevUsage) => { seen.push(u); };
    await askClosed('q', 's', ['a'], { env: ENV, fetchImpl: failsWith(529), onUsage });
    await askClosed('q', 's', ['a'], { env: ENV, fetchImpl: replies('a'), onUsage });
    await askClosed('q', 's', ['a'], { env: ENV, fetchImpl: replies('a', { input_tokens: '400', output_tokens: 1 }), onUsage });
    expect(seen).toEqual([]);
  });
});

describe('error-owner placement meters each call it paid for', () => {
  it('an accepted answer lands its cost on today\'s error_owner_jev row', async () => {
    const { ws, fp } = await unknownIssue();
    expect(await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: replies('platform', USAGE), now: () => NOW })).toBe('accepted');
    // 400 × $42/1e9 = $0.0000168, held by numeric(12,6) as 0.000017.
    expect(await ledger(ws)).toEqual([{ run_type: 'error_owner_jev', cost_usd: '0.000017' }]);
  });

  it('an answer the post-check throws away was still billed, and is metered', async () => {
    const { ws, fp } = await unknownIssue();
    expect(await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: replies('site_code', USAGE), now: () => NOW })).toBe('not_in_set');
    expect(await ledger(ws)).toEqual([{ run_type: 'error_owner_jev', cost_usd: '0.000017' }]);
  });

  it('a vendor failure carries no usage and meters nothing', async () => {
    const { ws, fp } = await unknownIssue();
    expect(await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: failsWith(529), now: () => NOW })).toBe('failed');
    expect(await ledger(ws)).toEqual([]);
  });

  it('two calls on one day add up on one row', async () => {
    const first = await unknownIssue();
    const second = await unknownIssue(first.ws, 'RangeError');
    const outcomes = [];
    for (const { fp } of [first, second]) {
      outcomes.push(await maybeAskJev(driver, first.ws, fp, { env: ENV, fetchImpl: replies('apps', USAGE), now: () => NOW }));
    }
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(await ledger(first.ws)).toEqual([{ run_type: 'error_owner_jev', cost_usd: '0.000034' }]);
  });
});

/**
 * 0265 — the call is also one vendor_calls row: Typesafe, an ESTIMATED cost
 * (the vendor returns tokens, we price them), the tokens themselves, and a
 * failed call as its own unpriced row.
 */
describe('error-owner placement records each call on vendor_calls (0265)', () => {
  const calls = (ws: string) => driver.query<{ vendor: string; feature: string; status: string; cost_usd: string | null; cost_source: string | null; input_tokens: number | null; model: string | null }>(
    'SELECT vendor, feature, status, cost_usd::text, cost_source, input_tokens, model FROM vendor_calls WHERE workspace_id = $1 ORDER BY id', [ws]);

  it('a paid reply is an estimated typesafe row with its tokens', async () => {
    const { ws, fp } = await unknownIssue();
    await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: replies('platform', USAGE), now: () => NOW });
    expect(await calls(ws)).toEqual([{ vendor: 'typesafe', feature: 'run:error_owner_jev', status: 'ok', cost_usd: '0.000017', cost_source: 'estimated', input_tokens: 400, model: 'jev-1.13.0' }]);
  });

  it('a vendor failure is recorded as a row with no cost', async () => {
    const { ws, fp } = await unknownIssue();
    await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: failsWith(529), now: () => NOW });
    // No reply, so no served model: `model_requested` carries the pinned one.
    expect(await calls(ws)).toEqual([{ vendor: 'typesafe', feature: 'run:error_owner_jev', status: 'http_529', cost_usd: null, cost_source: null, input_tokens: null, model: null }]);
  });
});

// [removed when published: a note that named a real site or a private business detail]
describe('the Typesafe request id is recorded off the response header', () => {
  it('lands in vendor_request_id', async () => {
    const { ws, fp } = await unknownIssue();
    const withHeader: typeof fetch = (async () => new Response(
      JSON.stringify({ model: 'jev-1.13.0', answers: { q: { type: 'choice', choice: 'platform', confidence: 1, probabilities: {} } }, usage: USAGE }),
      { status: 200, headers: { 'x-typesafe-request-id': 'req-typesafe-1' } },
    )) as unknown as typeof fetch;
    await maybeAskJev(driver, ws, fp, { env: ENV, fetchImpl: withHeader, now: () => NOW });
    const rows = await driver.query<{ vendor_request_id: string | null }>('SELECT vendor_request_id FROM vendor_calls WHERE workspace_id = $1', [ws]);
    expect(rows).toEqual([{ vendor_request_id: 'req-typesafe-1' }]);
  });
});

