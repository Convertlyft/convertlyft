import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { backfillWorkspaceErrors } from '../../../packages/db/src/error-backfill';
import { sweepErrorLifecycle } from '../../../packages/db/src/error-lifecycle-store';
import type { Transports } from '../../../packages/db/src/destination-deliver';
import { validateDestinationPayload, type DestinationPayload } from '../../../packages/db/src/destination-payload';
import { messageAsText, messageFor } from '../../../packages/db/src/destination-message';
import { upsertDestination } from '../../../packages/db/src/destination-store';
import {
  MAX_NOTIFY_ATTEMPTS, MONEY_VISITS_FLOOR, NEW_WAIT_DAYS, bodyFor, errorFinding, notifyErrorChanges, type ErrorNotifyDeps,
} from '../lib/error-notify.ts';

/**
 * Errors room Task 13 (spec §12, Q7; plan correction C5; fix round 1): error state changes reach the
 * workspace's existing Destinations, through the existing rule (`routeFinding`) and delivery log.
 *
 * EVERY notification is read off an `issue_activity` system state row — the lifecycle sweep's, the fix
 * verdict's and ingest's alike — and the row is the episode: the key is `error:<fp>:<state>:<row id>`,
 * so a second escalation, a second came-back or a return from set-aside is its own message, while one
 * row is sent once. A row is settled only when no destination failed; a failure is retried next sweep,
 * at most `MAX_NOTIFY_ATTEMPTS` times. Overlapping sweeps never send one row twice.
 *
 * CVL-388 S21, the alert budget: only two changes are sent at once — an error that came back ("your code"
 * → high impact, the apps bucket → "everything"), and a NEW error in "your code" that at least
 * MONEY_VISITS_FLOOR visits hit on a money page. Everything else (getting worse, stayed fixed, a new error
 * elsewhere) is settled unsent and waits for the weekly report. Never: a set-aside owner, `unknown`,
 * `platform`, an issue set aside, an own visit.
 */

const SITE = 'https://shop-a.example';

let db: ConvertlyftDb;
let driver: PgDriver;

interface Sent { label: string; payload: DestinationPayload }

/** Transports that record instead of reaching the network; `fails` decides which attempts fail. */
function recorder(o: { fails?: (label: string, attempt: number) => boolean; delayMs?: number } = {}) {
  const sent: Sent[] = [];
  const attempts = new Map<string, number>();
  const send = async (d: { label: string }, payload: DestinationPayload) => {
    const attempt = (attempts.get(d.label) ?? 0) + 1;
    attempts.set(d.label, attempt);
    if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
    if (o.fails?.(d.label, attempt)) return { ok: false as const, because: 'The hook did not answer.', detail: null, statusCode: 502 };
    sent.push({ label: d.label, payload });
    return { ok: true as const, statusCode: 200 };
  };
  const transports: Transports = { webhook: send, slack: send, telegram: send, email: send };
  return { sent, attempts, deps: { transports, appBaseUrl: null } as ErrorNotifyDeps };
}

interface Site { id: string; name: string; funnel: string }

/** A workspace on a paid plan (so a webhook is allowed) with the two settings of the one toggle. */
async function site(name: string): Promise<Site> {
  const created = await db.createWorkspace(name, SITE);
  const id = created.workspace_id;
  await driver.exec(`update workspaces set plan = 'growth' where id = $1`, [id]);
  await upsertDestination(driver, {
    workspaceId: id, kind: 'webhook', label: 'the alerts hook', config: { url: 'https://hooks.example/a' },
    targetKey: 'hook-a', severityThreshold: 'high_impact',
  });
  await upsertDestination(driver, {
    workspaceId: id, kind: 'webhook', label: 'the everything hook', config: { url: 'https://hooks.example/b' },
    targetKey: 'hook-b', severityThreshold: 'everything',
  });
  return { id, name, funnel: created.funnel_id };
}

async function issue(
  ws: string, fp: string,
  o: { owner?: string; ownerSource?: string; status?: string; substatus?: string | null; firstSeen?: string } = {},
) {
  await driver.exec(
    `insert into issue_groups (workspace_id, fingerprint, title, level, first_seen, last_seen, event_count,
       kind, owner, owner_source, status, substatus)
     values ($1, $2, $3, 'error', ${o.firstSeen ?? 'now()'}, now(), 4, 'exception', $4, $7, $5, $6)`,
    [ws, fp, `TypeError: ${fp} is undefined`, o.owner ?? 'yours', o.status ?? 'new', o.substatus ?? null, o.ownerSource ?? 'rule'],
  );
}

/** `n` visits (distinct sessions) in which error `fp` happened on `path` — what makes a "new" one news. */
async function visits(ws: string, fp: string, n: number, path = '/cart') {
  await driver.exec(
    `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at,
       is_internal, properties, issue_fingerprint)
     select $1, gen_random_uuid(), 'exception', gen_random_uuid(), gen_random_uuid()::text, $3, now(), now(),
            false, '{}'::jsonb, $2
       from generate_series(1, $4)`,
    [ws, fp, path, n],
  );
}

/** A system state row, shaped exactly as the lifecycle, the verdict and ingest write theirs. */
async function moved(ws: string, fp: string, from: string | null, to: string, detail: Record<string, unknown> = {}): Promise<string> {
  const [row] = await driver.query<{ id: string }>(
    `insert into issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
     values ($1, $2, now(), 'system', 'state', $3, $4, $5) returning id`,
    [ws, fp, from, to, JSON.stringify(detail)],
  );
  return row!.id;
}

