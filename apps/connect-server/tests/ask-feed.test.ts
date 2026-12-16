import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import { dismissTrip, readFeed } from '../lib/ask-feed.ts';
import { recordAppOpen, recordFeedApproval } from '../lib/ask-events.ts';

/**
 * D5 / D9 / D10 — "SINCE YOU WERE LAST HERE", BUILT FROM WHAT IS ALREADY KNOWN.
 *
 * The feed spends nothing. It is two reads over rows the insight engine and
 * the watcher already wrote, turned into cards — so nothing runs overnight and
 * every figure on a card came from a script rather than from a model.
 *
 * A CARD'S ID IS THE ID OF THE ROW IT WAS BUILT FROM: `insight:<id>` or
 * `trip:<id>`. That is what makes an approval traceable back to the thing that
 * was approved, and what the `ask_feed_approvals.card` CHECK enforces.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;

const insight = async (workspace: string, over: Record<string, string> = {}) => {
  const rows = await driver.query<{ id: string }>(
    `insert into insights (workspace_id, rule_id, stable_key, subject_kind, subject, surface,
                           severity, title, body, status, first_seen_at)
     values ($1, 'r', $2, 'page', '/cart', 'friction', 'broken', $3, 'body', $4, $5::timestamptz)
     returning id`,
    [
      workspace,
      over.key ?? `k-${Math.random()}`,
      over.title ?? 'Checkout error on /cart',
      over.status ?? 'open',
      over.firstSeen ?? '2026-09-20T10:00:00Z',
    ],
  );
  return rows[0]!.id;
};

const trip = async (workspace: string, over: Record<string, string | null> = {}) => {
  const rows = await driver.query<{ id: string }>(
    `insert into watch_trips (workspace_id, trip_key, kind, severity, what, first_seen_at,
                              cleared_at, dismissed_at)
     values ($1, $2, 'tag_quiet', 1, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz)
     returning id`,
    [
      workspace,
      over.key ?? `t-${Math.random()}`,
      over.what ?? 'Nothing has reached us from this site for 26 days.',
      over.firstSeen ?? '2026-09-21T10:00:00Z',
      over.cleared ?? null,
      over.dismissed ?? null,
    ],
  );
  return rows[0]!.id;
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('feed', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('not mine')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  for (const table of ['insights', 'watch_trips', 'ask_feed_approvals', 'app_open_days']) {
    await driver.query(`delete from ${table} where workspace_id = $1 or workspace_id = $2`, [ws, otherWs]);
  }
});

describe('which cards show', () => {
  it('shows an insight that is open, and one that came back', async () => {
    const open = await insight(ws, { key: 'a', status: 'open' });
    const regressed = await insight(ws, { key: 'b', status: 'regressed' });
    const ids = (await readFeed(driver, ws)).cards.map((c) => c.id);
    expect(ids).toContain(`insight:${open}`);
    expect(ids).toContain(`insight:${regressed}`);
  });

  it('leaves out an insight the owner already settled, one way or the other', async () => {
    const ignored = await insight(ws, { key: 'c', status: 'ignored' });
    const acted = await insight(ws, { key: 'd', status: 'acted' });
    const resolved = await insight(ws, { key: 'e', status: 'resolved' });
    const ids = (await readFeed(driver, ws)).cards.map((c) => c.id);
    for (const id of [ignored, acted, resolved]) expect(ids).not.toContain(`insight:${id}`);
  });

  it('shows a trip that is still tripping', async () => {
    const id = await trip(ws, { key: 'x' });
    expect((await readFeed(driver, ws)).cards.map((c) => c.id)).toContain(`trip:${id}`);
  });

  it('leaves out a trip that cleared, one dismissed, and one already approved', async () => {
    const cleared = await trip(ws, { key: 'y', cleared: '2026-09-22T10:00:00Z' });
    const dismissed = await trip(ws, { key: 'z', dismissed: '2026-09-22T10:00:00Z' });
    const approved = await trip(ws, { key: 'w' });
    await recordFeedApproval(driver, ws, `trip:${approved}`, 'add-to-tasks');
    const ids = (await readFeed(driver, ws)).cards.map((c) => c.id);
    for (const id of [cleared, dismissed, approved]) expect(ids).not.toContain(`trip:${id}`);
  });

  it('puts the newest detection first, across both kinds', async () => {
    const older = await insight(ws, { key: 'old', firstSeen: '2026-09-18T10:00:00Z' });
    const newer = await trip(ws, { key: 'new', firstSeen: '2026-09-22T10:00:00Z' });
    const ids = (await readFeed(driver, ws)).cards.map((c) => c.id);
    expect(ids.indexOf(`trip:${newer}`)).toBeLessThan(ids.indexOf(`insight:${older}`));
  });

  it('never shows another workspace a card', async () => {
    const theirs = await insight(otherWs, { key: 'theirs' });
    expect((await readFeed(driver, ws)).cards.map((c) => c.id)).not.toContain(`insight:${theirs}`);
  });
});

/**
 * EVERY DAY HERE IS RELATIVE TO TODAY, and that is not tidiness.
 *
 * `previousVisit` asks for the newest app-open day STRICTLY BEFORE
 * `current_date`, so "today" in a fixture cannot be a literal: these read
 * `'2026-09-24'` as today, and at midnight on the 25th it became a previous
 * visit. The first case then found `2026-09-24` where it expected
 * `2026-09-20`, and the second found a previous visit where it expected none.
 * Both went red on an untouched tree, mid-session, as the date rolled over.
 */
const dayAgo = (back: number): string =>
  new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (back: number): string => new Date(Date.now() - back * 3_600_000).toISOString();

