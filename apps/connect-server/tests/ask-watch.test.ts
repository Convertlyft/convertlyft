import { beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { recordTrips } from '../../../packages/db/src/watch-store';
import { watch } from '../../mcp-server/lib/tools/watch.ts';
import { ASK_DEFAULT_TOOLS, TOOL_WORDS } from '../lib/ask-tools.ts';
import { NOT_THE_SITE } from '../lib/ask-prefetch.ts';

/**
 * `cvl_watch` — the reading that stops Ask opening blind.
 *
 * §1's complaint was that the assistant starts every conversation knowing
 * nothing. This is the fix, so the test that matters most here is the one
 * asserting it is in the DETERMINISTIC FLOOR: a tool nobody routes to is a
 * tool that never runs on the turn where it would have mattered.
 */

let driver: PgDriver;
let ws: string;

const run = async () => {
  return (await watch.run({ db: driver, workspaceId: ws } as never, {})) as {
    open: number;
    trips: { kind: string; rule: string; what: string }[];
    limit?: string;
  };
};

beforeAll(async () => {
  const db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('ask watch')).workspace_id;
});

describe('cvl_watch', () => {
  it('runs on every substantive turn, without being routed to', () => {
    expect(ASK_DEFAULT_TOOLS).toContain('cvl_watch');
  });

  /* A quiet sweep is not a clean site, and the reading has to say so — the
     model would otherwise report "nothing is wrong" from an empty list. */
  it('states its limit rather than declaring the site healthy', async () => {
    const out = await run();
    expect(out.open).toBe(0);
    expect(out.limit).toMatch(/not the same as nothing being wrong/);
  });

  it('hands over the trigger’s own words', async () => {
    await recordTrips(driver, ws, [
      { kind: 'form_abandon', subject: 'Checkout', severity: 2, what: '60 started “Checkout” and 5 finished.', key: `${ws}:form_abandon:Checkout` },
    ]);
    const out = await run();
    expect(out.open).toBe(1);
    expect(out.trips[0]!.what).toBe('60 started “Checkout” and 5 finished.');
    // R1 — THE PHRASE RIDES BESIDE THE TOKEN. The citation reads `rule`, so a
    // reading that published only `kind` would put `form_abandon` in front of
    // an owner. The token stays in the payload for the machine.
    expect(out.trips[0]!.rule).toBe('Form being abandoned');
    expect(out.trips[0]!.kind).toBe('form_abandon');
    expect(out).not.toHaveProperty('limit');
  });

  /* ask-prefetch derives "is this question about the site" from TOOL_WORDS, so
     an ordinary English word in this phrase makes a greeting start a reading.
     Two have leaked that way already (`that`, `how`). */
  it('names itself in words that only describe a site', () => {
    for (const word of (TOOL_WORDS.cvl_watch ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3)) {
      if (NOT_THE_SITE.has(word)) continue;
      expect(['alarms', 'site', 'tripped']).toContain(word);
    }
  });
});