/** Back-dates a row: it has waited `days` days. */
const aged = (id: string, days: number) => driver.exec(`update issue_activity set at = at - make_interval(days => $2::int) where id = $1`, [id, days]);

async function rowState(id: string) {
  const [row] = await driver.query<{ notified: boolean; notify_attempts: number; claimed: boolean }>(
    `select notified_at is not null as notified, notify_attempts, notify_claimed_at is not null as claimed
       from issue_activity where id = $1`, [id]);
  return row!;
}

async function deliveries(ws: string, stableKey: string) {
  return driver.query<{ label: string; outcome: string; because: string; dedupe_bucket: string | null; reason: string }>(
    `select dest.label, d.outcome, d.because, d.dedupe_bucket, d.reason
       from destination_deliveries d join destinations dest on dest.id = d.destination_id
      where d.workspace_id = $1 and d.stable_key = $2 order by d.attempted_at, dest.label`,
    [ws, stableKey],
  );
}

const delivered = async (ws: string, stableKey: string) =>
  (await deliveries(ws, stableKey)).filter((r) => r.outcome === 'delivered').map((r) => r.label).sort();

async function logRows(ws: string): Promise<number> {
  const [row] = await driver.query<{ n: number }>(`select count(*)::int as n from destination_deliveries where workspace_id = $1`, [ws]);
  return row!.n;
}

const notify = (ws: Site, deps: ErrorNotifyDeps) => notifyErrorChanges(driver, ws, deps);
const BOTH = ['the alerts hook', 'the everything hook'];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// --------------------------------------------------------------------------- the mapping table ---

describe('errorFinding — which change is news, and how loud', () => {
  const find = (to: string, owner: string, status = 'new', money_visits?: number) =>
    errorFinding({ fingerprint: 'fp', to, episode: 'a1' }, { owner, status, money_visits });

  it('the budget: your code going new on money pages, at the floor, is high impact; under it, or unknown, is not news', () => {
    expect(MONEY_VISITS_FLOOR).toBe(5);
    expect(find('new', 'yours', 'new', 5)).toEqual({ stableKey: 'error:fp:new:a1', severity: 'broken', status: 'open' });
    expect(find('new', 'yours', 'new', 4)).toBeNull();
    expect(find('new', 'yours', 'new')).toBeNull();
    expect(find('new', 'apps', 'new', 50)).toBeNull();
  });

  it('came back is news for your code (high impact) and an app you added ("everything"); getting worse and stayed fixed wait', () => {
    expect(find('regressed', 'yours')).toEqual({ stableKey: 'error:fp:regressed:a1', severity: 'broken', status: 'regressed' });
    expect(find('regressed', 'apps')).toEqual({ stableKey: 'error:fp:regressed:a1', severity: 'info', status: 'regressed' });
    for (const owner of ['yours', 'apps']) {
      expect(find('escalating', owner, 'escalating', 50), `${owner} escalating`).toBeNull();
      expect(find('stayed_fixed', owner, 'resolved', 50), `${owner} stayed_fixed`).toBeNull();
    }
  });

  it('ongoing, a plain resolve and a set-aside are not news', () => {
    for (const to of ['ongoing', 'resolved', 'ignored']) expect(find(to, 'yours'), to).toBeNull();
  });

  it('never a set-aside owner, never unknown, never platform', () => {
    for (const owner of ['ours', 'browser', 'network', 'unknown', 'platform']) {
      for (const to of ['new', 'escalating', 'regressed', 'stayed_fixed']) expect(find(to, owner, 'new', 50), `${owner} ${to}`).toBeNull();
    }
  });

  it('never an issue set aside, and never an own visit', () => {
    expect(find('regressed', 'yours', 'ignored')).toBeNull();
    expect(find('new', 'yours', 'ignored', 50)).toBeNull();
    expect(errorFinding({ fingerprint: 'own:fp', to: 'new', episode: 'a1' }, { owner: 'yours', status: 'new', money_visits: 50 })).toBeNull();
    expect(errorFinding({ fingerprint: 'own:fp', to: 'regressed', episode: 'a1' }, { owner: 'yours', status: 'regressed' })).toBeNull();
  });
});

// --------------------------------------------------------------------------- the deliveries ---

