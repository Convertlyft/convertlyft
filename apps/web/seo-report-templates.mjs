// REPORT TEMPLATES (SEO wave 3, unit D; migration 0228) — `/seo/report-templates`.
//
//   GET  /seo/report-templates?ws=<id>                                 -> { templates }
//   POST /seo/report-templates?ws=<id> {action:'save', id?, name, sections} -> the template
//   POST /seo/report-templates?ws=<id> {action:'delete', id}               -> { deleted: true }
//
// A template is a name and some of a shared report's three sections (score,
// findings, not-assessed: seo-share-report.mjs REPORT_SECTIONS). The owner
// picks one when making a share link, and the link copies its sections
// (seo-share.mjs), so editing or deleting a template never changes a link
// already sent.
//
// THE OWNER'S, LIKE THE LINKS THEY SHAPE. Every call passes the role gate at
// `owner` before the body is read, as /seo/shares does: a template decides
// what of this workspace leaves it, so it is the same decision. The
// workspace is in every statement's WHERE.
//
// BOUNDED. A workspace keeps at most TEMPLATE_LIMIT templates, and the list
// reads at most that many, by name: a handful of named shapes, not a store.

import { readJsonBody } from './seo-guards.mjs';
import { REPORT_SECTIONS } from './seo-share-report.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How many templates one workspace may keep. */
export const TEMPLATE_LIMIT = 20;

/** The column's limit (0228 seo_report_templates_name_check). */
export const TEMPLATE_NAME_MAX = 80;

const LIST_SQL = `
  select id, name, sections, updated_at from seo_report_templates
   where workspace_id = $1 order by lower(name), id limit ${TEMPLATE_LIMIT}`;

const iso = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(v).toISOString());

const templateOf = (row) => ({
  id: row.id,
  name: row.name,
  sections: REPORT_SECTIONS.filter((key) => (row.sections ?? []).includes(key)),
  updatedAt: iso(row.updated_at),
});

/** Why a name and a set of sections cannot be saved, in a sentence, or null. */
export function templateProblem(name, sections) {
  if (typeof name !== 'string' || name.trim() === '') return 'Give the template a name.';
  if (name.trim().length > TEMPLATE_NAME_MAX) return `Keep the name to ${TEMPLATE_NAME_MAX} characters.`;
  if (!Array.isArray(sections) || sections.length === 0) return 'Pick at least one section for the report.';
  if (sections.some((key) => !REPORT_SECTIONS.includes(key))) {
    return 'A report has three sections: the score, what the crawl found, and the checks it could not run.';
  }
  return null;
}

/** deps: { pool, requireRole } — the server's own pool and role gate. */
export function createTemplateRoutes({ pool, requireRole }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  async function save(ws, body) {
    const problem = templateProblem(body?.name, body?.sections);
    if (problem) return [400, { error: 'bad_template', reason: problem }];
    const name = body.name.trim();
    const sections = REPORT_SECTIONS.filter((key) => body.sections.includes(key));
    const editing = body?.id !== undefined && body?.id !== null;
    if (editing && !UUID_RE.test(String(body.id))) return [400, { error: 'bad_template' }];
    try {
      const { rows } = editing
        ? await pool.query(
          `update seo_report_templates set name = $3, sections = $4::text[], updated_at = now()
            where id = $1 and workspace_id = $2 returning id, name, sections, updated_at`,
          [body.id, ws, name, sections],
        )
        // The cap is in the INSERT's own WHERE, so two saves at once cannot both pass it.
        : await pool.query(
          `insert into seo_report_templates (workspace_id, name, sections)
           select $1, $2, $3::text[]
            where (select count(*) from seo_report_templates where workspace_id = $1) < ${TEMPLATE_LIMIT}
           returning id, name, sections, updated_at`,
          [ws, name, sections],
        );
      if (rows[0]) return [200, templateOf(rows[0])];
      return editing
        ? [404, { error: 'no_such_template', reason: 'That template is no longer there. Nothing was changed.' }]
        : [409, { error: 'too_many', reason: `A workspace keeps up to ${TEMPLATE_LIMIT} templates. Delete one first.` }];
    } catch (error) {
      // 23505: the (workspace, name) key.
      if (error?.code === '23505' || /seo_report_templates_ws_name_key/.test(String(error?.message))) {
        return [409, { error: 'name_taken', reason: 'A template with that name already exists. Choose another name.' }];
      }
      throw error;
    }
  }

  async function remove(ws, id) {
    if (!UUID_RE.test(String(id ?? ''))) return [400, { error: 'bad_template' }];
    const { rows } = await pool.query(
      'delete from seo_report_templates where id = $1 and workspace_id = $2 returning id', [id, ws],
    );
    return rows[0] ? [200, { deleted: true }] : [404, { error: 'no_such_template' }];
  }

  return async function handleTemplates(req, res, ws) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    // SEO room rebuild, story 61: any seat reads the templates (no 403 on the
    // Reports screen); only the owner may save or delete one.
    const authz = await requireRole(req, ws, req.method === 'GET' ? 'member' : 'owner');
    if (!authz.ok) return json(res, authz.status, { error: authz.error });
    if (req.method === 'GET') {
      const { rows } = await pool.query(LIST_SQL, [ws]);
      return json(res, 200, { templates: rows.map(templateOf), canManage: authz.role === 'owner' });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { error: 'bad_body' });
    }
    const [status, answer] = body?.action === 'save'
      ? await save(ws, body)
      : body?.action === 'delete'
        ? await remove(ws, body.id)
        : [400, { error: 'unknown_action' }];
    return json(res, status, answer);
  };
}
