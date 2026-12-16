#!/usr/bin/env node
/**
 * CVL-966: the rooms' load times for one UTC day, p50/p95 ms per room on every site and over all sites, from the
 * statement the ops alerter's DAILY line reads (packages/db/src/room-speed-sql.mjs). READ-ONLY: one SELECT of
 * room_load_daily alone in a READ ONLY transaction under a 20 s statement timeout, as the read-only login
 * (cvl_proto_ro: 0602's SELECT is all it needs), never the owner pool. Sites are their 8-character id prefix.
 * The counts are AT LEAST what happened: an instance that stops before its next flush loses its counts.
 *
 *   ROOM_SPEED_DATABASE_URL=<read-only url> node scripts/room-speed.mjs [YYYY-MM-DD]   # default: yesterday (UTC)
 *   node scripts/room-speed.mjs [YYYY-MM-DD] --sql   # print the one statement, parameters written in (for a RO runner)
 *
 * Prints a line per site and one over all sites, then every room x site row. No URL, path or person is in the table,
 * so none is printed.
 */
import pg from 'pg';
import { ROOM_DAY_SQL, roomLines } from '../packages/db/src/room-speed-sql.mjs';

/** The day asked for, or yesterday (UTC). Anything else is refused. */
export function dayArg(argv, now = new Date()) {
  const d = argv.find((a) => !a.startsWith('--'));
  if (d === undefined) return new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new Error(`not a day: ${d}`);
  return d;
}

/** The statement with its one parameter written in: a day, checked above. */
export const inlined = (day) => ROOM_DAY_SQL.replaceAll('$1::date', `'${day}'::date`);

export function report(day, rows) {
  const cut = (ws) => (ws && ws !== '-' ? ws.slice(0, 8) : ws ?? 'all');
  return [
    `Rooms ${day} (UTC), p50/p95 ms as upper bucket edges (loads; at least: an instance that stops before its flush loses its counts; ! = p95 at or over 4 s):`,
    ...(rows.length ? roomLines(rows.map((r) => ({ ...r, big: r.ws !== null }))) : ['  none recorded.']), // every site its line
    '',
    'room | site | loads | p50 | p95 | max_ms',
    ...rows.map((r) => `${r.room} | ${cut(r.ws)} | ${r.n} | ${r.p50} | ${r.p95}${r.slow ? ' !' : ''} | ${r.max_ms}`),
  ].join('\n');
}

async function main(argv) {
  const day = dayArg(argv);
  if (argv.includes('--sql')) {
    console.log(inlined(day).replace(/\s+/g, ' ').trim());
    return;
  }
  const url = process.env.ROOM_SPEED_DATABASE_URL;
  if (!url) throw new Error('set ROOM_SPEED_DATABASE_URL to the read-only login, or use --sql');
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await c.connect();
  try {
    await c.query('begin read only');
    await c.query("set local statement_timeout = '20s'");
    const { rows } = await c.query(ROOM_DAY_SQL, [day]);
    await c.query('rollback');
    console.log(report(day, rows));
  } finally {
    await c.end();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`room-speed: ${e.message}`); process.exit(1); });
}
