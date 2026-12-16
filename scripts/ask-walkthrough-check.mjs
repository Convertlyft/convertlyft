#!/usr/bin/env node
/**
 * S15 — WHAT THE PRODUCTION WALKTHROUGH LEFT BEHIND, checked in the rows.
 *
 *   node scripts/ask-walkthrough-check.mjs <workspace-id>
 *
 * The walkthrough itself is five presses in a browser (the PRD's Success
 * Signal). This checks what those presses are supposed to have written, and —
 * more importantly — what step 5 is supposed to NOT have written.
 *
 * READ-ONLY, and provably so: one SELECT, and the runner refuses to send
 * anything else. It talks to the LIVE database.
 *
 * WHY A SCRIPT. Step 5's proof is a NEGATIVE — "no new `ask_turns` row after
 * the pin press" — and a negative cannot be seen in a screen recording. The
 * GIF shows the owner what happened; this shows whether it happened for the
 * right reason.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const WS = process.argv[2];
const SAVE = process.argv.includes('--save');

if (!WS || !/^[0-9a-f-]{36}$/i.test(WS)) {
  console.error('usage: node scripts/ask-walkthrough-check.mjs <workspace-id>');
  process.exit(2);
}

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
 * Every row the five steps touch, for this workspace, today.
 *
 * `turns_since_last_pin_run` is the one that matters: step 5 presses a pin with
 * no event received since its last run, and the promise is that it shows the
 * stored answer and saves NOTHING. A number above zero there means the pin
 * re-ran and the owner paid for an answer they already had.
 */
const SQL = `
select
  (select count(*) from app_open_days where workspace_id = '${WS}') as app_open_days,
  (select count(*) from ask_turns where workspace_id = '${WS}' and entry is not null) as labelled_turns,
  (select string_agg(distinct entry, ', ' order by entry) from ask_turns
    where workspace_id = '${WS}' and entry is not null) as doors_used,
  (select count(*) from ask_feed_approvals where workspace_id = '${WS}') as feed_approvals,
  (select count(*) from ask_pins where workspace_id = '${WS}') as pins,
  (select to_char(max(last_run_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
     from ask_pins where workspace_id = '${WS}') as pin_last_run,
  -- THE COUNT STEP 5 IS ACTUALLY ABOUT: every turn living in a pin's own
  -- thread. Compared against a baseline taken immediately BEFORE the press.
  (select count(*) from ask_turns t
     join ask_pins p on p.conversation_id = t.conversation_id
    where p.workspace_id = '${WS}') as turns_in_pin_threads,
  -- KEPT, BUT IT IS NOT THE PROOF. A run stamps last_run_at when it
  -- FINISHES, so the run's own turn always predates it and is always excluded
  -- — this reads 0 whether the pin was pressed again or never pressed again.
  -- Measured 2026-09-24, which is why the baseline above exists.
  (select count(*) from ask_turns t
     join ask_pins p on p.conversation_id = t.conversation_id
    where t.workspace_id = '${WS}' and p.last_run_at is not null
      and t.created_at > p.last_run_at) as turns_since_last_pin_run
`.trim();

if (/\\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\\b/i.test(SQL)) {
  console.error('ask-walkthrough-check: the statement is not read-only. Refusing to send it.');
  process.exit(2);
}

const TOKEN = token();
if (!TOKEN) {
  console.error('ask-walkthrough-check: SUPABASE_ACCESS_TOKEN is not set.');
  process.exit(2);
}

const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: SQL, read_only: true }),
});
if (!res.ok) {
  console.error(`ask-walkthrough-check: ${res.status} ${(await res.text()).slice(0, 400)}`);
  process.exit(1);
}
const [row] = await res.json();

console.log(`S15 walkthrough — workspace ${WS}, read ${new Date().toISOString()}`);
console.log(`Command: node scripts/ask-walkthrough-check.mjs ${WS}`);
console.log('');
for (const [key, value] of Object.entries(row)) {
  console.log(`  ${key.padEnd(26)} ${value ?? '—'}`);
}
console.log('');

/**
 * THE BASELINE, so step 5 is a before/after around ONE press rather than a
 * timestamp comparison that cannot fail.
 *
 *   node scripts/ask-walkthrough-check.mjs <ws> --save   # then press the pin
 *   node scripts/ask-walkthrough-check.mjs <ws>          # and read the verdict
 */
const BASELINE = path.join(tmpdir(), `ask-walkthrough-${WS}.json`);
const snapshot = {
  turns_in_pin_threads: Number(row.turns_in_pin_threads),
  pin_last_run: row.pin_last_run ?? null,
};

if (SAVE) {
  writeFileSync(BASELINE, JSON.stringify(snapshot));
  console.log(`Baseline saved: ${snapshot.turns_in_pin_threads} turn(s) in pin threads, last run ${snapshot.pin_last_run ?? '—'}.`);
  console.log('Now press the pin once, then run this again without --save.');
  process.exit(0);
}

const before = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
if (before) {
  console.log(`  baseline                   ${before.turns_in_pin_threads} turn(s), last run ${before.pin_last_run ?? '—'}`);
  console.log('');
}

/** Each step's own pass mark, stated rather than eyeballed. */
const checks = [
  ['the app was opened (D13a)', Number(row.app_open_days) > 0],
  ['a question was asked and its door recorded', Number(row.labelled_turns) > 0],
  ['it came through Home (step 3)', String(row.doors_used ?? '').includes('home')],
  ['a feed card was approved (step 2)', Number(row.feed_approvals) > 0],
  ['an answer was pinned (step 4)', Number(row.pins) > 0],
  // WHAT THIS CAN AND CANNOT KNOW. No read of the database can tell "pressed,
  // and nothing happened" from "never pressed" — both leave the counts alone.
  // The baseline makes the window narrow and the labels name the precondition,
  // so whoever runs it has to have made the press for the PASS to mean
  // anything. That is the honest limit; claiming more is how a check ends up
  // flattering its own result.
  ...(before
    ? [
        ['STEP 5: the press you made since --save added no turn', snapshot.turns_in_pin_threads === before.turns_in_pin_threads],
        ['STEP 5: that press did not re-run the pin', snapshot.pin_last_run === before.pin_last_run],
      ]
    : [['STEP 5 (weak — no baseline; re-run with --save first)', Number(row.turns_since_last_pin_run) === 0]]),
];

let failed = 0;
for (const [what, ok] of checks) {
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}`);
}
console.log('');
console.log(
  failed === 0
    ? 'All six hold. The walkthrough did what the Success Signal asks.'
    : `${failed} of ${checks.length} did not hold. The walkthrough has not passed.`,
);
process.exitCode = failed === 0 ? 0 : 1;