describe('what is new since the owner was last here', () => {
  it('marks what was first detected after the previous app-open day', async () => {
    await recordAppOpen(driver, ws, dayAgo(5));
    await recordAppOpen(driver, ws, dayAgo(0));
    const before = await insight(ws, { key: 'before', firstSeen: hoursAgo(6 * 24) });
    const after = await insight(ws, { key: 'after', firstSeen: hoursAgo(3 * 24) });
    const cards = (await readFeed(driver, ws)).cards;
    expect(cards.find((c) => c.id === `insight:${after}`)?.isNew).toBe(true);
    expect(cards.find((c) => c.id === `insight:${before}`)?.isNew).toBe(false);
  });

  it('calls nothing new on a first visit, rather than everything', async () => {
    await recordAppOpen(driver, ws, dayAgo(0));
    await insight(ws, { key: 'only', firstSeen: hoursAgo(2 * 24) });
    const feed = await readFeed(driver, ws);
    expect(feed.lastVisit).toBeNull();
    expect(feed.cards.every((c) => c.isNew === false)).toBe(true);
  });
});

describe('dismissing a trip', () => {
  it('hides it on a re-read, and says it changed a row', async () => {
    const id = await trip(ws, { key: 'dm' });
    expect(await dismissTrip(driver, ws, id)).toBe(true);
    expect((await readFeed(driver, ws)).cards.map((c) => c.id)).not.toContain(`trip:${id}`);
  });

  it('cannot reach a trip in another workspace', async () => {
    const theirs = await trip(otherWs, { key: 'theirs-t' });
    expect(await dismissTrip(driver, ws, theirs)).toBe(false);
    expect((await readFeed(driver, otherWs)).cards.map((c) => c.id)).toContain(`trip:${theirs}`);
  });
});

describe('what a card carries', () => {
  it('names the signal it was built from, so every figure on it opens its source', async () => {
    const id = await insight(ws, { key: 'src', title: 'Checkout error on /cart' });
    const card = (await readFeed(driver, ws)).cards.find((c) => c.id === `insight:${id}`)!;
    expect(card.title).toBe('Checkout error on /cart');
    expect(card.kind).toBe('insight');
    expect(card.severity).toBe('broken');
    expect(card.source).toBe(id);
    expect(card.detectedAt).toContain('2026-09-20');
  });

  /**
   * HOME'S "NEEDS YOU" (app audit 2026-09-30). Home lists Fix first, then the
   * engine's own rank, and each row opens that finding in What to do — which is
   * keyed by the finding's stable key, not by the row id. And Home leaves out a
   * rule it knows to be wrong (install.conversion-mapping), which it can only do
   * by the rule's id. So an insight card carries all three; a trip has none.
   */
  it('carries an insight’s stable key, rule and rank, so Home can order and open it', async () => {
    const id = await insight(ws, { key: 'cro:cold-cta:/cart' });
    await driver.query(`update insights set rank = 3 where id = $1`, [id]);
    const card = (await readFeed(driver, ws)).cards.find((c) => c.id === `insight:${id}`)!;
    expect(card.stableKey).toBe('cro:cold-cta:/cart');
    expect(card.ruleId).toBe('r');
    expect(card.rank).toBe(3);
  });

  it('gives a trip no stable key, rule id or rank — it is not an insight', async () => {
    const id = await trip(ws, { key: 'no-rank' });
    const card = (await readFeed(driver, ws)).cards.find((c) => c.id === `trip:${id}`)!;
    expect(card).toMatchObject({ stableKey: null, ruleId: null, rank: null });
  });

  it('gives a trip card the words the trigger used, never a conclusion', async () => {
    const id = await trip(ws, { key: 'words' });
    const card = (await readFeed(driver, ws)).cards.find((c) => c.id === `trip:${id}`)!;
    expect(card.title).toBe('Nothing has reached us from this site for 26 days.');
    expect(card.rule).toBe('Tag gone quiet');
    // ONE VOCABULARY: a trip's 1-3 becomes the same word an insight stores,
    // because voice.md binds the colour to the word and a card cannot carry
    // two languages for one meaning.
    expect(card.severity).toBe('broken');
  });
});

/**
 * WHETHER THE SITE HAS EVER SENT ANYTHING IS A READING, NOT AN ASSUMPTION.
 *
 * The feed's empty state has two completely different sentences behind it —
 * "nothing has reached us, check the install" and "nothing new needs you" —
 * and picking the wrong one tells a busy site's owner their tag is broken.
 * The page cannot know which; only a read of this workspace's sessions can.
 * Measured 2026-09-24 on the real page: `AskGrid` was reading `events_seen`
 * off the `/insights` payload, which carries no such field, so EVERY site was
 * told nothing had ever reached us.
 */
describe('has this site ever sent us anything', () => {
  it('says no for a workspace with no sessions', async () => {
    expect((await readFeed(driver, ws)).hasEvents).toBe(false);
  });

  it('says yes once one session exists, whatever the feed holds', async () => {
    const visitor = (
      await driver.query<{ id: string }>(
        `insert into visitors (workspace_id, anonymous_id) values ($1, 'a-has-events') returning id`,
        [ws],
      )
    )[0]!.id;
    await driver.exec(
      `insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at)
       values ($1, 's-has-events', $2, now(), now())`,
      [ws, visitor],
    );
    expect((await readFeed(driver, ws)).hasEvents).toBe(true);
    // And it is about THIS workspace, not about the product having traffic.
    expect((await readFeed(driver, otherWs)).hasEvents).toBe(false);
  });
});
