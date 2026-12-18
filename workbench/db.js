// The door to the production database. It is READ-ONLY.
//
// Every read is one plain SELECT with no SET of any kind: the owner's rules for
// production reads. At most four run at once. Two ways in, same answers:
//   - the workbench_reader login (CVL-984, migration 0603), when this machine has
//     WORKBENCH_READER_DB_URL: read-only by default, 60 s statement limit, and it
//     can read only the visit tables and safe columns. No 1.6 s API cost per read.
//   - only when this machine has no login: the Supabase management API with read_only:true.
// A read the login stops at its 60 s limit is NOT run again on the API: the limit is the limit.
// Credentials are read from the credentials file on this machine and are never
// logged, printed, or sent to the screen or the terminal.
import { dbTls } from './tls.js';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REF = process.env.CVL_SUPABASE_REF || 'xxxxxxxxxxxxxxxxxxxx';
const PARALLEL = 4;
const LIMIT_MS = 110000; // the API's way in only: under the database's own 120 s statement limit

/** A text value written safely into SQL. The management API takes no parameters, so every value goes through here. */
export const lit = (v) => `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
/** A moment written into SQL. */
export const ts = (ms) => `'${new Date(ms).toISOString()}'::timestamptz`;
export const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

export function readCred(name) {
  let v = process.env[name];
  if (v == null) {
    try { v = (readFileSync(join(homedir(), '.ai_credentials.env'), 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm')) || [])[1]; } catch { /* no file: no live data */ }
  }
  return (v || '').trim().replace(/^["']|["']$/g, '');
}

// Rows from the login look like rows from the management API (JSON): counts and sums
// as numbers, moments as ISO text, days as YYYY-MM-DD.
const iso = (v) => new Date(v).toISOString();
const TYPES = { 20: Number, 21: Number, 23: Number, 700: Number, 701: Number, 1700: Number, 1082: (v) => v, 1114: (v) => iso(`${v}Z`), 1184: iso };
const types = { getTypeParser: (oid, format) => TYPES[oid] || pg.types.getTypeParser(oid, format) };

/** The first 16 hex of the SQL text's sha256 (as check-days.mjs pins the SQL it sends). */
export const sqlHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

const aborted = () => Object.assign(new Error('The read was withdrawn: nobody is waiting for it.'), { name: 'AbortError' });
/** A read the database stopped for time, in words: what happened and what to try, never the database's own error. */
const tooLong = (seconds) => Object.assign(new Error(`This took longer than the database allows (${seconds} seconds) for this site and these dates. Try fewer days (wb range 7d).`), { code: 504 });

/** One plain SELECT: no second statement, no SET, nothing that is not a read. */
function single(sql) {
  const text = sql.trim();
  // Quoted values are set aside first, so a value that contains a semicolon is still just a value.
  const bare = text.replace(/'(?:[^']|'')*'/g, "''");
  if (!/^(select|with)\b/i.test(bare) || bare.includes(';')) throw new Error('The workbench only sends a single SELECT.');
  return text;
}

/** Returns null when this machine has no credential, so the app stays on sample data. For the checks only: `via` forces
 *  one way in, `pool` stands in for the login's connections, and `api` is the address of a stand-in for the API (then no
 *  credential is read or sent). */
export function createDb({ via = null, pool: connections = (o) => new pg.Pool(o), api = null } = {}) {
  const url = via === 'api' || api ? '' : readCred('WORKBENCH_READER_DB_URL');
  const token = api ? 'check' : via === 'login' ? '' : readCred('SUPABASE_ACCESS_TOKEN');
  if (!url && !token) return null;

  // Production's pooler requires SSL, verified against the pinned CA (tls.js); a local Postgres (the checks) has none.
  const ssl = url ? dbTls(url) : false;
  const opts = { connectionString: url, idleTimeoutMillis: 30000, ssl, types, application_name: 'cvl-workbench' };
  const pool = url ? connections({ ...opts, max: PARALLEL }) : null;
  // Cancels go on a connection of their own, so a cancel never waits behind the reads it is meant to stop.
  const stopper = url ? connections({ ...opts, max: 1 }) : null;
  for (const p of [pool, stopper]) p?.on('error', () => {}); // an idle connection the server closed: the next read opens a new one

  // A read nobody wants any more is stopped on the database, not just ignored here.
  async function viaLogin(text, signal, again = true) {
    const started = performance.now();
    let client = null, cancelled = false;
    const stop = async () => {
      cancelled = true;
      if (client?.wbPid) await stopper.query('select pg_cancel_backend($1)', [client.wbPid]).catch(() => {});
    };
    try {
      client = await pool.connect();
      client.wbPid ??= (await client.query('select pg_backend_pid() as p')).rows[0].p;
      if (signal?.aborted) throw aborted();
      signal?.addEventListener('abort', stop, { once: true });
      const r = await client.query(text);
      return { rows: r.rows, ms: Math.round(performance.now() - started) };
    } catch (e) {
      if (cancelled || signal?.aborted) throw aborted();
      // The pooler keeps an old password until a login fails, then fetches the new one: one more try.
      if (again && e.code === '28P01') return viaLogin(text, signal, false);
      // The login stops a read at 60 s. The same heavy statement is not run again on the API (CVL-1007, Orch 26 Nov).
      if (e.code === '57014' && /statement timeout/.test(e.message)) throw tooLong(60);
      throw new Error(`The database refused the read: ${String(e.message).slice(0, 200)}`);
    } finally {
      signal?.removeEventListener('abort', stop);
      client?.release();
    }
  }

  async function run(sql, signal) {
    const text = single(sql);
    try {
      return await (pool ? viaLogin(text, signal) : viaApi(text, signal));
    } catch (e) {
      // CVL-994 A8: a read that ran out of time names its exact SQL (a hash, never the text: it holds a site's id), in the
      // log and on the error, so a slow read can be found again and its plan read.
      if (e.code === 504) { e.sql = sqlHash(text); console.error(`db: a read stopped at the database's time limit; sql ${e.sql}`); }
      throw e;
    }
  }

  async function viaApi(text, signal) {
    const started = performance.now();
    let res, body;
    try {
      res = await fetch(`${api || 'https://api.supabase.com'}/v1/projects/${REF}/database/query`, {
        method: 'POST', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]) : AbortSignal.timeout(LIMIT_MS),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: text, read_only: true }),
      });
      body = await res.text();
    } catch (e) {
      throw e.name === 'TimeoutError' ? tooLong(LIMIT_MS / 1000) : e;
    }
    if (!res.ok) throw new Error(`The database refused the read (${res.status}): ${body.slice(0, 200)}`);
    return { rows: JSON.parse(body), ms: Math.round(performance.now() - started) };
  }

  // At most PARALLEL reads at once. 22 Nov: 240 connection slots, 36 in use, 2 active, so 4 is under 2% of the pool.
  let busy = 0;
  const waiting = [];
  const next = () => { if (busy < PARALLEL && waiting.length) { busy++; const go = waiting.shift(); go().finally(() => { busy--; next(); }); } };
  /** `signal` (optional) withdraws the read: still waiting, it never starts; running, it is cancelled on the database. */
  const query = (sql, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const go = () => run(sql, signal).then(resolve, reject);
    waiting.push(go);
    signal?.addEventListener('abort', () => { const i = waiting.indexOf(go); if (i >= 0) { waiting.splice(i, 1); reject(aborted()); } }, { once: true });
    next();
  });
  return { via: pool ? 'login' : 'api', end: () => Promise.all([pool?.end(), stopper?.end()]), query };
}
