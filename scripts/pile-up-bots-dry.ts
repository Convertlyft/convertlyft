/**
 * CVL-889 S10 — the pile-up rule's DRY RUN (packages/db/src/pile-up-bots.ts). Read-only: writes nothing, flags nothing.
 *
 *   DATABASE_URL=<read-only role> npx vite-node scripts/pile-up-bots-dry.ts --from 2026-11-01 --to 2026-11-13 [--sites <id>,<id>]
 *
 * The night slot, one rule: a run may START 02:00–03:30 UTC; 03:45 UTC is the hard stop, after which no new read starts
 * (the days left are named 'stopped'). It reads one site and one report day at a time, each read its own READ ONLY
 * transaction under an 8 s statement_timeout.
 * Prints one JSON line per site (ids cut to 8 characters), then the totals per N x R cell. No visit id is read.
 * DATABASE_URL is required — without it openDriver falls back to a local pglite.
 */
import { openDriver } from '../packages/db/src/driver';
import { GRID, RULE, SHARE_BANDS, THIN_BASE_DAYS, cellKey, dryRunSite, readOnly, slotOpen, slotStop } from '../packages/db/src/pile-up-bots';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const from = arg('--from');
const to = arg('--to');
const only = arg('--sites')?.split(',').filter(Boolean);

if (!process.env.DATABASE_URL) {
  console.error('pile-up-bots-dry: DATABASE_URL is required (the read-only role)');
  process.exit(1);
}
if (!from || !to || !DATE.test(from) || !DATE.test(to) || from > to) {
  console.error('pile-up-bots-dry: --from and --to are required, YYYY-MM-DD, from <= to');
  process.exit(1);
}
const now = new Date();
if (!slotOpen(now)) {
  console.error(`pile-up-bots-dry: a run may start only 02:00–03:30 UTC (hard stop 03:45 UTC); now ${now.toISOString()}`);
  process.exit(1);
}

const driver = await openDriver();
try {
  const sites = only ?? (await driver.query<{ id: string }>('select id from workspaces order by created_at')).map((r) => r.id);
  const read = readOnly(driver);
  const total: Record<string, number> = {};
  const nOnly: Record<string, number> = {};
  for (const N of GRID.N) for (const R of GRID.R) { total[cellKey(N, R)] = 0; nOnly[cellKey(N, R)] = 0; }
  const bands: Record<string, number> = Object.fromEntries(SHARE_BANDS.map((b) => [b, 0]));
  console.log(JSON.stringify({ mode: 'dry-run', from, to, sites: sites.length, started: now.toISOString(), rule: RULE, thin_base_days: THIN_BASE_DAYS,
    note: 'days are each site\'s own report days, as Home counts them' }));
  for (const site of sites) {
    const t0 = Date.now();
    const r = await dryRunSite(read, site, from, to, { stopAt: slotStop(now) });
    for (const d of r.days) for (const k of Object.keys(total)) { total[k]! += d.flag[k] ?? 0; nOnly[k]! += d.n_only[k] ?? 0; }
    for (const b of SHARE_BANDS) bands[b]! += r.n_only_share_bands[b];
    console.log(JSON.stringify({ ...r, site: site.slice(0, 8), ms: Date.now() - t0 }));
  }
  console.log(JSON.stringify({ total, n_only: nOnly, n_only_share_bands: bands, done: new Date().toISOString() }));
} finally {
  await driver.close();
}
