/**
 * CVL-846 S42 (owner, 8 Nov: "Shadow ask + your grades"). Prod data on 8 Nov:
 * - every grade of a Jev error-owner guess carried truth_by = the GDPR system actor (automatic, cannot sign in), so
 *   no person had graded at all;
 * - the kind gate counted those 64 automatic exception grades (44% right), so 30 grades from a person could never reach
 *   the 95% bar;
 * - Jev stopped asking on 5 Nov (no kind placed).
 * So:
 * - the gate counts only a person's grades: truth_by set, and not the system actor;
 * - while "exception" does not place, Jev still answers new exception candidates with has_stack = false, stored only as
 *   predictions: nothing placed or shown, the owner reason unchanged. It does so until 30 or more wait ungraded, then
 *   stops asking.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { GDPR_SYSTEM_ACTOR_ID } from '../../../packages/db/src/gdpr';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags';
import { JEV_KIND_GATE_FLAG, JEV_KIND_MIN_GRADED, jevKindGates, sweepJev } from '../lib/error-owner-jev';

const SITE = 'https://shop-s42.example';
const BASE = '2000-01-01T00:00:00.000Z';
const AT = '2000-06-01T12:00:00.000Z';
const ENV = { TYPESAFE_API_KEY: 'test-key-not-a-real-one' };
const PERSON = randomUUID();

let db: ConvertlyftDb;
let driver: PgDriver;
beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});
beforeEach(async () => {
  await driver.exec('delete from runtime_flags');
  await driver.exec('delete from error_owner_predictions');
  await driver.exec(`insert into runtime_flags (name, enabled) values ($1, true)`, [JEV_KIND_GATE_FLAG]);
  resetFlagReadersForTesting();
});

const calls: string[] = [];
const replies = (answer: string): typeof fetch => (async () => {
  calls.push(answer);
  return new Response(JSON.stringify({ answers: { q: { type: 'choice', choice: answer, confidence: 1, probabilities: {} } } }), { status: 200 });
}) as unknown as typeof fetch;

/** `n` graded Jev answers on resolved `kind` issues, all right, graded by `by` (null = no grader recorded). */
async function grades(ws: string, kind: string, n: number, by: string | null) {
  for (let i = 0; i < n; i++) {
    const fp = `graded-${kind}-${randomUUID().slice(0, 8)}`;
    await driver.exec(
      `insert into issue_groups (workspace_id, fingerprint, title, first_seen, last_seen, kind, owner, owner_source, owner_reason, status)
       values ($1, $2, 't', $3, $3, $4, 'apps', 'jev', 'jev', 'resolved')`, [ws, fp, '2000-05-01T00:00:00Z', kind]);
    await driver.exec(
      `insert into error_owner_predictions (workspace_id, fingerprint, predicted, source, predicted_at, truth, truth_at, truth_by)
       values ($1, $2, 'apps', 'jev', $3, 'apps', $3, $4)`, [ws, fp, '2000-05-20T00:00:00Z', by]);
  }
}

/** One error through the real pipeline: an exception with `frames` (or none), on a host that is nobody's. */
async function ingest(ws: string, funnel: string, frames: boolean, occurredAt: string, on: ConvertlyftDb = db): Promise<string> {
  const properties = {
    // A distinct error type per issue: the fingerprint drops a message's variable parts, so only the type keeps them apart.
    exception: {
      type: `Widget${Array.from({ length: 8 }, () => 'ghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 20)]).join('')}Error`,
      value: 'Cannot read properties of undefined',
      frames: frames ? [{ fn: 'render', file: `https://static.unknown-widget-co.test/${randomUUID()}.js`, line: 9, in_app: true }] : [],
    },
    level: 'error', browser: 'Chrome', browser_version: '128', url: `${SITE}/cart`,
  };
  const visitor = await on.findOrCreateVisitor(ws, `visitor-${randomUUID()}`);
  const prepared = await on.prepareErrorEvent(ws, 'exception', properties);
  await on.insertEvent({
    workspaceId: ws, funnelId: funnel, eventId: randomUUID(), visitorRowId: visitor, eventKey: 'exception', stageId: null,
    occurredAt, receivedAt: occurredAt, properties, isInternal: false, issueFingerprint: prepared?.fingerprint ?? null,
  });
  await on.upsertErrorIssue(ws, prepared!, 'error', occurredAt);
  return prepared!.fingerprint;
}
const site = async () => {
  const w = await db.createWorkspace(`s42-${randomUUID().slice(0, 6)}`, SITE);
  return { ws: w.workspace_id, funnel: w.funnel_id };
};
const issue = async (ws: string, fp: string) => (await driver.query<{ owner: string; owner_source: string; owner_reason: string | null; has_stack: boolean | null }>(
  'select owner, owner_source, owner_reason, has_stack from issue_groups where workspace_id = $1 and fingerprint = $2', [ws, fp]))[0];
