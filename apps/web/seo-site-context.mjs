// THE SITE'S CONTEXT (SEO wave 3, unit D; migration 0228) — `/seo/context`.
//
//   GET  /seo/context?ws=<id>              -> { context, updatedAt }   (every field '' until saved)
//   POST /seo/context?ws=<id> {<field>...} -> { context, updatedAt }   (the whole set; a missing field saves as '')
//
// What the owner writes about the site, one row per workspace. The fields and
// their limit are the screen's own (src/dashboard/seo/site-context.js).
// Nothing here fills a field in: an unsaved workspace reads as empty fields.
//
// WHO. Any member reads it — the drafts they ask for read it too. Writing it
// takes the right the room's other free actions take (`experiments`,
// seo-server.mjs handleAction), so a seat that cannot change the room's setup
// cannot change what the drafts are told about the site.

import { readJsonBody } from './seo-guards.mjs';
import { CONTEXT_FIELDS, contextProblem, emptyContext } from './src/dashboard/seo/site-context.js';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = CONTEXT_FIELDS.map((f) => f.key);

const READ_SQL = `select ${KEYS.join(', ')}, updated_at from seo_site_context where workspace_id = $1`;
const SAVE_SQL = `
  insert into seo_site_context (workspace_id, ${KEYS.join(', ')}, updated_at)
  values ($1, ${KEYS.map((_, i) => `$${i + 2}`).join(', ')}, now())
  on conflict (workspace_id) do update set ${KEYS.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = now()
  returning ${KEYS.join(', ')}, updated_at`;

const iso = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(v).toISOString());

const answerOf = (row) => ({
  context: row ? Object.fromEntries(KEYS.map((k) => [k, row[k] ?? ''])) : emptyContext(),
  updatedAt: iso(row?.updated_at ?? null),
});

/** deps: { pool, requireRole } — the server's own pool and role gate. */
export function createContextRoutes({ pool, requireRole }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  return async function handleContext(req, res, ws) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    const authz = await requireRole(req, ws, req.method === 'GET' ? 'member' : 'experiments');
    if (!authz.ok) return json(res, authz.status, { error: authz.error });
    if (req.method === 'GET') {
      const { rows } = await pool.query(READ_SQL, [ws]);
      return json(res, 200, answerOf(rows[0]));
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { error: 'bad_body' });
    }
    const problem = contextProblem(body);
    if (problem) return json(res, 400, { error: 'bad_context', reason: problem });
    const values = KEYS.map((k) => (typeof body?.[k] === 'string' ? body[k].trim() : ''));
    const { rows } = await pool.query(SAVE_SQL, [ws, ...values]);
    return json(res, 200, answerOf(rows[0]));
  };
}