describe('notifyErrorChanges — every state row, through the destinations the workspace already has', () => {
  it('your code going new: one delivery per destination; the row is settled and never sent again', async () => {
    const ws = await site('Shop A');
    await issue(ws.id, 'fp-new');
    await visits(ws.id, 'fp-new', MONEY_VISITS_FLOOR);
    const row = await moved(ws.id, 'fp-new', null, 'new');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-new:new:${row}`)).toEqual(BOTH);
    expect(await rowState(row)).toEqual({ notified: true, notify_attempts: 0, claimed: false });

    await notify(ws, deps);
    expect(sent).toHaveLength(2);
    const rows = await deliveries(ws.id, `error:fp-new:new:${row}`);
    expect(rows.every((r) => r.reason === 'finding' && r.dedupe_bucket === 'broken/open')).toBe(true);
  });

  it('a browser issue: nothing, not even a row — and its state rows are settled, not left to linger', async () => {
    const ws = await site('Shop B');
    await issue(ws.id, 'fp-extension', { owner: 'browser' });
    const rows = [await moved(ws.id, 'fp-extension', null, 'new'), await moved(ws.id, 'fp-extension', 'new', 'escalating')];
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
    for (const id of rows) expect((await rowState(id)).notified).toBe(true);
  });

  it('Jev placing an issue with the browser changes only its owner — status stays "new" — and it still never notifies', async () => {
    const ws = await site('Shop J');
    await issue(ws.id, 'fp-jev-browser', { owner: 'browser' });
    await driver.exec(`update issue_groups set owner_source = 'jev' where workspace_id = $1 and fingerprint = $2`, [ws.id, 'fp-jev-browser']);
    await moved(ws.id, 'fp-jev-browser', null, 'new');
    await moved(ws.id, 'fp-jev-browser', 'new', 'escalating');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
  });

  it('an apps issue coming back: delivered only on "everything"; high impact says why it held it back. Its "new" waits', async () => {
    const ws = await site('Shop C');
    await issue(ws.id, 'fp-plugin', { owner: 'apps', status: 'regressed' });
    await visits(ws.id, 'fp-plugin', MONEY_VISITS_FLOOR);
    const created = await moved(ws.id, 'fp-plugin', null, 'new');
    const row = await moved(ws.id, 'fp-plugin', 'resolved', 'regressed');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent.map((s) => s.label)).toEqual(['the everything hook']);
    expect(await deliveries(ws.id, `error:fp-plugin:new:${created}`)).toEqual([]);
    expect((await rowState(created)).notified).toBe(true);
    const held = (await deliveries(ws.id, `error:fp-plugin:regressed:${row}`)).find((r) => r.label === 'the alerts hook');
    expect(held).toMatchObject({ outcome: 'skipped' });
    expect(held!.because).toContain('high-impact to-dos only');
  });

  it('unknown, platform, an issue the owner set aside and an owner corrected since: nothing', async () => {
    const ws = await site('Shop D');
    await issue(ws.id, 'fp-unknown', { owner: 'unknown' });
    await issue(ws.id, 'fp-platform', { owner: 'platform' });
    await issue(ws.id, 'fp-aside', { status: 'ignored', substatus: 'until_condition' });
    await issue(ws.id, 'fp-corrected', { owner: 'browser' }); // was "yours" when it moved; the row decides
    for (const fp of ['fp-unknown', 'fp-platform', 'fp-aside', 'fp-corrected']) await moved(ws.id, fp, 'ongoing', 'escalating');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
  });

  it('the verdict’s stayed fixed waits for the weekly report, settled unsent; a resolve with no verdict is not news', async () => {
    const ws = await site('Shop E');
    await issue(ws.id, 'fp-held', { status: 'resolved', substatus: 'stayed_fixed' });
    await visits(ws.id, 'fp-held', MONEY_VISITS_FLOOR);
    const row = await moved(ws.id, 'fp-held', 'ongoing', 'resolved', { verdict: 'stayed_fixed', markedAt: '2026-09-20T00:00:00.000Z' });
    const plain = await moved(ws.id, 'fp-held', 'ongoing', 'resolved');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
    for (const id of [row, plain]) expect(await rowState(id)).toEqual({ notified: true, notify_attempts: 0, claimed: false });
    // Final review, item 14: the close counts PAGE LOADS since the fix (error-verdict-store.ts), not
    // people — one person can load a page many times. The words say what was measured.
    const text = bodyFor('ongoing', 'stayed_fixed', 'yours', 'rule');
    expect(text).toContain('the pages it was on have been loaded enough times');
    expect(text).not.toMatch(/people have visited/);
  });

  it('escalating, falling back and escalating again is no message — each move settled unsent, for the weekly report', async () => {
    const ws = await site('Shop F');
    await issue(ws.id, 'fp-flap', { status: 'escalating' });
    await visits(ws.id, 'fp-flap', MONEY_VISITS_FLOOR);
    const { sent, deps } = recorder();

    const first = await moved(ws.id, 'fp-flap', 'ongoing', 'escalating');
    await notify(ws, deps);
    await moved(ws.id, 'fp-flap', 'escalating', 'ongoing');
    await notify(ws, deps);
    const second = await moved(ws.id, 'fp-flap', 'ongoing', 'escalating');
    await notify(ws, deps);

    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
    for (const id of [first, second]) expect(await rowState(id)).toEqual({ notified: true, notify_attempts: 0, claimed: false });
  });

  it('a second came-back — a second fix that did not hold — is sent too', async () => {
    const ws = await site('Shop G');
    await issue(ws.id, 'fp-again', { status: 'regressed' });
    const { sent, deps } = recorder();

    const first = await moved(ws.id, 'fp-again', 'resolved', 'regressed');
    await notify(ws, deps);
    const second = await moved(ws.id, 'fp-again', 'regressed', 'regressed'); // reads regressed → regressed
    await notify(ws, deps);

    expect(await delivered(ws.id, `error:fp-again:regressed:${first}`)).toEqual(BOTH);
    expect(await delivered(ws.id, `error:fp-again:regressed:${second}`)).toEqual(BOTH);
    expect((await deliveries(ws.id, `error:fp-again:regressed:${second}`))[0]!.dedupe_bucket).toBe('broken/regressed');
    expect(sent[3]!.payload.finding.title).toBe('Came back: TypeError: fp-again is undefined');
  });

  it('back from set-aside after its "new" was announced is announced again', async () => {
    const ws = await site('Shop K');
    await issue(ws.id, 'fp-back');
    await visits(ws.id, 'fp-back', MONEY_VISITS_FLOOR);
    const { sent, deps } = recorder();

    const created = await moved(ws.id, 'fp-back', null, 'new');
    await notify(ws, deps);
    const back = await moved(ws.id, 'fp-back', 'ignored', 'new');
    await notify(ws, deps);

    expect(await delivered(ws.id, `error:fp-back:new:${created}`)).toEqual(BOTH);
    expect(await delivered(ws.id, `error:fp-back:new:${back}`)).toEqual(BOTH);
    expect(sent[2]!.payload.finding.body).toContain('back on your list');
  });

  it('a new error in your code: 5 visits on /cart is sent; 4 visits, or 5 on /blog, waits — and is sent once it gets there', async () => {
    const ws = await site('Shop M');
    for (const [fp, n, path] of [['fp-cart5', 5, '/cart'], ['fp-cart4', 4, '/cart'], ['fp-blog5', 5, '/blog']] as const) {
      await issue(ws.id, fp);
      await visits(ws.id, fp, n, path);
    }
    const cart5 = await moved(ws.id, 'fp-cart5', null, 'new');
    const cart4 = await moved(ws.id, 'fp-cart4', null, 'new');
    const blog5 = await moved(ws.id, 'fp-blog5', null, 'new');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-cart5:new:${cart5}`)).toEqual(BOTH);
    expect(sent).toHaveLength(2);
    expect(await logRows(ws.id)).toBe(2);
    expect(await rowState(cart5)).toEqual({ notified: true, notify_attempts: 0, claimed: false });
    // Not yet at the floor: pending, claim released, looked at again next sweep (for its first NEW_WAIT_DAYS). Released
    // as a claim already past its lease (CVL-462 row 26, CON-466), so the claim stamp stays set.
    for (const id of [cart4, blog5]) expect(await rowState(id)).toEqual({ notified: false, notify_attempts: 0, claimed: true });
    await visits(ws.id, 'fp-cart4', 1, '/cart');
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-cart4:new:${cart4}`)).toEqual(BOTH);
    expect(sent).toHaveLength(4);
    expect(await rowState(blog5)).toEqual({ notified: false, notify_attempts: 0, claimed: true });
    // Past its first week it is no longer news on its own: settled unsent.
    await driver.exec(`update issue_activity set at = now() - interval '8 days' where id = $1`, [blog5]);
    await notify(ws, deps);
    expect(await rowState(blog5)).toEqual({ notified: true, notify_attempts: 0, claimed: false });
    expect(sent).toHaveLength(4);
  });

  // CVL-462 row 26 (CON-466): a row waiting for the floor was released with no trace and kept its old `at`, so 100+
  // of them filled every sweep's batch (oldest first) and a newer row — a regression included — never got one.
  it('a hundred-odd rows waiting for the floor never starve a newer one: it goes out the next sweep', async () => {
    const ws = await site('Shop W');
    await issue(ws.id, 'fp-wait'); // your code, new, no money-page visits: every row of it waits
    await driver.exec(
      `insert into issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
       select $1, 'fp-wait', now() - interval '1 hour', 'system', 'state', null, 'new', '{}'::jsonb from generate_series(1, 120)`,
      [ws.id],
    );
    await issue(ws.id, 'fp-came-back', { status: 'regressed' });
    const back = await moved(ws.id, 'fp-came-back', 'resolved', 'regressed');
    const { deps } = recorder();
    await notify(ws, deps); // takes 100 waiting rows, the oldest
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-came-back:regressed:${back}`)).toEqual(BOTH);
  });

  it('money-page visits count only in the error\'s first NEW_WAIT_DAYS (Pane 4, PRE-PASS #1072: bounded read)', async () => {
    const ws = await site('Shop B');
    await issue(ws.id, 'fp-old', { firstSeen: "now() - interval '10 days'" });
    await visits(ws.id, 'fp-old', 6, '/cart'); // all after first_seen + 7 days
    const row = await moved(ws.id, 'fp-old', null, 'new');
    const { sent, deps } = recorder();
    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await rowState(row)).toEqual({ notified: false, notify_attempts: 0, claimed: true }); // released past its lease (CON-466)
  });

  it('a workspace with no destinations writes nothing, and settles its rows', async () => {
    const id = (await db.createWorkspace('Nowhere', SITE)).workspace_id;
    await issue(id, 'fp-lonely');
    const row = await moved(id, 'fp-lonely', null, 'new');
    const { sent, deps } = recorder();
    await notifyErrorChanges(driver, { id, name: 'Nowhere' }, deps);
    expect(sent).toEqual([]);
    expect((await rowState(row)).notified).toBe(true);
  });
});