const activity = async (ws: string, fp: string) => driver.query<{ to_value: string | null; outcome: string; shadow: boolean | null }>(
  `select to_value, detail->>'outcome' as outcome, (detail->>'shadow')::boolean as shadow from issue_activity
    where workspace_id = $1 and fingerprint = $2 and kind = 'jev_call'`, [ws, fp]);
const predictions = async (ws: string, fp: string) => driver.query<{ predicted: string; truth: string | null }>(
  `select predicted, truth from error_owner_predictions where workspace_id = $1 and fingerprint = $2 and source = 'jev'`, [ws, fp]);

describe('the kind gate counts only a person\'s grades', () => {
  it('30 right grades by the system actor prove nothing; by a person they do', async () => {
    const { ws } = await site();
    await grades(ws, 'exception', JEV_KIND_MIN_GRADED, GDPR_SYSTEM_ACTOR_ID);
    expect((await jevKindGates(driver, AT)).get('exception')).toMatchObject({ graded: 0, placing: false });
    await grades(ws, 'exception', JEV_KIND_MIN_GRADED, PERSON);
    expect((await jevKindGates(driver, AT)).get('exception')).toMatchObject({ graded: JEV_KIND_MIN_GRADED, right: JEV_KIND_MIN_GRADED, placing: true });
  });

  it('a grade with no grader recorded is not a person\'s', async () => {
    const { ws } = await site();
    await grades(ws, 'request', JEV_KIND_MIN_GRADED, null);
    expect((await jevKindGates(driver, AT)).get('request')).toMatchObject({ graded: 0, placing: false });
  });
});

describe('shadow ask: while "exception" does not place, Jev answers new stackless exceptions as predictions only', () => {
  it('a stackless exception is asked; the answer is stored as a prediction; the issue is not placed and keeps its reason', async () => {
    const { ws, funnel } = await site();
    const fp = await ingest(ws, funnel, false, '2000-05-30T10:00:00.000Z');
    const before = await issue(ws, fp);
    expect(before).toMatchObject({ owner: 'unknown', owner_source: 'rule', has_stack: false });
    calls.length = 0;
    const outcomes = await sweepJev(driver, ws, { env: ENV, fetchImpl: replies('platform'), now: () => AT });
    expect(outcomes).toEqual(['shadow']);
    expect(calls).toEqual(['platform']);
    expect(await predictions(ws, fp)).toEqual([{ predicted: 'platform', truth: null }]);
    expect(await issue(ws, fp)).toEqual(before);
  });

  it('an exception WITH a stack is not asked while the kind does not place', async () => {
    const { ws, funnel } = await site();
    const fp = await ingest(ws, funnel, true, '2000-05-30T11:00:00.000Z');
    expect(await issue(ws, fp)).toMatchObject({ owner: 'unknown', has_stack: true });
    calls.length = 0;
    await sweepJev(driver, ws, { env: ENV, fetchImpl: replies('platform'), now: () => AT });
    expect(calls).toEqual([]);
    expect(await predictions(ws, fp)).toEqual([]);
  });

  it('with 30 or more waiting ungraded, it stops asking', async () => {
    const { ws, funnel } = await site();
    for (let i = 0; i < 30; i++) {
      const w = await ingest(ws, funnel, false, `2000-05-${String(1 + (i % 28)).padStart(2, '0')}T09:00:00.000Z`);
      await driver.exec(`insert into error_owner_predictions (workspace_id, fingerprint, predicted, source, predicted_at) values ($1, $2, 'apps', 'jev', $3)`, [ws, w, BASE]);
    }
    const fresh = await ingest(ws, funnel, false, '2000-05-31T09:00:00.000Z');
    calls.length = 0;
    await sweepJev(driver, ws, { env: ENV, fetchImpl: replies('platform'), now: () => AT });
    expect(calls).toEqual([]);
    expect(await predictions(ws, fresh)).toEqual([]);
  });
});

