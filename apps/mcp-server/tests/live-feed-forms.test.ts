import { beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { ACTIONS } from '../../../packages/db/src/owner-words';
import { liveFeed } from '../lib/tools/live-feed';

/**
 * CVL-405 (Orchestrator, with owner Q21's forms move): cvl_live_feed says "sent a form" (and started / left unsent) only
 * for a form that counts as one on every screen — a form named Contact, Lead or Sign-up (form-purpose-sql.mjs
 * COUNTED_FORM_SIGS). A search box, a newsletter, a log-in, an unnamed form, or a bare `submit` reads as its own key.
 */
let driver: PgDriver;
let ws: string;
let you: string;

beforeAll(async () => {
  const db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('live feed forms')).workspace_id;
  you = await db.findOrCreateVisitor(ws, 'anon-feed');
  for (const [sig, purpose] of [['c0ffee01', 'contact'], ['bead0002', 'search']] as const) {
    await driver.query(`insert into form_purposes (workspace_id, fingerprint, shared, self_action, method, status, purpose, tag_sig)
      values ($1, encode(sha256(convert_to('tag:' || $2, 'utf8')), 'hex'), false, true, 'post', 'confirmed', $3, $2)`, [ws, sig, purpose]);
  }
  const ev = (key: string, minute: number, sig: string | null) => driver.query(
    `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, is_internal, properties)
     values ($1, gen_random_uuid(), $2, $3, 's1', '/contact', $4::timestamptz, $4::timestamptz, false, $5::jsonb)`,
    [ws, key, you, `2026-10-26T10:0${minute}:00Z`, JSON.stringify(sig ? { form_sig: sig } : {})]);
  await ev('form_start', 1, 'c0ffee01');
  await ev('form_submit', 2, 'c0ffee01');
  await ev('form_abandon', 3, 'c0ffee01');
  await ev('form_submit', 4, 'bead0002'); // a search box: not a form
  await ev('form_submit', 5, null); // no fingerprint: not a form
  await ev('submit', 6, null); // the bare key the old map called "sent a form"
});

describe('cvl_live_feed: form events', () => {
  it('a counted form reads as started / sent / left unsent; anything else reads as its key', async () => {
    const out = (await liveFeed.run({ db: driver, workspaceId: ws, reportZone: 'UTC', scopes: [], credential: null } as never, {})) as {
      events: Array<{ at: string; key: string; what: string }>;
    };
    const what = Object.fromEntries(out.events.map((e) => [e.at.slice(14, 16), e.what]));
    expect(what).toEqual({
      '01': ACTIONS.form_start,
      '02': ACTIONS.form_submit,
      '03': ACTIONS.form_abandon,
      '04': 'form submit',
      '05': 'form submit',
      '06': 'submit',
    });
    // No row carries the internal helper column.
    expect(Object.keys(out.events[0]!)).not.toContain('counted');
  });
});
