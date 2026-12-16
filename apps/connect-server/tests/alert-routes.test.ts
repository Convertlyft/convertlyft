import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { storeDigest } from '../../../packages/db/src/digest-store';
import { suggestAlerts } from '../../../packages/db/src/alert-suggest';
import { syncSuggestedAlerts, listAlertRules } from '../../../packages/db/src/alert-store';
import type { DigestFinding, DigestWatched } from '../../../packages/db/src/digest';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * The Alerts routes over a REAL migrated schema (pglite): the role gate,
 * the workspace gate, every action, the input the boundary refuses, and the two
 * contracts that matter — a dismissal survives the suggester, and no button can
 * write to `alert_notifications`.
 *
 * Every test is written so reverting the behaviour turns it red.
 */

/**
 * SINCE PHASE 2 these routes also resolve `(user, workspace) -> role` — all
 * five actions need `owner`, the read needs `member` — so every request here
 * carries the workspace owner's `__Host-cvl_account` cookie, which since the deletion
 * of `X-Owner-Token` (`docs/DESIGN.md` §7.2) is the only credential this service
 * reads. What each refusal is worth on its own is `alert-authz.test.ts`; this
 * file is about what the routes DO for somebody entitled to use them.
 */
const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};
const NOW = '2026-08-20T06:00:00.000Z';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let server: Server;
let base: string;

/** `cookie` is filled in by `beforeAll`, once the account it names exists. */
const authed: Record<string, string> = { 'content-type': 'application/json' };
/** Owner of BOTH workspaces — this file crosses between them deliberately. */
let owner: Principal;

type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

