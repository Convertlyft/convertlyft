// CVL-994 A9: hygiene (audit 30 Nov, item 10).
//   1. Database TLS is verified: every connection that leaves this machine checks the certificate against the pinned
//      Supabase 2021 root CA and the host name (libpq's verify-full), as the spider already does on the same pooler.
//      A URL that could weaken it (?sslmode=, ?ssl=, ?host= …) is refused, never quietly accepted.
//   2. Ask's transcripts are kept for a set number of days: the locked Claude's own settings say so, every start.
// No connection is opened here: the pools are stand-ins.
// Run: node check-hygiene.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CA_PATH, dbTls } from './tls.js';
import { ASK_KEEP_DAYS, keepTranscripts } from './ask.mjs';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const POOLER = 'postgresql://workbench_reader.abcdefghijklmnopqrst:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres';

await ok('the pinned CA is the Supabase 2021 root the spider pins', () => {
  assert.equal(createHash('sha256').update(readFileSync(CA_PATH)).digest('hex'), '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7');
});

await ok('a remote database is verified: the CA and the host name', () => {
  const t = dbTls(POOLER);
  assert.equal(t.rejectUnauthorized, true);
  assert.equal(t.servername, 'aws-0-eu-central-1.pooler.supabase.com');
  assert.match(t.ca, /^-----BEGIN CERTIFICATE-----/);
  for (const local of ['postgres://u:p@localhost:5432/x', 'postgres://u:p@127.0.0.1/x']) assert.equal(dbTls(local), false, local);
});

await ok('a URL that could weaken the check is refused', () => {
  for (const q of ['sslmode=require', 'sslmode=no-verify', 'ssl=false', 'host=evil.example', 'sslrootcert=system', 'options=x']) {
    assert.throws(() => dbTls(`${POOLER}?${q}`), /refuses a database address with \?/, q);
  }
  assert.throws(() => dbTls('postgres://u:p@localhost/x?host=evil.example'), /refuses/, 'loopback too: ?host= could send it anywhere');
});

await ok('the reader and the notebook connect with it', async () => {
  const seen = [];
  process.env.WORKBENCH_READER_DB_URL = POOLER;
  const { createDb } = await import('./db.js');
  createDb({ via: 'login', pool: (o) => { seen.push(o.ssl); return { on() {}, query: async () => ({ rows: [] }), end: async () => {} }; } });
  assert.ok(seen.length >= 1 && seen.every((s) => s.rejectUnauthorized === true && s.servername === 'aws-0-eu-central-1.pooler.supabase.com'), 'the reader');
  const notes = readFileSync(new URL('./notes.mjs', import.meta.url), 'utf8');
  assert.match(notes, /ssl: dbTls\(url\)/, 'the notebook');
  assert.doesNotMatch(notes + readFileSync(new URL('./db.js', import.meta.url), 'utf8'), /rejectUnauthorized: false/);
});

await ok(`Ask keeps its transcripts ${ASK_KEEP_DAYS} days, set on every start without losing other settings`, () => {
  const home = mkdtempSync(join(tmpdir(), 'wb-ask-home-'));
  try {
    keepTranscripts({ home, uid: process.getuid(), gid: process.getgid() });
    const file = join(home, '.claude', 'settings.json');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { cleanupPeriodDays: ASK_KEEP_DAYS });
    writeFileSync(file, JSON.stringify({ theme: 'light', cleanupPeriodDays: 999 }));
    keepTranscripts({ home, uid: process.getuid(), gid: process.getgid() });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { theme: 'light', cleanupPeriodDays: ASK_KEEP_DAYS });
    writeFileSync(file, 'not json');
    keepTranscripts({ home, uid: process.getuid(), gid: process.getgid() });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { cleanupPeriodDays: ASK_KEEP_DAYS }, 'a damaged file is replaced');
  } finally { rmSync(home, { recursive: true, force: true }); }
  assert.ok(ASK_KEEP_DAYS >= 1 && ASK_KEEP_DAYS <= 30);
  assert.match(readFileSync(new URL('./ask.mjs', import.meta.url), 'utf8'), /keepTranscripts\(a\);\n\s*return a;/, 'every start of the locked Claude');
});

console.log(`check-hygiene: ${passed} checks passed`);
