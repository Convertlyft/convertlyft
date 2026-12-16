// CVL-994 B6: the edits store (edits.mjs), without a database. A stand-in login records every call. Checked:
// - who may apply (the data_edit allow-list of signed-in addresses; nobody when it is empty, never a service token);
// - a preview's exact count comes from the database's own dry run, and the edit is applied with that count, the
//   approver and the preview's sentence, from the same preview only, once, within 15 minutes;
// - the database's refusals come back in words (no "wb_edit:" prefix), with a code the screen can show;
// - without the editor login nothing is applied, and it says why.
// Run: node check-edits.mjs
import assert from 'node:assert/strict';
import { createEdits } from './edits.mjs';

const WS = '00000000-0000-4000-8000-0000000000e6', OTHER = '00000000-0000-4000-8000-0000000000e7';
const EDIT = '35ccda50-0dc5-4d4a-8d1f-ecefe8513021';
const FROM = Date.parse('2026-11-01T00:00:00Z'), TO = Date.parse('2026-11-15T00:00:00Z');
const calls = [];
let answer = () => ({ visits: 42, dry: true });
const pool = () => ({ on() {}, query: async (sql, params) => { calls.push({ sql, params }); const r = answer(sql, params); if (r instanceof Error) throw r; return { rows: [{ r }] }; } });
let clock = Date.parse('2026-11-20T10:00:00Z');
const edits = createEdits({ url: 'postgres://check', allow: ' Owner@Example.com ,second@example.com', pool, now: () => clock });

// Who may apply.
assert.equal(edits.ready, true);
assert.equal(edits.can('owner@example.com'), true);
assert.equal(edits.can('OWNER@example.com'), true);
assert.equal(edits.can('second@example.com'), true);
assert.equal(edits.can('someone@example.com'), false);
assert.equal(edits.can('service'), false);
assert.equal(edits.can(null), false);
assert.equal(createEdits({ url: 'postgres://check', allow: '', pool }).can('owner@example.com'), false);

// A preview's count is the database's dry run.
const spec = { source: 'fb', to: 'paid_social' };
assert.equal(await edits.dry('retag', WS, spec, FROM, TO), 42);
assert.match(calls[0].sql, /operator\.wb_edit_apply\(\$1, \$2::uuid, \$3::jsonb, \$4::timestamptz, \$5::timestamptz, \$6, \$7, \$8\)/);
assert.deepEqual(calls[0].params, ['retag', WS, JSON.stringify(spec), new Date(FROM).toISOString(), new Date(TO).toISOString(), -1, 'preview', 'preview']);

// Remembered for 15 minutes, per site.
const id = edits.remember({ kind: 'retag', ws: WS, site: 'shop', spec, from: FROM, to: TO, n: 42, sentence: 'Retag to "paid_social": visits where utm_source is "fb".' });
assert.match(id, /^[0-9a-f]{12}$/);
assert.deepEqual(edits.pending(WS).map((p) => [p.id, p.n, p.sentence, p.site]), [[id, 42, 'Retag to "paid_social": visits where utm_source is "fb".', 'shop']]);
assert.deepEqual(edits.pending(OTHER), []);

// Applied with that count, that approver and that sentence; once.
calls.length = 0;
answer = () => ({ edit_id: EDIT, visits: 42, events: 90, days: 3 });
const done = await edits.apply(id, 'owner@example.com');
assert.deepEqual(done, { edit_id: EDIT, visits: 42, events: 90, days: 3, sentence: 'Retag to "paid_social": visits where utm_source is "fb".', site: 'shop' });
assert.deepEqual(calls[0].params, ['retag', WS, JSON.stringify(spec), new Date(FROM).toISOString(), new Date(TO).toISOString(), 42, 'owner@example.com',
  'Retag to "paid_social": visits where utm_source is "fb".']);
await assert.rejects(edits.apply(id, 'owner@example.com'), (e) => e.code === 404 && /preview again/i.test(e.message));
assert.deepEqual(edits.pending(WS), []);

