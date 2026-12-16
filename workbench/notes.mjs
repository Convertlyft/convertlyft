// The notebook: saved analyses, funnels and notes, shared by the screen and the
// terminal. Kept in the production database (operator.workbench_notes, written
// by the narrow workbench_writer login) so it is there from anywhere. Until that
// login exists the notebook lives in memory, is lost on restart, and says so.
// Both stores keep the same rules: the same checks at the door, ids are UUIDs,
// lists are newest first and at most 500 long.
//
// A saved analysis is filled in here, not by whoever saves it: the client sends
// the question, and `fill` (the Answer module, through serve.mjs) gives its site,
// its fixed dates and its headline totals. So a saved link pins the days it saw.
//
// The table this expects:
//   create table operator.workbench_notes (
//     id uuid primary key default gen_random_uuid(),
//     kind text not null check (kind in ('analysis', 'funnel', 'note')), title text not null,
//     question text, site_id uuid, from_date date, to_date date, body text,
//     status text not null default 'open' check (status in ('open', 'done', 'acted')), next_step text,
//     steps jsonb, totals jsonb, created_by text not null default 'owner' check (created_by in ('owner', 'claude')),
//     created_at timestamptz not null default now(), updated_at timestamptz not null default now());
import pg from 'pg';
import { dbTls } from './tls.js';
import { parseSteps, stepText } from './funnel.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const KINDS = ['analysis', 'funnel', 'note'], STATUSES = ['open', 'done', 'acted'], BY = ['owner', 'claude'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLS = ['kind', 'title', 'question', 'site_id', 'from_date', 'to_date', 'body', 'status', 'next_step', 'steps', 'totals', 'created_by'];
const FILLED = ['site_id', 'from_date', 'to_date', 'totals']; // written by the notebook itself, never sent in
const CLIENT = COLS.filter((k) => !FILLED.includes(k));
const LIMIT = 500;

function readUrl() {
  if (process.env.WORKBENCH_WRITER_DB_URL != null) return process.env.WORKBENCH_WRITER_DB_URL;
  try { return (readFileSync(join(homedir(), '.ai_credentials.env'), 'utf8').match(/^WORKBENCH_WRITER_DB_URL=(.*)$/m) || [])[1]; } catch { return null; }
}

const bad = (message) => Object.assign(new Error(message), { code: 400 });
const text = (v, max, name) => { if (v == null || v === '') return null; if (typeof v !== 'string' || v.length > max) throw bad(`${name} must be text of at most ${max} characters.`); return v; };

/** Checks every field that came from outside. `fresh` means a new note: kind and title are then required. `cols` are the fields allowed in. */
export function clean(input, fresh, cols = CLIENT) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Send the note as an object.');
  for (const k of Object.keys(input)) if (!cols.includes(k) && k !== 'id') throw bad(FILLED.includes(k) ? `${k} is filled in from the question, not sent.` : `Unknown field "${k}".`);
  if (fresh || 'kind' in input) { if (!KINDS.includes(input.kind)) throw bad(`kind is one of ${KINDS.join(', ')}.`); out.kind = input.kind; }
  if (fresh || 'title' in input) { out.title = text(input.title, 200, 'title'); if (!out.title) throw bad('A note needs a title.'); }
  if ('question' in input) { out.question = text(input.question, 4000, 'question'); if (out.question && !out.question.startsWith('#/workbench')) throw bad('question is a workbench address (#/workbench…).'); }
  if ('site_id' in input) { if (input.site_id != null && !UUID.test(input.site_id)) throw bad('site_id is a site id.'); out.site_id = input.site_id ?? null; }
  for (const k of ['from_date', 'to_date']) if (k in input) { if (input[k] != null && !DAY.test(input[k])) throw bad(`${k} is YYYY-MM-DD.`); out[k] = input[k] ?? null; }
  if ('body' in input) out.body = text(input.body, 20000, 'body');
  if ('next_step' in input) out.next_step = text(input.next_step, 2000, 'next_step');
  if (fresh || 'status' in input) { out.status = input.status ?? 'open'; if (!STATUSES.includes(out.status)) throw bad(`status is one of ${STATUSES.join(', ')}.`); }
  if (fresh || 'created_by' in input) { out.created_by = input.created_by ?? 'owner'; if (!BY.includes(out.created_by)) throw bad('created_by is owner or claude.'); }
  if ('steps' in input) { const s = input.steps; if (s != null && (!Array.isArray(s) || s.length > 20 || s.some((x) => typeof x !== 'string' || x.length > 300))) throw bad('steps is a list of up to 20 short texts.'); out.steps = s ?? null; }
  if ('totals' in input) {
    const t = input.totals; // headline figures only: never rows, never visitor ids
    if (t != null && (typeof t !== 'object' || Object.keys(t).some((k) => !['users', 'visits', 'converted', 'rate'].includes(k) || (t[k] != null && typeof t[k] !== 'number')))) throw bad('totals holds only users, visits, converted and rate, as numbers.');
    out.totals = t ?? null;
  }
  return out;
}