describe('a failed delivery is retried, a bounded number of times', () => {
  it('fails on one destination: that one is retried next sweep, the other is not sent twice', async () => {
    const ws = await site('Shop R');
    await issue(ws.id, 'fp-retry');
    await visits(ws.id, 'fp-retry', MONEY_VISITS_FLOOR);
    const row = await moved(ws.id, 'fp-retry', null, 'new');
    const { sent, attempts, deps } = recorder({ fails: (label, attempt) => label === 'the alerts hook' && attempt === 1 });

    await notify(ws, deps);
    expect(await rowState(row)).toEqual({ notified: false, notify_attempts: 1, claimed: false });
    await notify(ws, deps);

    expect(await rowState(row)).toEqual({ notified: true, notify_attempts: 1, claimed: false });
    expect(Object.fromEntries(attempts)).toEqual({ 'the alerts hook': 2, 'the everything hook': 1 });
    expect(sent.map((s) => s.label).sort()).toEqual(BOTH);
    expect((await deliveries(ws.id, `error:fp-retry:new:${row}`)).map((r) => `${r.label} ${r.outcome}`)).toEqual([
      'the alerts hook failed', 'the everything hook delivered', 'the alerts hook delivered',
    ]);
  });

  it(`gives up after ${MAX_NOTIFY_ATTEMPTS} attempts, says so in the log, and never tries again`, async () => {
    const ws = await site('Shop S');
    await issue(ws.id, 'fp-down');
    await visits(ws.id, 'fp-down', MONEY_VISITS_FLOOR);
    const row = await moved(ws.id, 'fp-down', null, 'new');
    const { attempts, deps } = recorder({ fails: (label) => label === 'the alerts hook' });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    for (let i = 1; i <= MAX_NOTIFY_ATTEMPTS; i += 1) {
      await notify(ws, deps);
      expect(await rowState(row), `after sweep ${i}`).toEqual({ notified: i === MAX_NOTIFY_ATTEMPTS, notify_attempts: i, claimed: false });
    }
    await notify(ws, deps);
    expect(attempts.get('the alerts hook')).toBe(MAX_NOTIFY_ATTEMPTS);
    expect(attempts.get('the everything hook')).toBe(1);
    expect(logged.mock.calls.flat().join(' ')).toContain(`gave up on error:fp-down:new:${row}`);
  });
});

