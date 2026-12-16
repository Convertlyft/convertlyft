// CVL-645 (Ask S2): the load run. N live turns a minute plus one refill burst, through the real queue and two real
// workers (claim, lease, settle, write keys), on a THROWAWAY Postgres on this machine. Stand-in model and door: $0.
// Never production: it refuses any database that is not on 127.0.0.1 or localhost.
//
//   ASK_LOAD_N=92 ASK_LOAD_SEED_STEPS=1000000 ASK_LOAD_DATABASE_URL=postgres://postgres:<pw>@127.0.0.1:<port>/postgres \
//     npx vite-node scripts/ask-load.ts
//
// [removed when published: a note that named a real site or a private business detail]
// rest are modelled inputs, printed with the result: ASK_LOAD_MINUTES (3), ASK_LOAD_STEPS per turn (3),
// ASK_LOAD_STEP_MS per step (3,400: R3-2, the measured median of one routing call), ASK_LOAD_BURST background turns
// released at once (placeholder N: one minute's worth, until S18 sets the per-site watcher limit), ASK_LOAD_SEED_STEPS
// finished steps written (and ANALYZEd) before the run, so every claim runs over a grown ask_steps (review-1984 H2/M3:
// nothing ever prunes it).
// WHAT IT MEASURES (review-1984 M3): `live_claim_ms` is pickup, a live turn's creation to its first step's claim. It is
// NOT the first visible trail line, which also holds the step's own time (STEP_MS); R3-7's feel gate on that line is
// S12's, measured on prod. A reclaim happens here only if a worker's lease lapses, which this run does not force:
// reclaim is proven by the tests (ask-runner-queue, ask-resume-0544), and `reclaimed_steps` only reports any that occurred.
// Pass: 0 lost turns, 0 duplicate and 0 missing writes, live claim p75 under 1,000 ms, overall and while the burst drains.
// Exit 1 otherwise.
import pg from 'pg';
import { AUTH_SHIM_SQL, attachPoolErrorHandler, findMigrationsDir, PgNodeDriver } from '../packages/db/src/driver.ts';
import { applyMigrations, loadMigrationFiles } from '../packages/db/src/migrate.ts';
import { createWorkspace } from '../packages/db/src/seed.ts';
import { enqueueTurn, type ClaimedStep, type StepResult } from '../packages/db/src/ask-runner.ts';
import { claimWriteKey } from '../packages/db/src/ask-step-writes.ts';
import { LEGACY_STATUS, PRIORITY } from '../packages/db/src/ask-runner-contract.ts';
import { ASK_WORKER_CONCURRENCY, runWorker } from '../packages/db/src/ask-worker.ts';
/** The member every load turn is asked by (S4: ask_turns.member_id, re-derived per step). */
const LOAD_MEMBER = '00000000-0000-4000-8000-0000000004ad';