// Only an allowed address applies; a preview older than 15 minutes is gone.
const id2 = edits.remember({ kind: 'bot', ws: WS, site: 'shop', spec: { source: 'x' }, from: FROM, to: TO, n: 3, sentence: 'Mark as bots.' });
await assert.rejects(edits.apply(id2, 'someone@example.com'), (e) => e.code === 403 && /data_edit/.test(e.message));
clock += 15 * 60_000 + 1;
await assert.rejects(edits.apply(id2, 'owner@example.com'), (e) => e.code === 404);
assert.deepEqual(edits.pending(WS), []);

// The database's refusal, in words.
const id3 = edits.remember({ kind: 'bot', ws: WS, site: 'shop', spec: { source: 'x' }, from: FROM, to: TO, n: 3, sentence: 'Mark as bots.' });
answer = () => Object.assign(new Error('wb_edit: the owner approved 3 visits; 4 now match. Preview again.'), { code: '40001' });
await assert.rejects(edits.apply(id3, 'owner@example.com'), (e) => e.code === 409 && e.message === 'The owner approved 3 visits; 4 now match. Preview again.');
answer = () => Object.assign(new Error('wb_edit: an edit covers 28 days at most'), { code: '22023' });
await assert.rejects(edits.dry('bot', WS, { source: 'x' }, FROM, TO), (e) => e.code === 422 && e.message === 'An edit covers 28 days at most.');
answer = () => Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
await assert.rejects(edits.dry('bot', WS, { source: 'x' }, FROM, TO), (e) => e.code === 502 && !/password|postgres:\/\//.test(e.message));
// Any other database error (a grant, a column, a constraint) reaches the screen as the one generic sentence, never its text.
const GENERIC = 'The database did not take the edit. Nothing was changed. Try again, or tell the operator.';
for (const [message, code] of [['permission denied for table sessions', '42501'], ['column "entry_channel" of relation "sessions" does not exist', '42703'], ['connection refused', 'ECONNREFUSED']]) {
  answer = () => Object.assign(new Error(message), { code });
  await assert.rejects(edits.apply(edits.remember({ kind: 'bot', ws: WS, site: 'shop', spec: { source: 'x' }, from: FROM, to: TO, n: 3, sentence: 'x' }), 'owner@example.com'),
    (e) => e.code === 502 && e.message === GENERIC, message);
}

// Undo: an edit id, an allowed address.
calls.length = 0;
answer = () => ({ edit_id: EDIT, restored: 40, skipped: 2, events: 88 });
assert.deepEqual(await edits.undo(EDIT, 'owner@example.com'), { edit_id: EDIT, restored: 40, skipped: 2, events: 88 });
assert.match(calls[0].sql, /operator\.wb_edit_undo\(\$1::uuid, \$2\)/);
assert.deepEqual(calls[0].params, [EDIT, 'owner@example.com']);
await assert.rejects(edits.undo('not-an-id', 'owner@example.com'), (e) => e.code === 400);
await assert.rejects(edits.undo(EDIT, 'someone@example.com'), (e) => e.code === 403);

// Without the editor login: nothing applies, and it says why.
const none = createEdits({ url: '', allow: 'owner@example.com' });
assert.equal(none.ready, false);
await assert.rejects(none.dry('bot', WS, { source: 'x' }, FROM, TO), (e) => e.code === 503 && /WORKBENCH_EDITOR_DB_URL/.test(e.message));

// check-edits-0615.sql is a byte copy of convertlyft's supabase/migrations/0615_workbench_edits.sql (check-edits-pg.mjs runs
// it). A change to 0615 must be copied here and this value re-recorded, or the Postgres check tests an old function.
{
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  assert.equal(createHash('sha256').update(readFileSync(new URL('./check-edits-0615.sql', import.meta.url))).digest('hex'),
    '71ca9764b649b8cfa8c26658ca63b162ae8bda5f021d1028772974e3c67ebed1', 'check-edits-0615.sql is not the recorded copy of 0615: re-copy it from convertlyft and re-record');
}

console.log('check-edits: ok');

