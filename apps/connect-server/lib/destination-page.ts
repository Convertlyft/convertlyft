/**
 * THE DESTINATIONS PAGE'S READS — one function behind both the GET and the answer
 * to every write, so a page that re-reads after a write cannot see two shapes
 * (app audit 2026-09-30, 06-follow-up/destinations).
 *
 *   destinations  each place, with its all-time counts (kept for the existing
 *                 readers) and its `week`: the 7-day window the page shows
 *   log           the newest attempts, one per row, as before (kept: the gate test
 *                 and any older reader still read it)
 *   sent          what was sent, folded per place, result, reason and day, paged
 *                 seven local days at a time (destination-log.ts)
 *
 * A WORKSPACE WITH NO PLACE READS NOTHING ELSE. Deliveries cascade from their
 * destination (0134), so with none there is no row to count, and the page's empty
 * answer comes back without four reads behind it.
 */

import type { PgDriver } from './connections-store.ts';
import {
  deliveryLog,
  destinationActivity,
  listDestinations,
  type DestinationActivity,
  type DestinationRow,
} from '../../../packages/db/src/destination-store.ts';
import { destinationWeek, type DestinationWeek } from '../../../packages/db/src/destination-week.ts';
import { sentLog, sentWindow } from '../../../packages/db/src/destination-log.ts';

const LOG_LIMIT = 50;
/** The window every count on the page names. */
export const DESTINATION_WINDOW_DAYS = 7;
/**
 * WHAT CAN SEND A MESSAGE, said by the server. Today only an error change does
 * (error-notify.ts): new, worse or back for "your code" on either setting, and the
 * smaller news on Everything, which the two settings' own sentences say. Findings on
 * What to do are never sent on their own, so they are not named here.
 */
export const MESSAGE_SOURCES = 'a new error in your site’s code, one that gets worse or comes back';

/**
 * A destination as the PAGE reads it.
 *
 * THE WEBHOOK ADDRESS IS NOT REDACTED HERE, and that is deliberate. It is the
 * owner's own address, they pasted it, and they need to see which one a row is
 * — a masked URL in a list of three webhooks is a list of three identical rows.
 * The page shows its origin and path only. What is redacted is everywhere the
 * address SPREADS: the delivery log has no url column at all (0134), the failure
 * sentences name the host and never the path, and the unique index holds a digest
 * rather than the address.
 *
 * "THE OWNER'S OWN" MEANS WHOEVER CAN CHANGE IT. The GET route hands a seat
 * without the `destinations` right `webhookHostOnly` of each row instead: a
 * Zapier or Make path is a capability, and a read-only member needs to know
 * where findings go, not to be able to post there.
 */
function viewOf(row: DestinationRow, activity: DestinationActivity | undefined, week: DestinationWeek | undefined) {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    config: row.config,
    severity_threshold: row.severity_threshold,
    enabled: row.enabled,
    // NULL means NEVER ATTEMPTED.
    last_attempt_at: row.last_attempt_at,
    // FINDINGS ONLY, all time — see `destinationActivity`.
    attempts: activity?.attempts ?? 0,
    delivered: activity?.delivered ?? 0,
    failed: activity?.failed ?? 0,
    skipped: activity?.skipped ?? 0,
    // AND THE REHEARSALS, SEPARATELY. Pressing "Send a test" is not a finding
    // arriving anywhere.
    test_attempts: activity?.test_attempts ?? 0,
    test_delivered: activity?.test_delivered ?? 0,
    test_failed: activity?.test_failed ?? 0,
    week: week ?? null,
  };
}

/** A row as a seat that cannot change it reads it: a webhook keeps its origin, never the path. */
export function webhookHostOnly<T extends { kind: string; config: Record<string, unknown> }>(row: T): T {
  if (row.kind !== 'webhook') return row;
  let url = '[address]';
  try {
    url = new URL(String(row.config.url)).origin;
  } catch {
    // Unreadable: say nothing of it rather than the raw text.
  }
  return { ...row, config: { url } };
}

export async function destinationReads(
  store: PgDriver,
  ws: string,
  opts: { tzOffset?: unknown; before?: unknown } = {},
) {
  const window = {
    tzOffsetMinutes: Number(opts.tzOffset ?? 0),
    before: typeof opts.before === 'string' && opts.before !== '' ? opts.before : null,
  };
  const rows = await listDestinations(store, ws);
  if (rows.length === 0) {
    const { from, to } = sentWindow(window);
    return { destinations: [], log: [], sent: [], sent_page: { from, to, has_older: false, truncated: false } };
  }
  const [activity, week, log, sent] = await Promise.all([
    destinationActivity(store, ws),
    destinationWeek(store, ws, DESTINATION_WINDOW_DAYS),
    deliveryLog(store, ws, LOG_LIMIT),
    sentLog(store, ws, window),
  ]);
  return {
    destinations: rows.map((row) =>
      viewOf(
        row,
        activity.find((a) => a.destination_id === row.id),
        week.find((w) => w.destination_id === row.id),
      ),
    ),
    log,
    sent: sent.entries,
    sent_page: sent.page,
  };
}