const post = (body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}/connect/alerts`, { method: 'POST', headers, body: JSON.stringify(body) });

const list = async (workspace = ws) => {
  const res = await fetch(`${base}/connect/alerts?ws=${workspace}`, { headers: authed });
  return { status: res.status, body: (await res.json()) as { rules?: unknown[]; checks?: unknown[] } };
};

const WATCHED: DigestWatched = {
  visits: 400,
  pageviews: 900,
  pages: 12,
  transitions_checked: 2,
  held_transition: null,
  new_issues: 0,
};

const leak: DigestFinding = {
  type: 'leak',
  from_stage: 'Landing',
  to_stage: 'Checkout',
  from_stage_key: 'landing',
  to_stage_key: 'checkout',
  rate: 0.021,
  baseline_rate: 0.054,
  relative_change: -0.61,
  entering_visitors: 200,
  converting_visitors: 4,
  entering_sessions: 210,
  baseline_days: 7,
};

/** Seed enough history that the suggester actually proposes something. */
const seedForSuggestions = async () => {
  for (let i = 0; i < 8; i += 1) {
    const date = new Date(Date.parse('2026-08-19T00:00:00Z') - i * 86_400_000).toISOString().slice(0, 10);
    await storeDigest(driver, {
      workspace_id: ws,
      digest_date: date,
      computed_at: `${date}T06:00:00.000Z`,
      findings: i < 3 ? [leak] : [],
      watched: { ...WATCHED, visits: 500 - i * 10 },
    });
  }
};

const runSuggester = async () =>
  syncSuggestedAlerts(driver, ws, await suggestAlerts(driver, ws, { asOf: NOW }), NOW);

const addTraffic = (params: Record<string, unknown>) =>
  post({ ws, action: 'add', condition_key: 'traffic_outside', params });

/**
 * Add a rule and keep the id the route returned.
 *
 * NEVER `rules[0]`. `listAlertRules` orders by `condition_key`, so the first
 * row is whichever condition sorts first — `new_error` before
 * `traffic_outside` — and a suggested rule arrives DISABLED. A positional read
 * therefore asserts `enabled` against a rule the test never touched, and goes
 * red the moment the workspace has more than one alert. That is not
 * hypothetical: it is the exact false failure these helpers were written to
 * kill, and it was reported as a snooze bug.
 */
const addRule = async (body: Record<string, unknown>): Promise<string> => {
  const res = await post({ ws, action: 'add', ...body });
  expect(res.status).toBe(200);
  return (await asJson(res)).alert_id as string;
};

/** One rule, by the id we hold — never by where it happens to sort. */
const ruleById = async (id: string): Promise<Record<string, unknown>> => {
  const rules = (await list()).body.rules as Record<string, unknown>[];
  const found = rules.find((r) => r.id === id);
  expect(found, `rule ${id} is missing from the list`).toBeDefined();
  return found!;
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('alert routes')).workspace_id;
  otherWs = (await db.createWorkspace('alert routes neighbour')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  // OWNER OF BOTH, deliberately: the cross-tenant case below names `otherWs`
  // and expects the ROUTE's own workspace scoping to answer 404. Owning only
  // one would make that case a 403 from the role gate and stop testing the
  // scoping it was written for.
  await grant(db, ws, owner, 'owner');
  await grant(db, otherWs, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  await driver.exec('delete from alert_rules where workspace_id = $1', [ws]);
  await driver.exec('delete from digests where workspace_id = $1', [ws]);
});

describe('the gates', () => {
  it('refuses every alert route to a caller with no __Host-cvl_account cookie', async () => {
    const read = await fetch(`${base}/connect/alerts?ws=${ws}`);
    expect(read.status).toBe(401);
    const write = await post({ ws, action: 'enable', alert_id: ws }, { 'content-type': 'application/json' });
    expect(write.status).toBe(401);
  });

  it('refuses a bad workspace before touching anything', async () => {
    expect((await fetch(`${base}/connect/alerts?ws=not-a-uuid`, { headers: authed })).status).toBe(400);
    expect((await post({ ws: 'nope', action: 'enable' })).status).toBe(400);
  });

  it('answers 404 for an action it does not have', async () => {
    expect((await post({ ws, action: 'delete_everything' })).status).toBe(404);
  });
});

describe('add — the owner’s own alert', () => {
  it('creates it enabled, as theirs, and reads back immediately', async () => {
    const res = await addTraffic({ lower: 200 });
    expect(res.status).toBe(200);
    const rules = (await list()).body.rules as Record<string, unknown>[];
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ condition_key: 'traffic_outside', origin: 'custom', enabled: true });
    expect(rules[0]!.params).toEqual({ lower: 200 });
  });

  it('refuses a condition this build does not ship', async () => {
    const res = await post({ ws, action: 'add', condition_key: 'moon_phase' });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('unknown_condition');
  });

  it('refuses a channel it cannot deliver to, instead of quietly sending email', async () => {
    const res = await post({ ws, action: 'add', condition_key: 'new_error', channel: 'slack' });
    expect(res.status).toBe(400);
    const body = await asJson(res);
    expect(body.error).toBe('unsupported_channel');
    expect(body.reason).toContain('Email is the only way');
  });

  it('refuses a threshold-shaped alert with no threshold', async () => {
    const res = await addTraffic({});
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('no_threshold');
  });

  it('refuses an inverted band at the boundary, as PostHog does', async () => {
    const res = await addTraffic({ lower: 900, upper: 100 });
    expect(res.status).toBe(400);
    const body = await asJson(res);
    expect(body.error).toBe('bounds_inverted');
    expect(body.reason).toContain('Swap the two numbers');
  });

  it('accepts a two-sided band', async () => {
    expect((await addTraffic({ lower: 100, upper: 900 })).status).toBe(200);
    const rules = (await list()).body.rules as Record<string, unknown>[];
    expect(rules[0]!.params).toEqual({ lower: 100, upper: 900 });
  });

  it('re-adding the same condition edits it rather than duplicating it', async () => {
    await addTraffic({ lower: 200 });
    await addTraffic({ lower: 750 });
    const rules = (await list()).body.rules as Record<string, unknown>[];
    expect(rules).toHaveLength(1);
    expect(rules[0]!.params).toEqual({ lower: 750 });
  });

  it('drops a subject from a condition that has none, so one meaning is one row', async () => {
    await post({ ws, action: 'add', condition_key: 'new_error', subject: '/pricing' });
    const rules = (await list()).body.rules as Record<string, unknown>[];
    expect(rules[0]!.subject).toBe('');
  });

  it('adds the two error alerts, which take no number — anything sent with them is dropped', async () => {
    const escalating = await addRule({ condition_key: 'error_escalating', params: { min_people: 3 } });
    const cameBack = await addRule({ condition_key: 'error_came_back', params: { lower: 1 }, subject: 'fp-x' });
    expect(await ruleById(escalating)).toMatchObject({ condition_key: 'error_escalating', params: {}, subject: '', enabled: true });
    expect(await ruleById(cameBack)).toMatchObject({ condition_key: 'error_came_back', params: {}, subject: '', enabled: true });
  });

  it('refuses a window that is not a whole number of days', async () => {
    const res = await post({ ws, action: 'add', condition_key: 'new_error', for_days: 0 });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('bad_for_days');
  });
});

describe('enable, disable and dismiss', () => {
  it('switches a rule off and back on', async () => {
    // A second rule whose condition sorts FIRST, so a positional read would
    // silently assert against the wrong one.
    await addRule({ condition_key: 'new_error' });
    const id = await addRule({ condition_key: 'traffic_outside', params: { lower: 200 } });
    expect((await post({ ws, action: 'disable', alert_id: id })).status).toBe(200);
    expect((await ruleById(id)).enabled).toBe(false);
    expect((await post({ ws, action: 'enable', alert_id: id })).status).toBe(200);
    expect((await ruleById(id)).enabled).toBe(true);
  });

  it('enabling a suggestion promotes it to the owner’s own', async () => {
    await seedForSuggestions();
    await runSuggester();
    const suggested = ((await list()).body.rules as Record<string, unknown>[]).find(
      (r) => r.origin === 'suggested',
    )!;
    await post({ ws, action: 'enable', alert_id: suggested.id as string });
    const after = ((await list()).body.rules as Record<string, unknown>[]).find(
      (r) => r.id === suggested.id,
    )!;
    expect(after.origin).toBe('custom');
    expect(after.enabled).toBe(true);
    expect(after.dismissed_at).toBeNull();
  });

  it('404s on a rule id that is not this workspace’s', async () => {
    const id = await addRule({ condition_key: 'traffic_outside', params: { lower: 200 } });
    const res = await post({ ws: otherWs, action: 'enable', alert_id: id });
    expect(res.status).toBe(404);
    // And the real owner's rule is untouched.
    expect((await ruleById(id)).enabled).toBe(true);
  });

  it('400s on a rule id that is not a uuid', async () => {
    expect((await post({ ws, action: 'enable', alert_id: 'x' })).status).toBe(400);
  });
});

/**
 * THE CONTRACT THE UNIQUE INDEX EXISTS FOR.
 *
 * The suggester runs every morning inside the digest cron. If a dismissal did
 * not survive it, an alert the owner said no to would be offered again the next
 * day, for ever — which is the single fastest way to teach somebody to ignore
 * the page.
 */
describe('a dismissed suggestion survives the suggester', () => {
  it('stays dismissed and disabled across two further suggester runs', async () => {
    await seedForSuggestions();
    const added = await runSuggester();
    expect(added).toBeGreaterThan(0);

    const suggested = ((await list()).body.rules as Record<string, unknown>[]).find(
      (r) => r.origin === 'suggested',
    )!;
    expect((await post({ ws, action: 'dismiss', alert_id: suggested.id as string })).status).toBe(200);

    // Two more mornings, with the workspace still earning the same suggestion.
    expect(await runSuggester()).toBe(0);
    expect(await runSuggester()).toBe(0);

    const rules = await listAlertRules(driver, ws);
    const after = rules.find((r) => r.id === suggested.id)!;
    expect(after.dismissed_at).not.toBeNull();
    expect(after.enabled).toBe(false);
    // Not re-offered under a second row, which is what a missing unique index
    // would produce and what "0 added" alone would not prove.
    const sameCondition = rules.filter(
      (r) => r.condition_key === after.condition_key && r.subject === after.subject,
    );
    expect(sameCondition).toHaveLength(1);
  });
});

describe('snooze is a timestamp, not a flag', () => {
  /**
   * Every test here deliberately sets up a SECOND rule, disabled, whose
   * condition sorts ahead of the one under test. Reading by position rather
   * than by id then reports THAT rule's `enabled: false` as the snoozed rule's
   * — a false red on the single property this block exists to protect.
   */
  const twoRules = async (): Promise<string> => {
    const other = await addRule({ condition_key: 'new_error' });
    await post({ ws, action: 'disable', alert_id: other });
    return addRule({ condition_key: 'traffic_outside', params: { lower: 200 } });
  };

  it('stores the instant it was given, and leaves the rule ON', async () => {
    const id = await twoRules();
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
    expect((await post({ ws, action: 'snooze', alert_id: id, until })).status).toBe(200);
    const rule = await ruleById(id);
    expect(rule.snoozed_until).not.toBeNull();
    expect(Date.parse(rule.snoozed_until as string)).toBe(Date.parse(until));
    // Snoozing does NOT switch the rule off. It is still watching, and the page
    // says so. That distinction is the whole reason both fields exist: an owner
    // who asked for quiet must still get the alert when the quiet expires.
    expect(rule.enabled).toBe(true);
  });

  it('a null wakes it again, without switching anything on or off', async () => {
    const id = await twoRules();
    await post({ ws, action: 'snooze', alert_id: id, until: new Date(Date.now() + 86_400_000).toISOString() });
    await post({ ws, action: 'snooze', alert_id: id, until: null });
    const rule = await ruleById(id);
    expect(rule.snoozed_until).toBeNull();
    expect(rule.enabled).toBe(true);
  });

  it('refuses a snooze that has already expired — it would look like it worked', async () => {
    const id = await twoRules();
    const res = await post({ ws, action: 'snooze', alert_id: id, until: '2020-01-01T00:00:00.000Z' });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('snooze_in_the_past');
  });

  it('refuses an unbounded snooze, and says to switch it off instead', async () => {
    const id = await twoRules();
    const res = await post({
      ws,
      action: 'snooze',
      alert_id: id,
      until: new Date(Date.now() + 400 * 86_400_000).toISOString(),
    });
    expect(res.status).toBe(400);
    const body = await asJson(res);
    expect(body.error).toBe('snooze_too_long');
    expect(body.reason).toContain('switch it off instead');
  });

  it('refuses a date it cannot read', async () => {
    const id = await twoRules();
    const res = await post({ ws, action: 'snooze', alert_id: id, until: 'next tuesday' });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('bad_snooze');
  });
});

/**
 * `alert_notifications`' primary key IS the no-double-send contract. A button
 * that could write a row there could mark an alert as already delivered and
 * suppress the real send.
 */
describe('no button writes to alert_notifications', () => {
  it('leaves the delivery table empty through every action', async () => {
    await seedForSuggestions();
    await runSuggester();
    await addTraffic({ lower: 200 });
    const rules = (await list()).body.rules as Record<string, unknown>[];
    for (const rule of rules) {
      const id = rule.id as string;
      await post({ ws, action: 'enable', alert_id: id });
      await post({ ws, action: 'snooze', alert_id: id, until: new Date(Date.now() + 86_400_000).toISOString() });
      await post({ ws, action: 'disable', alert_id: id });
      await post({ ws, action: 'dismiss', alert_id: id });
    }
    const rows = await driver.query<{ n: number }>(
      'select count(*)::int as n from alert_notifications where workspace_id = $1',
      [ws],
    );
    expect(rows[0]!.n).toBe(0);
  });
});