describe('overlapping sweeps never send one row twice', () => {
  it('two sweeps at once: the second finds the row claimed', async () => {
    const ws = await site('Shop O');
    await issue(ws.id, 'fp-race');
    await visits(ws.id, 'fp-race', MONEY_VISITS_FLOOR);
    await moved(ws.id, 'fp-race', null, 'new');
    const { sent, deps } = recorder({ delayMs: 20 });

    await Promise.all([notify(ws, deps), notify(ws, deps)]);
    expect(sent).toHaveLength(2);
  });

  it('a claim a crashed sweep left behind holds for its lease, then is taken again', async () => {
    const ws = await site('Shop L');
    await issue(ws.id, 'fp-lease');
    await visits(ws.id, 'fp-lease', MONEY_VISITS_FLOOR);
    const row = await moved(ws.id, 'fp-lease', null, 'new');
    const { sent, deps } = recorder();

    await driver.exec(`update issue_activity set notify_claimed_at = now() - interval '1 minute' where id = $1`, [row]);
    await notify(ws, deps);
    expect(sent).toEqual([]);

    await driver.exec(`update issue_activity set notify_claimed_at = now() - interval '20 minutes' where id = $1`, [row]);
    await notify(ws, deps);
    expect(sent).toHaveLength(2);
    expect((await rowState(row)).notified).toBe(true);
  });
});

describe('the message — the destination contract, in the owner’s words', () => {
  it('is a valid payload that names the issue, its state and the room, and says nothing it cannot back', async () => {
    const ws = await site('Shop H');
    await issue(ws.id, 'fp-words', { status: 'regressed' });
    const row = await moved(ws.id, 'fp-words', 'resolved', 'regressed');
    const { sent, deps } = recorder();

    await notify(ws, { ...deps, appBaseUrl: 'https://convertlyft.example/' });
    const { payload } = sent[0]!;
    expect(validateDestinationPayload(payload)).toEqual({ ok: true });
    expect(payload.reason).toBe('finding');
    expect(payload.workspace).toEqual({ id: ws.id, name: 'Shop H' });
    expect(payload.finding).toMatchObject({
      key: `error:fp-words:regressed:${row}`,
      severity: 'broken',
      title: 'Came back: TypeError: fp-words is undefined',
      surface: 'errors',
      status: 'regressed',
      measurement: null,
    });
    // The dashboard is hash-routed.
    expect(payload.links.room).toBe(`https://convertlyft.example/app#/errors?ws=${ws.id}`);

    const text = messageAsText(messageFor(payload));
    expect(text).toContain('Broken · Shop H — Came back: TypeError: fp-words is undefined');
    expect(text).toContain('your code');
    expect(text.toLowerCase()).not.toContain('user');
    expect(text).not.toMatch(/\d+ (times|people)/);
  });

  // Final review, item 7: an owner Jev placed is modelled; outside the room it is still never a fact.
  it('an owner the classifier placed is said as our estimate; one a rule placed is not', async () => {
    const ws = await site('Shop J');
    await issue(ws.id, 'fp-est', { owner: 'apps', ownerSource: 'jev', status: 'regressed' });
    await issue(ws.id, 'fp-rule', { owner: 'apps', status: 'regressed' });
    await moved(ws.id, 'fp-est', 'resolved', 'regressed');
    await moved(ws.id, 'fp-rule', 'resolved', 'regressed');
    const { sent, deps } = recorder();

    await notify(ws, deps);
    const textOf = (fp: string) => messageAsText(messageFor(sent.find((s) => s.payload.finding.key.startsWith(`error:${fp}:`))!.payload));
    expect(textOf('fp-est')).toContain('Our estimate: it comes from an app or plugin you added');
    expect(textOf('fp-est')).not.toMatch(/jev|classifier|model/i);
    expect(textOf('fp-est')).not.toContain('It comes from an app');
    expect(textOf('fp-rule')).toContain('It comes from an app or plugin you added');
    expect(textOf('fp-rule')).not.toContain('estimate');
  });
});

// --------------------------------------------------------------------------- the writers, for real ---