/** Review of #2393 (Bugs Lead): "nothing shown" holds for the activity row too; a person's answer mid-ask wins; and the
 *  shadow pass runs as cvl_cron, the role watch-sweep runs as (the 5 Nov 02:35Z failure class). */
describe('shadow ask, review of #2393', () => {
  it('the shadow ask\'s activity row carries no answer (readActivity sends it to the owner\'s browser)', async () => {
    const { ws, funnel } = await site();
    const fp = await ingest(ws, funnel, false, '2000-05-30T12:00:00.000Z');
    await sweepJev(driver, ws, { env: ENV, fetchImpl: replies('browser'), now: () => AT });
    const rows = await driver.query<{ to_value: string | null; outcome: string }>(
      `select to_value, detail->>'outcome' as outcome from issue_activity where workspace_id = $1 and fingerprint = $2 and kind = 'jev_call'`, [ws, fp]);
    expect(rows).toEqual([{ to_value: null, outcome: 'shadow' }]);
  });

  it('a person answers while Jev is answering: no prediction is stored for that issue', async () => {
    const { ws, funnel } = await site();
    const fp = await ingest(ws, funnel, false, '2000-05-30T13:00:00.000Z');
    const answeredMidAsk: typeof fetch = (async () => {
      await driver.exec(`update issue_groups set owner = 'apps', owner_source = 'owner' where workspace_id = $1 and fingerprint = $2`, [ws, fp]);
      return new Response(JSON.stringify({ answers: { q: { type: 'choice', choice: 'platform', confidence: 1, probabilities: {} } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const outcomes = await sweepJev(driver, ws, { env: ENV, fetchImpl: answeredMidAsk, now: () => AT });
    expect(outcomes).toEqual(['discarded']);
    expect(await predictions(ws, fp)).toEqual([]);
    expect(await activity(ws, fp)).toEqual([{ to_value: null, outcome: 'discarded', shadow: true }]);
  });

  // Delta review of #2393 (Bugs Lead, LOW): every way a shadow ask ends is hidden, not only 'shadow'. The outcome keeps
  // its name ('failed' stays retryable, the breaker still counts it); the row says shadow and carries no answer.
  it.each([
    ['unclear', 'unclear', 1],
    ['a low-confidence answer', 'platform', 0.2],
  ])('a shadow ask that ends %s: no answer in the activity row, marked shadow, no prediction', async (_, choice, confidence) => {
    const { ws, funnel } = await site();
    const fp = await ingest(ws, funnel, false, '2000-05-30T15:00:00.000Z');
    const reply: typeof fetch = (async () => new Response(JSON.stringify({ answers: { q: { type: 'choice', choice, confidence, probabilities: {} } } }), { status: 200 })) as unknown as typeof fetch;
    expect(await sweepJev(driver, ws, { env: ENV, fetchImpl: reply, now: () => AT })).toEqual(['discarded']);
    expect(await activity(ws, fp)).toEqual([{ to_value: null, outcome: 'discarded', shadow: true }]);
    expect(await predictions(ws, fp)).toEqual([]);
  });

  it('as cvl_cron on a fresh migration: the shadow pass asks and stores its prediction, no permission error', async () => {
    const cdb = new ConvertlyftDb(await openDriver({ memory: true, beforeMigrations: (x) => x.exec('create role cvl_local_ro login bypassrls') }));
    const cd = cdb.rawDriver();
    const w = await cdb.createWorkspace('s42 as cron', SITE);
    const fp = await ingest(w.workspace_id, w.funnel_id, false, '2000-05-30T14:00:00.000Z', cdb);
    await cd.exec(`insert into runtime_flags (name, enabled) values ($1, true)`, [JEV_KIND_GATE_FLAG]);
    resetFlagReadersForTesting();
    await cd.exec('set role cvl_cron');
    let outcomes;
    try {
      outcomes = await sweepJev(cd, w.workspace_id, { env: ENV, fetchImpl: replies('network'), now: () => AT });
    } finally {
      await cd.exec('reset role');
    }
    expect(outcomes).toEqual(['shadow']);
    expect(await cd.query(`select predicted, truth from error_owner_predictions where workspace_id = $1 and fingerprint = $2 and source = 'jev'`, [w.workspace_id, fp]))
      .toEqual([{ predicted: 'network', truth: null }]);
    await cdb.close();
  }, 180_000);
});
