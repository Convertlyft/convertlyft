#!/usr/bin/env node
/**
 * WHAT THE SEO ROOM'S SUPPLIER COSTS US — the internal read.
 *
 *   node scripts/seo-supplier-spend.mjs [--days 7]
 *
 * S33 took provider dollars off every customer screen (G1-Q1 → A, G2-Q20 → C).
 * [removed when published: a note that named a real site or a private business detail]
 * $0.42 of $5.00 (the platform default ceiling) · Rank check price $0.0006 per
 * page" — our supplier account, our cost control and our cost of goods, to the
 * person we are asking to trust us with his site.
 *
 * THE NUMBERS ARE NOT GONE, THEY MOVED. Every one of them is still in
 * `operator_runs` and still reachable; what changed is who reads them. This is
 * that reader.
 *
 * WHY A SCRIPT AND NOT A PAGE. The ticket says "an internal admin page" and the
 * design's own Open threads say "where the internal admin spend page lives" is
 * NOT DECIDED. This app has no internal surface: the Developer room is the
 * owner's own API console, so putting supplier spend there would put it back on
 * a customer screen — the exact thing S33 removes. Rather than invent a room
 * the owner has not chosen, the capability keeps a home the platform operator
 * already uses, and the page can be built the day he says where it goes.
 *
 * It reads. It never writes, and it never calls the vendor.
 */

import { Pool } from 'pg';
import { SUPABASE_SSL } from '../apps/web/supabase-ca.mjs';

const args = process.argv.slice(2);
const days = Number(args[args.indexOf('--days') + 1]) || 1;
if (!Number.isFinite(days) || days < 1 || days > 90) {
  console.error('--days must be between 1 and 90');
  process.exit(2);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. This reads production; set it deliberately.');
  process.exit(2);
}

const pool = new Pool({ connectionString: url, max: 2, ssl: /\.supabase\.(com|co)$/.test(new URL(url).hostname) ? SUPABASE_SSL : undefined });
const usd = (n) => `$${Number(n ?? 0).toFixed(4)}`;

try {
  const { rows } = await pool.query(
    // THE CONTENT LANE SPENDS TOO (S23). This read `operator_runs` alone, so
    // every "SEO spend" figure an owner or an operator saw was missing what
    // the writing lane bought — and `content_drafts` is charged to the same
    // daily ceiling. A total that leaves out one of its two sources is not a
    // total.
    //
    // `cost_usd` is NULL there when the provider did not tell us what a call
    // cost (S21), so the drafts are counted in two columns: what they cost,
    // and how many carried no figure at all. A row with no figure is not a
    // row that cost nothing, and the caller is told how many there were.
    `select w.name as workspace, r.run_date::text as day, r.run_type,
            sum(r.cost_usd) as cost, count(*)::int as runs, 0::int as unpriced
       from operator_runs r
       join workspaces w on w.id = r.workspace_id
      where r.run_date > current_date - $1::int
      group by 1, 2, 3
      union all
     select w.name as workspace, d.created_at::date::text as day, 'content-draft' as run_type,
            coalesce(sum(d.cost_usd), 0) as cost, count(*)::int as runs,
            count(*) filter (where d.cost_usd is null)::int as unpriced
       from content_drafts d
       join workspaces w on w.id = d.workspace_id
      where d.created_at::date > current_date - $1::int
      group by 1, 2, 3
      order by 2 desc, 4 desc`,
    [days],
  );

  if (rows.length === 0) {
    console.log(`No supplier spend recorded in the last ${days} day(s).`);
  } else {
    let total = 0;
    for (const r of rows) {
      total += Number(r.cost);
      console.log(
        `${r.day}  ${String(r.workspace).padEnd(28)} ${String(r.run_type).padEnd(18)} ` +
        `${usd(r.cost).padStart(10)}  ${r.runs} run(s)` +
        // NAMED, NOT FOLDED IN. A draft whose cost the provider never
        // reported is not a draft that cost nothing.
        (Number(r.unpriced) > 0 ? `  (${r.unpriced} with no figure reported)` : ''),
      );
    }
    console.log(`\n${usd(total)} across ${rows.length} (workspace, day, kind) group(s).`);
  }

  // The per-site ceiling, which is a cost control of ours and not a limit the
  // owner agreed to — it belongs here and nowhere else.
  const caps = await pool.query(
    `select name, operator_daily_cost_cap_usd as cap from workspaces
      where operator_daily_cost_cap_usd is not null order by 1`,
  );
  if (caps.rows.length > 0) {
    console.log('\nPer-site daily ceilings:');
    for (const c of caps.rows) console.log(`  ${String(c.name).padEnd(28)} ${usd(c.cap)}`);
  }
} finally {
  await pool.end();
}