describe('the writers, for real: ingest, the lifecycle sweep, a backfill', () => {
  /** What the archived ingest route does for one exception from a customer's visitor. */
  async function ingest(ws: Site, value: string, at: string, session: string | null = null) {
    const visitor = await db.findOrCreateVisitor(ws.id, `visitor-${randomUUID()}`);
    const properties = {
      kind: 'error', message: `Uncaught TypeError: ${value}`, lineno: 12, colno: 3, level: 'error',
      exception: { type: 'TypeError', value, frames: [{ fn: 'handleClick', file: `${SITE}/assets/app-DkT3x9Qa.js`, line: 12, col: 3, in_app: true }] },
      mechanism: { type: 'onerror', handled: false }, path: '/cart', url: `${SITE}/cart`,
      ...(session ? { session_id: session } : {}),
    };
    const prepared = await db.prepareErrorEvent(ws.id, 'exception', properties);
    await db.insertEvent({
      workspaceId: ws.id, funnelId: ws.funnel, eventId: randomUUID(), visitorRowId: visitor, eventKey: 'exception',
      stageId: null, occurredAt: at, receivedAt: at, properties, isInternal: false, issueFingerprint: prepared!.fingerprint,
    });
    await db.upsertErrorIssue(ws.id, prepared!, 'error', at);
    return prepared!.fingerprint;
  }

  const keysSent = (sent: Sent[]) => [...new Set(sent.map((s) => s.payload.finding.key.split(':').slice(0, 3).join(':')))];

  it('ingest’s new issue and its came-back are each sent once', async () => {
    const ws = await site('Shop I');
    const { sent, deps } = recorder();
    // A new error is news once MONEY_VISITS_FLOOR visits hit it on a money page (here, /cart).
    let fp = '';
    for (let i = 0; i < MONEY_VISITS_FLOOR; i += 1) {
      fp = await ingest(ws, 'cart.items is undefined', new Date(Date.now() - 60_000).toISOString(), `session-${randomUUID()}`);
    }

    await notify(ws, deps);
    await notify(ws, deps);
    expect(keysSent(sent)).toEqual([`error:${fp}:new`]);
    expect(sent).toHaveLength(2);

    await driver.exec(
      `update issue_groups set status = 'resolved', resolved_at = now() - interval '30 seconds'
        where workspace_id = $1 and fingerprint = $2`, [ws.id, fp]);
    await ingest(ws, 'cart.items is undefined', new Date().toISOString());
    await notify(ws, deps);
    await notify(ws, deps);
    expect(keysSent(sent)).toEqual([`error:${fp}:new`, `error:${fp}:regressed`]);
    expect(sent).toHaveLength(4);
  });

  it('the lifecycle sweep’s escalation is read off the row it wrote, and settled unsent — it waits for the weekly report', async () => {
    const ws = await site('Shop W');
    await issue(ws.id, 'fp-spike', { status: 'ongoing', firstSeen: "now() - interval '72 hours'" });
    for (const [hoursAgo, n] of [[70, 1], [20, 2], [0.5, 25]] as const) {
      await driver.exec(
        `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, occurred_at, received_at,
           is_internal, properties, issue_fingerprint)
         select $1, gen_random_uuid(), 'exception', gen_random_uuid(), 's', now() - $2 * interval '1 hour',
                now() - $2 * interval '1 hour', false, '{}'::jsonb, 'fp-spike'
           from generate_series(1, $3)`,
        [ws.id, hoursAgo, n],
      );
    }
    expect((await sweepErrorLifecycle(driver, ws.id, new Date())).map((c) => c.to)).toEqual(['escalating']);
    const { sent, deps } = recorder();

    await notify(ws, deps);
    expect(sent).toEqual([]);
    expect(await logRows(ws.id)).toBe(0);
    const rows = await driver.query<{ id: string }>(
      `select id from issue_activity where workspace_id = $1 and fingerprint = 'fp-spike' and kind = 'state' and to_value = 'escalating'`, [ws.id]);
    expect(rows).toHaveLength(1);
    expect(await rowState(rows[0]!.id)).toEqual({ notified: true, notify_attempts: 0, claimed: false });
  });

  it('a backfill’s groups are not news — it regroups what was already there', async () => {
    const ws = await site('Shop V');
    await ingest(ws, 'checkout is undefined', new Date(Date.now() - 60_000).toISOString());
    await driver.exec(`delete from issue_groups where workspace_id = $1`, [ws.id]);
    await driver.exec(`delete from issue_activity where workspace_id = $1`, [ws.id]);

    await backfillWorkspaceErrors(driver, ws.id, true);
    const [created] = await driver.query<{ n: number }>(
      `select count(*)::int as n from issue_activity where workspace_id = $1 and kind = 'state' and to_value = 'new'`, [ws.id]);
    expect(created!.n).toBe(1);
    const { sent, deps } = recorder();
    await notify(ws, deps);
    expect(sent).toEqual([]);
  });
});

