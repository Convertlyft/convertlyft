#!/usr/bin/env node
/**
 * What people OUTSIDE the team did — the reading the invited-users experiment
 * is decided on (≥3 outsiders returning in week 2, and which door they used).
 *
 *   node scripts/outsider-usage.mjs            # production, last 28 days, read-only
 *   node scripts/outsider-usage.mjs --days 14
 *
 * An insider is any account on @convertlyft.example or @resend.dev (the service
 * account and test inboxes), or listed in CVL_INSIDER_EMAILS (the owner's own
 * accounts and the seeded demo admin). That list lives in the environment or
 * the shared credentials file, never in the repo. Without it the owner would
 * count as an outsider, so the script refuses to run rather than print a
 * number that is wrong in the direction everyone wants.
 *
 * Screens come from api_audit `session:` rows (one per person, workspace and
 * screen per five minutes — `staging/api/_lib/gate.mjs`). Nothing recorded
 * them between 2026-08-24 and the day that wrapper shipped, so an empty week
 * in that stretch is "not measured", never "nobody came". MCP calls come from
 * api_audit rows of tokens an outsider created. No email is ever printed.
 *
 * Past 90 days the raw api_audit rows are pruned (0258); the window reads the
 * daily rollup for those days (scripts/api-audit-window.mjs), at day grain.
 */
import { readFileSync } from 'node:fs';
import { auditWindowCte } from './api-audit-window.mjs';

const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const at = process.argv.indexOf('--days');
const DAYS = at > 0 ? Number(process.argv[at + 1]) : 28;
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 365) {
  console.error('outsider-usage: --days takes a whole number from 1 to 365.');
  process.exit(2);
}

function fromCreds(name) {
  if (process.env[name]) return process.env[name];
  try {
    const file = readFileSync('C:/Users/you/.ai_credentials.env', 'utf8');
    return file.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

const TOKEN = fromCreds('SUPABASE_ACCESS_TOKEN');
const INSIDERS = (fromCreds('CVL_INSIDER_EMAILS') ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
if (!TOKEN || INSIDERS.length === 0) {
  console.error('outsider-usage: needs SUPABASE_ACCESS_TOKEN and CVL_INSIDER_EMAILS (env or credentials file).');
  process.exit(2);
}

const quoted = INSIDERS.map((e) => `'${e.replace(/'/g, "''")}'`).join(', ');
const OUTSIDERS = `select id from auth.users
  where lower(email) not like '%@convertlyft.example' and lower(email) not like '%@resend.dev'
    and lower(email) not in (${quoted})`;

const AUDIT = auditWindowCte(DAYS);

const QUERIES = {
  'Outsider accounts': `
    select count(*) as accounts,
           count(*) filter (where last_sign_in_at >= now() - interval '${DAYS} days') as signed_in_in_window
      from auth.users where id in (${OUTSIDERS})`,
  'Screens opened by outsiders, per week': `
    with ${AUDIT}, reads as (
      select substr(credential, 9)::uuid as person, operation, at
        from audit
       where credential ~ '^session:[0-9a-f-]{36}$' and status = 200)
    select to_char(date_trunc('week', at), 'YYYY-MM-DD') as week_starting, operation as screen,
           count(distinct person) as people, count(distinct (person, at::date)) as person_days
      from reads where person in (${OUTSIDERS})
     group by 1, 2 order by 1, 3 desc, 2`,
  'Outsiders who opened anything, per week (returning = also opened in an earlier week)': `
    with ${AUDIT}, reads as (
      select distinct substr(credential, 9)::uuid as person, date_trunc('week', at) as week
        from audit
       where credential ~ '^session:[0-9a-f-]{36}$' and status = 200)
    select to_char(r.week, 'YYYY-MM-DD') as week_starting, count(*) as people,
           count(*) filter (where exists (select 1 from reads e where e.person = r.person and e.week < r.week)) as returning
      from reads r where r.person in (${OUTSIDERS})
     group by 1 order by 1`,
  'MCP calls on tokens outsiders created, per week': `
    with ${AUDIT}
    select to_char(date_trunc('week', a.at), 'YYYY-MM-DD') as week_starting,
           sum(a.calls) as calls, count(distinct t.created_by) as people
      from audit a join api_tokens t on a.credential = 'pat:' || t.token_id
     where a.surface = 'mcp' and not t.is_demo
       and t.created_by in (${OUTSIDERS})
     group by 1 order by 1`,
};

async function run(sql) {
  if (!/^\s*(select|with)\b/i.test(sql) || /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(sql)) {
    throw new Error('outsider-usage: a statement is not read-only. Refusing to send it.');
  }
  const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql, read_only: true }),
  });
  if (!res.ok) throw new Error(`outsider-usage: ${res.status} ${(await res.text()).slice(0, 400)}`);
  return res.json();
}

function print(rows) {
  if (rows.length === 0) return console.log('(no rows)');
  const head = Object.keys(rows[0]);
  const table = [head, ...rows.map((r) => head.map((h) => String(r[h] ?? '')))];
  const width = head.map((_, i) => Math.max(...table.map((r) => r[i].length)));
  for (const [n, row] of table.entries()) {
    console.log(row.map((cell, i) => cell.padEnd(width[i])).join('  ').trimEnd());
    if (n === 0) console.log(width.map((w) => '-'.repeat(w)).join('  '));
  }
}

console.log(`Outsider usage — production project ${REF}, last ${DAYS} days, read ${new Date().toISOString()}`);
console.log(`Command: node scripts/outsider-usage.mjs --days ${DAYS}  ·  ${INSIDERS.length} listed insiders excluded, plus @convertlyft.example and @resend.dev`);
for (const [title, sql] of Object.entries(QUERIES)) {
  console.log(`\n${title}`);
  print(await run(sql));
}
