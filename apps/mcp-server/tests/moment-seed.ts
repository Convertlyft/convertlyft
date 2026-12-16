import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../../../packages/db/src/driver';
import { storeReplayChunk } from '../../../packages/db/src/replay';

/**
 * One visit with a moment worth watching, shared by the two doors' S8 suites
 * (`behaviour-tools.test.ts` here, `.archive/web/tests/490-agent-surface-s8`).
 *
 * The moment is two days back, so it sits inside the 30-day recording window
 * and inside a default date range on any clock. Around it, in one session:
 *   -30s  pageview /            OUTSIDE the ±10s window
 *    -8s  pageview /pricing
 *  -0.6s, -0.3s, 0s   three clicks on "Buy now" — a rage burst (3 in 1s), stored as the tracker stores it: the
 *                     first two as clicks, the third as ONE `rageclick` naming the element (CVL-388: rage reads the
 *                     stored bursts)
 *    +1s  input, 7 characters typed (from the recording)
 *  +1.5s  input into a password field — no length is recorded at all
 *    +2s  exception, grouped as `fingerprint`
 *   +15s  pageview /later      OUTSIDE
 *   +40s  input                OUTSIDE
 * The recording also carries a page snapshot holding visitor text
 * (`TYPED_SECRET`); no answer may ever contain it.
 */
export const TYPED_SECRET = 'visitor wrote this 4111';
export const RAGE_ELEMENT = 'button|buy||cta||Buy now'; // CVL-487: whole text is the key's sixth part

export interface SeededMoment {
  session: string;
  visitor: string;
  /** The burst's last click, ISO with milliseconds. */
  moment: string;
  fingerprint: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

export async function seedMoment(
  driver: PgDriver,
  workspaceId: string,
  options: { recording?: boolean; session?: string; fingerprint?: string } = {},
): Promise<SeededMoment> {
  const session = options.session ?? `s8-${randomUUID().slice(0, 8)}`;
  const fingerprint = options.fingerprint ?? `fp-${randomUUID().slice(0, 12)}`;
  const visitor = randomUUID();
  const at = Math.floor((Date.now() - 2 * 86_400_000) / 1000) * 1000;

  await driver.exec(`insert into visitors (id, workspace_id, anonymous_id) values ($1, $2, $3)`, [visitor, workspaceId, `anon-${visitor}`]);
  await driver.exec(
    `insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, entry_path, exit_path, event_count)
     values ($1, $2, $3, $4, $5, '/', '/later', 8)`,
    [workspaceId, session, visitor, iso(at - 30_000), iso(at + 15_000)],
  );
  const click = { type: 'click', elements: [{ tag: 'button', id: 'buy', classes: ['cta'], text: 'Buy now' }] };
  const rows: Array<[string, number, string, Record<string, unknown>, string | null]> = [
    ['pageview', -30_000, '/', {}, null],
    ['pageview', -8_000, '/pricing', {}, null],
    ['autocapture', -600, '/pricing', click, null],
    ['autocapture', -300, '/pricing', click, null],
    ['rageclick', 0, '/pricing', { x: 40, y: 40, elements: click.elements }, null],
    ['exception', 2_000, '/pricing', { message: 'TypeError: cart is undefined' }, fingerprint],
    ['pageview', 15_000, '/later', {}, null],
  ];
  for (const [key, offset, path, properties, fp] of rows) {
    await driver.exec(
      `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at,
         device_type, properties, is_internal, issue_fingerprint)
       values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $6, 'desktop', $7::jsonb, false, $8)`,
      [workspaceId, key, visitor, session, path, iso(at + offset), JSON.stringify(properties), fp],
    );
  }
  if (options.recording !== false) {
    const events = [
      { at: iso(at - 1_000), k: 'full', url: '/pricing', dom: { i: 1, t: 'text', v: TYPED_SECRET } },
      { at: iso(at + 1_000), k: 'input', i: 5, len: 7 },
      { at: iso(at + 1_500), k: 'input', i: 6 },
      { at: iso(at + 40_000), k: 'input', i: 5, len: 9 },
    ];
    await storeReplayChunk(driver, workspaceId, {
      session_id: session,
      seq: 0,
      payload: JSON.stringify(events),
      occurred_at: iso(at + 3_000),
      truncated: false,
    });
  }
  return { session, visitor, moment: iso(at), fingerprint };
}

/** A from/to that holds the seeded moment on any clock: five days back to tomorrow. */
export function seededWindow(): { from: string; to: string } {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  return { from: day(-5), to: day(1) };
}