// A note as both stores return it: dates as YYYY-MM-DD, moments as ISO text.
const row = (r) => r && { ...r, created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString() };

export function createNotes(url = readUrl(), { fill = null } = {}) {
  /** A new note, checked, and for an analysis filled in from its question. */
  async function prepare(input) {
    const c = clean(input, true);
    if (c.kind === 'funnel') c.steps = parseSteps(c.steps).map(stepText); // a saved funnel's steps are real steps
    if (c.kind === 'analysis') {
      if (!c.question) throw bad('An analysis needs its question (#/workbench…).');
      if (!fill) throw bad('This notebook cannot read questions, so it cannot save an analysis.');
      Object.assign(c, clean(await fill(c.question), false, ['question', ...FILLED]));
    }
    return c;
  }
  const json = (c, k) => ((k === 'steps' || k === 'totals') && c[k] ? JSON.stringify(c[k]) : c[k]);

  if (!url) {
    const notes = []; // ponytail: memory until the database login exists
    return {
      store: 'memory',
      list: async () => [...notes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, LIMIT).map((n) => ({ ...n })),
      async add(input) {
        const c = await prepare(input), at = new Date().toISOString();
        const n = { id: randomUUID(), ...Object.fromEntries(COLS.map((k) => [k, null])), ...c, created_at: at, updated_at: at };
        notes.push(n);
        return { ...n };
      },
      async change(id, input) {
        if (!UUID.test(id)) return null;
        const n = notes.find((x) => x.id === id);
        if (!n) return null;
        const c = clean(input, false);
        if (Object.keys(c).length) Object.assign(n, c, { updated_at: new Date().toISOString() });
        return { ...n };
      },
      async remove(id) {
        const i = UUID.test(id) ? notes.findIndex((x) => x.id === id) : -1;
        return i < 0 ? false : (notes.splice(i, 1), true);
      },
      end: async () => {},
    };
  }
  // Dates stay as the text they were saved as, as in the memory store.
  const types = { getTypeParser: (oid, format) => (oid === 1082 ? (v) => v : pg.types.getTypeParser(oid, format)) };
  // Production's pooler requires SSL, verified against the pinned CA (tls.js); a local Postgres (the checks) has none.
  const pool = new pg.Pool({ connectionString: url, max: 2, types, ssl: dbTls(url) });
  pool.on('error', () => {}); // an idle connection the server closed: the next call opens a new one
  const T = 'operator.workbench_notes';
  return {
    store: 'database',
    list: async () => (await pool.query(`select * from ${T} order by updated_at desc limit ${LIMIT}`)).rows.map(row),
    async add(input) {
      const c = await prepare(input), keys = Object.keys(c);
      return row((await pool.query(`insert into ${T} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, keys.map((k) => json(c, k)))).rows[0]);
    },
    async change(id, input) {
      if (!UUID.test(id)) return null;
      const c = clean(input, false), keys = Object.keys(c);
      if (!keys.length) return row((await pool.query(`select * from ${T} where id = $1`, [id])).rows[0]) || null;
      const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
      return row((await pool.query(`update ${T} set ${sets}, updated_at = now() where id = $1 returning *`, [id, ...keys.map((k) => json(c, k))])).rows[0]) || null;
    },
    /** Deletes one note for good; false when there is no such note. */
    remove: async (id) => UUID.test(id) && (await pool.query(`delete from ${T} where id = $1`, [id])).rowCount === 1,
    end: () => pool.end(),
  };
}
