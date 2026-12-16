#!/usr/bin/env node
/**
 * D13a's BASELINE, PART ONE: what the saved rows already say.
 *
 *   node scripts/ask-baseline.mjs            # production, read-only
 *   node scripts/ask-baseline.mjs --json     # the same rows, machine-readable
 *
 * WHY A SCRIPT AND NOT A HAND COUNT. The PRD's baseline must be a reading, and
 * every figure in it has to be traceable to the query that produced it. So the
 * query is in this file, the output is pasted into the PRD verbatim with the
 * date and the command, and no number is ever typed by a person.
 *
 * READ-ONLY, AND PROVABLY SO. One statement, and it is a SELECT: the runner
 * refuses to send anything else. This talks to the LIVE database holding real
 * customer workspaces, so "I only meant to read" is not a safety argument —
 * the check is.
 *
 * WHAT IT CANNOT SAY. Where questions started and how many days the app was
 * opened have NO history: nothing recorded them before migration 0158. That is
 * the whole reason S0 ships to production on its own and collects for a period
 * the owner sets. This script prints what CAN be measured now and says plainly
 * that the other two have no before.
 */
import { readFileSync } from 'node:fs';

const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const DAYS = 30;
const JSON_OUT = process.argv.includes('--json');

/** The token, from the environment or the shared credentials file. Never echoed. */
function token() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN;
  try {
    const file = readFileSync('C:/Users/you/.ai_credentials.env', 'utf8');
    return file.match(/^SUPABASE_ACCESS_TOKEN=(.+)$/m)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/**
 * Per workspace, per ISO week, over the last 30 days: questions asked, threads
 * opened, notes kept, and changes approved from a feed card.
 *
 * `date_trunc('week', …)` is Monday-based and the timestamps are UTC, which is
 * the same day boundary D13a counts on. A week with nothing in it produces no
 * row — an absent row is "nothing happened", and inventing a zero row for
 * every workspace × week would be inventing rows.
 */
const SQL = `
with weeks as (
  select w.id as workspace_id, w.name,
         date_trunc('week', d)::date as week
    from workspaces w
    cross join generate_series(
      date_trunc('week', now() - interval '${DAYS} days'),
      date_trunc('week', now()),
      interval '1 week') as d
)
-- [removed when published: a note that named a real site or a private business detail]
-- workspace", and two rows under one label read as a duplicate rather than as
-- two sites. The first segment of the id disambiguates them without printing a
-- uuid across the page.
select k.name || ' (' || left(k.workspace_id::text, 8) || ')' as workspace,
       to_char(k.week, 'YYYY-MM-DD') as week_starting,
       (select count(*) from ask_turns t
         where t.workspace_id = k.workspace_id
           and t.created_at >= k.week and t.created_at < k.week + interval '1 week'
           and t.created_at >= now() - interval '${DAYS} days') as questions,
       (select count(*) from ask_conversations c
         where c.workspace_id = k.workspace_id
           and c.created_at >= k.week and c.created_at < k.week + interval '1 week'
           and c.created_at >= now() - interval '${DAYS} days') as threads,
       (select count(*) from agent_memory m
         where m.workspace_id = k.workspace_id
           and m.created_at >= k.week and m.created_at < k.week + interval '1 week'
           and m.created_at >= now() - interval '${DAYS} days') as notes,
       (select count(*) from ask_feed_approvals a
         where a.workspace_id = k.workspace_id
           and a.created_at >= k.week and a.created_at < k.week + interval '1 week'
           and a.created_at >= now() - interval '${DAYS} days') as approved_changes
  from weeks k
 order by k.name, k.week
`.trim();

if (!/^with\b/i.test(SQL) || /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(SQL)) {
  console.error('ask-baseline: the statement is not read-only. Refusing to send it.');
  process.exit(2);
}

const TOKEN = token();
if (!TOKEN) {
  console.error('ask-baseline: SUPABASE_ACCESS_TOKEN is not set and the credentials file has no row for it.');
  process.exit(2);
}

const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: SQL, read_only: true }),
});
if (!res.ok) {
  console.error(`ask-baseline: ${res.status} ${(await res.text()).slice(0, 400)}`);
  process.exit(1);
}
const rows = await res.json();

if (JSON_OUT) {
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}

const asked = new Date().toISOString();
console.log(`Ask baseline — production project ${REF}, last ${DAYS} days, read ${asked}`);
console.log(`Command: node scripts/ask-baseline.mjs`);
console.log('');
if (rows.length === 0) {
  console.log('No workspaces. Nothing to count.');
} else {
  const head = ['workspace', 'week_starting', 'questions', 'threads', 'notes', 'approved_changes'];
  const table = [head, ...rows.map((r) => head.map((h) => String(r[h] ?? '')))];
  const width = head.map((_, i) => Math.max(...table.map((r) => r[i].length)));
  for (const [n, row] of table.entries()) {
    console.log(row.map((cell, i) => cell.padEnd(width[i])).join('  ').trimEnd());
    if (n === 0) console.log(width.map((w) => '-'.repeat(w)).join('  '));
  }
}
console.log('');
console.log('Not measurable before migration 0158, by construction:');
console.log('  - where each question started (ask_turns.entry)');
console.log('  - the days the app was opened (app_open_days)');
console.log('Both start from zero history. That is why S0 ships to production alone and collects.');
