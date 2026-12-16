import { beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { liveFeed } from '../lib/tools/live-feed';

/**
 * CVL-863 C1: cvl_live_feed reads the rows the Live page reads (EVENTS_RECENT_SQL), bot_filtered left out. That is
 * [removed when published: a note that named a real site or a private business detail]
 * a sort of everything the site sent.
 */
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  const db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('live feed bots')).workspace_id;
  const you = await db.findOrCreateVisitor(ws, 'anon-bots');
  const ev = (key: string, minute: number) => driver.query(
    `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, is_internal, properties)
     values ($1, gen_random_uuid(), $2, $3, 's1', '/', $4::timestamptz, $4::timestamptz, false, '{}')`,
    [ws, key, you, `2026-10-26T10:0${minute}:00Z`]);
  await ev('pageview', 1);
  await ev('bot_filtered', 2);
});

describe('cvl_live_feed and filtered bots', () => {
  it('a bot_filtered row is not something arriving, as on the Live page', async () => {
    const out = (await liveFeed.run({ db: driver, workspaceId: ws, reportZone: 'UTC', scopes: [], credential: null } as never, {})) as {
      events: Array<{ key: string }>;
    };
    expect(out.events.map((e) => e.key)).toEqual(['pageview']);
  });
});
