// CVL-994 B6: approve-and-undo edits on past visits. The screen applies a preview the owner has seen, with the count the
// preview showed; the database does the rest (convertlyft migration 0615, operator.wb_edit_apply / wb_edit_undo).
//
// - The login: workbench_editor (WORKBENCH_EDITOR_DB_URL in the credentials file). It may only run those two functions.
//   Without it nothing is applied, and the screen says why.
// - Who may apply or undo: the data_edit right, an allow-list of signed-in (Cloudflare Access) addresses in WB_DATA_EDIT.
//   A request from this machine (the terminal, Ask) is not signed in, so it can preview but never apply.
// - A preview's count is the function's own dry run, so the number approved is the number the edit takes; the edit is
//   applied from that preview only, once, within 15 minutes, and refused if the count moved since.
// Credentials are read from the credentials file and are never logged, printed or sent to the screen.
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { dbTls } from './tls.js';

const TTL = 15 * 60_000, KEEP = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APPLY = 'select operator.wb_edit_apply($1, $2::uuid, $3::jsonb, $4::timestamptz, $5::timestamptz, $6, $7, $8) as r';
const UNDO = 'select operator.wb_edit_undo($1::uuid, $2) as r';
const oops = (code, message) => Object.assign(new Error(message), { code });

function readUrl() {
  if (process.env.WORKBENCH_EDITOR_DB_URL != null) return process.env.WORKBENCH_EDITOR_DB_URL;
  try { return (readFileSync(join(homedir(), '.ai_credentials.env'), 'utf8').match(/^WORKBENCH_EDITOR_DB_URL=(.*)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, '') || ''; } catch { return ''; }
}

/** The database's refusal (raised as "wb_edit: …") in words, with a code the screen shows; anything else without detail. */
function said(e) {
  const m = /^wb_edit: (.*)$/s.exec(String(e?.message || ''));
  if (!m) return oops(502, 'The database did not take the edit. Nothing was changed. Try again, or tell the operator.');
  const words = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  return oops(e.code === '40001' ? 409 : 422, /[.!?]$/.test(words) ? words : `${words}.`);
}

export function createEdits({ url = readUrl(), allow = process.env.WB_DATA_EDIT || '', pool: connections = (o) => new pg.Pool(o), now = Date.now } = {}) {
  const allowed = new Set(String(allow).split(',').map((a) => a.trim().toLowerCase()).filter((a) => a.includes('@')));
  const pool = url ? connections({ connectionString: url, max: 1, idleTimeoutMillis: 30000, ssl: dbTls(url), application_name: 'cvl-workbench-editor' }) : null;
  pool?.on('error', () => {}); // an idle connection the server closed: the next call opens a new one
  const kept = new Map(); // preview id → { kind, ws, site, spec, from, to, n, sentence, at }

  const can = (who) => typeof who === 'string' && allowed.has(who.trim().toLowerCase());
  async function call(sql, params) {
    if (!pool) throw oops(503, 'Applying edits needs the editor login on this machine (WORKBENCH_EDITOR_DB_URL). Nothing was changed.');
    try { return (await pool.query(sql, params)).rows[0].r; } catch (e) { throw said(e); }
  }
  const args = (p, expected, by, sentence) => [p.kind, p.ws, JSON.stringify(p.spec), new Date(p.from).toISOString(), new Date(p.to).toISOString(), expected, by, sentence];
  const fresh = () => { for (const [id, p] of kept) if (now() - p.at > TTL) kept.delete(id); };

  return {
    ready: !!pool,
    can,
    /** The exact number of visits this edit would take; nothing is written. */
    async dry(kind, ws, spec, from, to) { return (await call(APPLY, args({ kind, ws, spec, from, to }, -1, 'preview', 'preview'))).visits; },
    /** A preview the owner may apply (from the screen) within 15 minutes. */
    remember(p) {
      fresh();
      const id = randomBytes(6).toString('hex');
      kept.set(id, { ...p, at: now() });
      while (kept.size > KEEP) kept.delete(kept.keys().next().value);
      return id;
    },
    pending(ws) { fresh(); return [...kept].filter(([, p]) => p.ws === ws).reverse().map(([id, p]) => ({ id, kind: p.kind, n: p.n, sentence: p.sentence, site: p.site, from: p.from, to: p.to, at: p.at })); },
    async apply(id, who) {
      if (!can(who)) throw oops(403, 'Applying an edit needs the data_edit right: sign in on the public address with an allowed address.');
      fresh();
      const p = kept.get(String(id));
      if (!p) throw oops(404, 'That preview is gone (they last 15 minutes, and apply once). Preview again.');
      kept.delete(String(id));
      const r = await call(APPLY, args(p, p.n, who, p.sentence));
      return { edit_id: r.edit_id, visits: r.visits, events: r.events, days: r.days, sentence: p.sentence, site: p.site };
    },
    async undo(editId, who) {
      if (!UUID.test(String(editId))) throw oops(400, 'Say which edit: its id.');
      if (!can(who)) throw oops(403, 'Undoing an edit needs the data_edit right: sign in on the public address with an allowed address.');
      return call(UNDO, [editId, who]);
    },
  };
}