const num = (name: string, fallback?: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw && fallback !== undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number (got ${raw ?? 'nothing'})`);
  return n;
};
const N = num('ASK_LOAD_N');
const MINUTES = num('ASK_LOAD_MINUTES', 3);
const STEPS = num('ASK_LOAD_STEPS', 3);
const STEP_MS = num('ASK_LOAD_STEP_MS', 3_400);
const BURST = num('ASK_LOAD_BURST', N);
const SEED_STEPS = (() => { const raw = process.env.ASK_LOAD_SEED_STEPS?.trim(); return raw ? num('ASK_LOAD_SEED_STEPS') : 0; })();
const url = process.env.ASK_LOAD_DATABASE_URL?.trim() ?? '';
const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('ASK_LOAD_DATABASE_URL must be a throwaway database on this machine (127.0.0.1 or localhost)');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const p75 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.75) - 1]! : null);

async function main(): Promise<number> {
  const admin = new PgNodeDriver(attachPoolErrorHandler(new pg.Pool({ connectionString: url, max: 4 })));
  await admin.exec(AUTH_SHIM_SQL);
  await admin.exec(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then create role cvl_local_ro login bypassrls; end if; end $$`);
  await applyMigrations(admin, loadMigrationFiles(findMigrationsDir()));
  await admin.exec(`alter role cvl_ask_worker password 'ask-load-only'`);
  const ws = (await createWorkspace(admin, 'ask-load.example')).workspace_id;
  // CVL-648 (S4): every turn is a member's, and each step re-derives that member's seat before it runs.
  await admin.exec(`insert into auth.users (id, email) values ($1, 'load@ask-load.example')`, [LOAD_MEMBER]);
  await admin.exec(`insert into workspace_members (workspace_id, user_id, role, rights) values ($1, $2, 'member', '{ai_spend}')`, [ws, LOAD_MEMBER]);
  if (SEED_STEPS > 0) {
    // Finished turns of 1,000 steps each, as a long-lived queue holds them, 100 turns a statement (the driver's
    // statement timeout), then ANALYZE (autovacuum would in time).
    for (let left = Math.ceil(SEED_STEPS / 1000); left > 0; left -= 100) await admin.query(
      `with conv as (insert into ask_conversations (workspace_id, title) select $1, 'seed' from generate_series(1, $2) returning id),
            turns as (insert into ask_turns (conversation_id, workspace_id, position, question, run_state, status)
                      select id, $1, 0, 'seed', 'done', $3 from conv returning id)
       insert into ask_steps (turn_id, workspace_id, step_no, kind, status, attempt, finished_at)
       select t.id, $1, g, 'question', 'done', 1, now() from turns t, generate_series(1, 1000) g`,
      [ws, Math.min(left, 100), LEGACY_STATUS.done]);
    await admin.exec('analyze ask_steps; analyze ask_turns');
  }
  const workerUrl = Object.assign(new URL(url), { username: 'cvl_ask_worker', password: 'ask-load-only' }).toString();
  // Two workers, each on the production pool cap (2), run as cvl_ask_worker like ask-worker on Railway.
  const pools = [0, 1].map(() => new PgNodeDriver(attachPoolErrorHandler(new pg.Pool({ connectionString: workerUrl, max: 2 }))));

  const sent = new Map<string, number>(); // turn → writes sent
  const handler = async (step: ClaimedStep): Promise<StepResult> => {
    await sleep(STEP_MS); // the stand-in model call: time, no connection held
    const n = typeof step.input.n === 'number' ? step.input.n : 1;
    if (n < STEPS) return { outcome: 'ok', visible: { label: 'Reading' }, output: {}, next: { kind: 'loop', input: { n: n + 1 } } };
    const db = pools[0]!;
    if ((await claimWriteKey(db, { turnId: step.turn_id, workspaceId: step.workspace_id, stepNo: step.step_no, callNo: 1, tool: 'stand_in_write', attempt: step.attempt })) === 'send') sent.set(step.turn_id, (sent.get(step.turn_id) ?? 0) + 1);
    return { outcome: 'ok', visible: { label: 'Writing the answer' }, output: {} };
  };
  const handlers = { question: handler, loop: handler };
  const stops = pools.map(() => new AbortController());
  const workers = pools.map((db, i) => runWorker({ db, workerId: `load-w${i + 1}`, signal: stops[i]!.signal, idleMs: 50, concurrency: ASK_WORKER_CONCURRENCY, handlers, log: () => {} }));

  let peakConnections = 0;
  const sampler = setInterval(async () => {
    const [row] = await admin.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where usename = 'cvl_ask_worker'`);
    peakConnections = Math.max(peakConnections, row?.n ?? 0);
  }, 500);

  const started = Date.now();
  const burstAt = started + (MINUTES * 60_000) / 2;
  let burstTurns: string[] = [];
  let made = 0;
  const live: string[] = [];
  for (let i = 0; i < N * MINUTES; i += 1) {
    const due = started + (i * 60_000) / N;
    if (Date.now() < due) await sleep(due - Date.now());
    if (burstTurns.length === 0 && Date.now() >= burstAt) {
      // The refill burst: every waiting question, watcher and check-back released at once (background priority).
      for (let b = 0; b < BURST; b += 1) {
        const { turnId } = await enqueueTurn(admin, { workspaceId: ws, memberId: LOAD_MEMBER, page: 'home', question: 'burst', clientTurnId: `burst-${b}-${started}`, title: 'burst' });
        burstTurns.push(turnId);
      }
      await admin.query(`update ask_steps set priority = $2 where turn_id = any($1::uuid[])`, [burstTurns, PRIORITY.background]);
    }
    const { turnId } = await enqueueTurn(admin, { workspaceId: ws, memberId: LOAD_MEMBER, page: 'home', question: `live ${i}`, clientTurnId: `live-${i}-${started}`, title: 'live' });
    live.push(turnId);
    made += 1;
  }
  const all = [...live, ...burstTurns];
  const drainBy = Date.now() + 10 * 60_000;
  while (Date.now() < drainBy) {
    const [row] = await admin.query<{ n: number }>(`select count(*)::int as n from ask_turns where id = any($1::uuid[]) and run_state <> 'done'`, [all]);
    if (row!.n === 0) break;
    await sleep(1_000);
  }
  for (const s of stops) s.abort();
  await Promise.all(workers);
  clearInterval(sampler);

  const firstStep = await admin.query<{ turn_id: string; ms: number; created: Date }>(
    `select t.id as turn_id, extract(epoch from (s.started_at - t.created_at)) * 1000 as ms, t.created_at as created
       from ask_turns t join ask_steps s on s.turn_id = t.id and s.step_no = 1
      where t.id = any($1::uuid[])`, [live]);
  const burstEnd = await admin.query<{ at: Date | null }>(`select max(finished_at) as at from ask_steps where turn_id = any($1::uuid[])`, [burstTurns]);
  const inBurst = firstStep.filter((r) => r.created.getTime() >= burstAt && (!burstEnd[0]?.at || r.created <= burstEnd[0].at));
  const [lost] = await admin.query<{ n: number }>(`select count(*)::int as n from ask_turns where id = any($1::uuid[]) and run_state <> 'done'`, [all]);
  const [keys] = await admin.query<{ n: number }>(`select count(*)::int as n from ask_step_writes where turn_id = any($1::uuid[])`, [all]);
  const [reclaimed] = await admin.query<{ n: number }>(`select count(*)::int as n from ask_steps where turn_id = any($1::uuid[]) and attempt > 1`, [all]);
  const report = {
    inputs: { N, MINUTES, STEPS, STEP_MS, BURST, SEED_STEPS: Math.ceil(SEED_STEPS / 1000) * 1000, concurrency: ASK_WORKER_CONCURRENCY, workers: 2, pool_max: 2 },
    turns: { live: made, burst: burstTurns.length },
    lost_turns: lost!.n,
    duplicate_writes: [...sent.values()].reduce((sum, v) => sum + Math.max(0, v - 1), 0),
    missing_writes: all.filter((t) => !sent.has(t)).length,
    write_keys: keys!.n,
    reclaimed_steps: reclaimed!.n,
    live_claim_ms: { p75: p75(firstStep.map((r) => Number(r.ms))), n: firstStep.length },
    live_claim_ms_during_burst: { p75: p75(inBurst.map((r) => Number(r.ms))), n: inBurst.length },
    peak_worker_connections: peakConnections,
  };
  console.log(JSON.stringify(report, null, 2));
  for (const p of pools) await p.close();
  await admin.close();
  const pass = report.lost_turns === 0 && report.duplicate_writes === 0 && report.missing_writes === 0
    && (report.live_claim_ms.p75 ?? Infinity) < 1_000 && (report.live_claim_ms_during_burst.p75 ?? Infinity) < 1_000;
  console.log(pass ? 'ask-load: PASS' : 'ask-load: FAIL');
  return pass ? 0 : 1;
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error(`ask-load: ${String((error as Error)?.stack ?? error)}`);
  process.exit(1);
});