describe('CVL-516 (owner 2026-10-31): with CVL_ERRORS_HOME_VISIT on, a group only likely bots hit is not announced', () => {
  const was = process.env.CVL_ERRORS_HOME_VISIT;
  afterEach(() => {
    if (was === undefined) delete process.env.CVL_ERRORS_HOME_VISIT;
    else process.env.CVL_ERRORS_HOME_VISIT = was;
  });
  /** `n` likely-bot visits in which error `fp` happened on the cart. */
  async function botVisits(ws: string, fp: string, n: number) {
    const visitor = await db.findOrCreateVisitor(ws, `bot-${randomUUID()}`);
    for (let i = 0; i < n; i++) {
      const session = randomUUID();
      await driver.exec(`insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, likely_bot) values ($1, $2, $3, now(), now(), true)`,
        [ws, session, visitor]);
      await driver.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, is_internal, properties, issue_fingerprint)
        values ($1, gen_random_uuid(), 'exception', $2, $3, '/cart', now(), now(), false, '{}'::jsonb, $4)`, [ws, visitor, session, fp]);
    }
  }

  it('off: announced as before. On: not announced and its row waits; once people reach the floor, it is announced', async () => {
    delete process.env.CVL_ERRORS_HOME_VISIT;
    const off = await site('Bots, flag off');
    await issue(off.id, 'fp-bots');
    await botVisits(off.id, 'fp-bots', MONEY_VISITS_FLOOR);
    const offRow = await moved(off.id, 'fp-bots', null, 'new');
    await notify(off, recorder().deps);
    expect(await delivered(off.id, `error:fp-bots:new:${offRow}`)).toEqual(BOTH);

    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const on = await site('Bots, flag on');
    await issue(on.id, 'fp-bots');
    await botVisits(on.id, 'fp-bots', MONEY_VISITS_FLOOR);
    const onRow = await moved(on.id, 'fp-bots', null, 'new');
    const { deps } = recorder();
    await notify(on, deps);
    expect(await delivered(on.id, `error:fp-bots:new:${onRow}`)).toEqual([]);
    expect((await rowState(onRow)).notified).toBe(false);
    // People hit it on money pages: no longer bot-only, and at the floor — announced on the next sweep.
    await visits(on.id, 'fp-bots', MONEY_VISITS_FLOOR);
    await notify(on, deps);
    expect(await delivered(on.id, `error:fp-bots:new:${onRow}`)).toEqual(BOTH);
  });

  it('on: the money-page floor counts people only — 2 people and 5 bots is under it, and the new row waits', async () => {
    for (const on of [false, true]) {
      if (on) process.env.CVL_ERRORS_HOME_VISIT = '1';
      else delete process.env.CVL_ERRORS_HOME_VISIT;
      const ws = await site(`Mixed, flag ${on ? 'on' : 'off'}`);
      await issue(ws.id, 'fp-mixed');
      await visits(ws.id, 'fp-mixed', MONEY_VISITS_FLOOR - 3);
      await botVisits(ws.id, 'fp-mixed', MONEY_VISITS_FLOOR);
      const row = await moved(ws.id, 'fp-mixed', null, 'new');
      await notify(ws, recorder().deps);
      expect(await delivered(ws.id, `error:fp-mixed:new:${row}`), `flag ${on ? 'on' : 'off'}`).toEqual(on ? [] : BOTH);
    }
  });

  it('on: a new row only bots saw waits on its age alone, even after a bot flood escalates the group', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Bots flooded');
    await issue(ws.id, 'fp-flood', { status: 'escalating' });
    await botVisits(ws.id, 'fp-flood', 2);
    const row = await moved(ws.id, 'fp-flood', null, 'new');
    const { deps } = recorder();
    await notify(ws, deps);
    expect((await rowState(row)).notified).toBe(false);
    // Still bots only on day NEW_WAIT_DAYS - 1: still waiting, nothing sent (review of #1897: the near side of the wait).
    await aged(row, NEW_WAIT_DAYS - 1);
    await notify(ws, deps);
    expect([(await rowState(row)).notified, await delivered(ws.id, `error:fp-flood:new:${row}`)]).toEqual([false, []]);
    // People reach the floor inside the wait: announced then, once.
    await visits(ws.id, 'fp-flood', MONEY_VISITS_FLOOR);
    await notify(ws, deps);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-flood:new:${row}`)).toEqual(BOTH);
    expect((await rowState(row)).notified).toBe(true);

    // Nobody came in NEW_WAIT_DAYS: settled unsent.
    await issue(ws.id, 'fp-flood-2', { status: 'escalating' });
    await botVisits(ws.id, 'fp-flood-2', 2);
    const late = await moved(ws.id, 'fp-flood-2', null, 'new');
    await aged(late, NEW_WAIT_DAYS);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-flood-2:new:${late}`)).toEqual([]);
    expect((await rowState(late)).notified).toBe(true);
  });

  it('on: a came-back only bots saw waits NEW_WAIT_DAYS: still waiting on day 6, a person then sends it, once; with no person it settles unsent', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Bots came back');
    await issue(ws.id, 'fp-bots-back', { status: 'regressed' });
    await botVisits(ws.id, 'fp-bots-back', 2);
    const row = await moved(ws.id, 'fp-bots-back', 'resolved', 'regressed');
    const { deps } = recorder();
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-bots-back:regressed:${row}`)).toEqual([]);
    expect((await rowState(row)).notified).toBe(false);
    await aged(row, NEW_WAIT_DAYS - 1);
    await notify(ws, deps);
    expect([(await rowState(row)).notified, await delivered(ws.id, `error:fp-bots-back:regressed:${row}`)]).toEqual([false, []]);
    await visits(ws.id, 'fp-bots-back', 1);
    await notify(ws, deps);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-bots-back:regressed:${row}`)).toEqual(BOTH);
    expect((await rowState(row)).notified).toBe(true);

    await issue(ws.id, 'fp-bots-gone', { status: 'regressed' });
    await botVisits(ws.id, 'fp-bots-gone', 2);
    const late = await moved(ws.id, 'fp-bots-gone', 'resolved', 'regressed');
    await aged(late, NEW_WAIT_DAYS);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-bots-gone:regressed:${late}`)).toEqual([]);
    expect((await rowState(late)).notified).toBe(true);
  });

  it('on: after a bot flood escalated it, a new error people reach the floor of a few at a time is sent once (review of #1897)', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Bots flooded, people trickle');
    await issue(ws.id, 'fp-trickle', { status: 'escalating' });
    await botVisits(ws.id, 'fp-trickle', 2);
    const row = await moved(ws.id, 'fp-trickle', null, 'new');
    const { deps } = recorder();
    await visits(ws.id, 'fp-trickle', 1);
    await notify(ws, deps);
    expect([(await rowState(row)).notified, await delivered(ws.id, `error:fp-trickle:new:${row}`)]).toEqual([false, []]);
    await visits(ws.id, 'fp-trickle', MONEY_VISITS_FLOOR - 1);
    await notify(ws, deps);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-trickle:new:${row}`)).toEqual(BOTH);
  });

  it('on: the came-back decides, not the group\'s past (Orch ruling): people before it, only bots since → it waits; a person since → sent', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Came back to bots');
    await issue(ws.id, 'fp-past-people', { status: 'regressed' });
    await driver.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at,
       is_internal, properties, issue_fingerprint)
     values ($1, gen_random_uuid(), 'exception', gen_random_uuid(), gen_random_uuid()::text, '/cart', now() - interval '2 days',
       now() - interval '2 days', false, '{}'::jsonb, 'fp-past-people')`, [ws.id]);
    await botVisits(ws.id, 'fp-past-people', 2);
    const row = await moved(ws.id, 'fp-past-people', 'resolved', 'regressed');
    const { deps } = recorder();
    await notify(ws, deps);
    expect([(await rowState(row)).notified, await delivered(ws.id, `error:fp-past-people:regressed:${row}`)]).toEqual([false, []]);
    await visits(ws.id, 'fp-past-people', 1);
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-past-people:regressed:${row}`)).toEqual(BOTH);
  });

  // Review of #1897 r2 (HIGH): a fix verdict's came-back row is written at the sweep's time, up to a day after the
  // events that brought it back (a merge-marked fix holds it as "seen after the merge"), so its episode starts at the
  // fix marker, not at the row's own time.
  /** One visit `ago` before now in which `fp` happened, by a person or a likely bot. */
  async function hitAgo(ws: string, fp: string, ago: string, bot: boolean) {
    const visitor = await db.findOrCreateVisitor(ws, `v-${randomUUID()}`);
    const session = randomUUID();
    await driver.exec(`insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, likely_bot)
      values ($1, $2, $3, now() - $4::interval, now() - $4::interval, $5)`, [ws, session, visitor, ago, bot]);
    await driver.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at,
       is_internal, properties, issue_fingerprint)
     values ($1, gen_random_uuid(), 'exception', $2, $3, '/cart', now() - $4::interval, now() - $4::interval, false, '{}'::jsonb, $5)`,
      [ws, visitor, session, ago, fp]);
  }
  const verdictCameBack = (ws: string, fp: string) =>
    moved(ws, fp, 'resolved', 'regressed', { verdict: 'came_back', markedAt: new Date(Date.now() - 3600_000).toISOString() });

  it('on: a fix verdict\'s came-back a PERSON caused 20 min before its row is sent at once, though a bot hit it a minute ago', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Verdict came back to a person');
    await issue(ws.id, 'fp-verdict-person', { status: 'regressed' });
    await hitAgo(ws.id, 'fp-verdict-person', '20 minutes', false);
    await hitAgo(ws.id, 'fp-verdict-person', '1 minute', true);
    const row = await verdictCameBack(ws.id, 'fp-verdict-person');
    const { deps } = recorder();
    await notify(ws, deps);
    expect(await delivered(ws.id, `error:fp-verdict-person:regressed:${row}`)).toEqual(BOTH);
  });

  it('on: a fix verdict\'s came-back only a bot caused, 20 min before its row, waits for a person', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Verdict came back to a bot');
    await issue(ws.id, 'fp-verdict-bot', { status: 'regressed' });
    await hitAgo(ws.id, 'fp-verdict-bot', '20 minutes', true);
    const row = await verdictCameBack(ws.id, 'fp-verdict-bot');
    const { deps } = recorder();
    await notify(ws, deps);
    expect([(await rowState(row)).notified, await delivered(ws.id, `error:fp-verdict-bot:regressed:${row}`)]).toEqual([false, []]);
  });

  it('on: a change that is never news does not wait for a person, bots or not', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Bots, not news');
    await issue(ws.id, 'fp-set-aside', { owner: 'browser', status: 'regressed' });
    await issue(ws.id, 'fp-worse', { status: 'escalating' });
    await botVisits(ws.id, 'fp-set-aside', 1);
    await botVisits(ws.id, 'fp-worse', 1);
    const rows = [await moved(ws.id, 'fp-set-aside', 'resolved', 'regressed'), await moved(ws.id, 'fp-worse', 'new', 'escalating')];
    await notify(ws, recorder().deps);
    for (const row of rows) expect((await rowState(row)).notified).toBe(true);
    expect(await logRows(ws.id)).toBe(0);
  });

  it('on: a person on a merged-away child makes the parent no bot-only group: its came-back is announced', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('Bots and a merged child');
    await issue(ws.id, 'fp-parent', { status: 'regressed' });
    await issue(ws.id, 'fp-child');
    await driver.exec(`update issue_groups set merged_into = 'fp-parent' where workspace_id = $1 and fingerprint = 'fp-child'`, [ws.id]);
    await botVisits(ws.id, 'fp-parent', 2);
    await visits(ws.id, 'fp-child', 1);
    const row = await moved(ws.id, 'fp-parent', 'resolved', 'regressed');
    await notify(ws, recorder().deps);
    expect(await delivered(ws.id, `error:fp-parent:regressed:${row}`)).toEqual(BOTH);
  });

  it('on: a group with no stored event is no bot-only group: its came-back is announced at once', async () => {
    process.env.CVL_ERRORS_HOME_VISIT = '1';
    const ws = await site('No events');
    await issue(ws.id, 'fp-no-events', { status: 'regressed' });
    const row = await moved(ws.id, 'fp-no-events', 'resolved', 'regressed');
    await notify(ws, recorder().deps);
    expect(await delivered(ws.id, `error:fp-no-events:regressed:${row}`)).toEqual(BOTH);
  });
});
