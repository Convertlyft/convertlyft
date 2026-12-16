/**
 * THE PAGE TYPES ROOM'S WRITES (Page types epic, slices PT8 and PT9; cvl-pt-work ARCHITECTURE H0).
 *
 *   POST   /connect/page-types/set      {ws, paths (1–100), type}   the owner says what the pages are;
 *                                                                   answers `suggest` when one page's
 *                                                                   folder or template could follow (PT9)
 *   POST   /connect/page-types/undo     {ws, batch_id}              the Undo on every toast: a set, a rule
 *                                                                   applied, a rule removed
 *   GET    /connect/page-types/preview  ?ws&kind&pattern&type       Show me: what a rule would do (PT9)
 *   GET    /connect/page-types/rules    ?ws                         Settings → Page type rules (PT9)
 *   POST   /connect/page-types/rules    {ws, kind, pattern, type, include_future, example}   apply (PT9)
 *   DELETE /connect/page-types/rules    ?ws&id                      remove: its pages back to estimates (PT9)
 *   GET    /connect/page-types/suggestions        ?ws              the room's suggested folders (PT10)
 *   POST   /connect/page-types/suggestion-dismiss {ws, kind, pattern, type}   hide one for good (PT10)
 *   GET    /connect/page-types/site-type  ?ws                      your site's type (PT27), any member
 *   POST   /connect/page-types/site-type  {ws, type}               the owner's answer: Confirmed (PT27)
 *   POST   /connect/page-types/site-type-undo {ws}                 its Undo: exactly what it replaced, once (PT27)
 *   GET    /connect/page-types/custom   ?ws                        Settings → Your page types (PT24)
 *   POST   /connect/page-types/custom   {ws, name, parent}         add one under a built-in type (PT24)
 *   POST   /connect/page-types/custom   {ws, id, name}             rename it; its parent never changes (PT24)
 *   DELETE /connect/page-types/custom   ?ws&id                     retire: its pages back to the parent (PT24)
 *
 * PT24: /set and POST /rules also take custom_type_id, one of the site's own types; the page (or the
 * rule) is then that type's parent, which is what every reader that decides reads.
 *
 * The store half is packages/db/src/page-types/store.ts and owner-rules.ts; this file is the HTTP
 * door, validation and the role gate. Every write, and the preview, is the `tasks` right, the one the
 * Errors room's "whose code is this" answers take (ARCHITECTURE R13); the list of rules and the
 * suggestions are read by any member (Settings and the room show them read-only). The suggestions'
 * store half is packages/db/src/page-types/suggest-rules.ts; Apply is POST /rules, as any rule.
 * The owner's change is "you"; any other seat holding the right is "teammate", with their id, so the room can say who set it.
 *
 * A change that re-types a page a saved funnel's step matches leaves one notice per funnel in the
 * owner's bell (owner-rules.ts noticeFunnels) — never an edit of the funnel. Best-effort: the change
 * already happened, so a failed notice is logged, never the answer.
 *
 * Every path is two segments under /connect (staging/api/connect/[provider]/[action].mjs matches
 * exactly two). OWNED is checked before the body is read, so nothing else under the prefix is consumed.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import { pagePathKey } from '../../../packages/db/src/page-types/path-key.ts';
import { MAX_SET_PATHS, setPageTypes, undoBatch } from '../../../packages/db/src/page-types/store.ts';
import {
  applyRule, batchChanges, listRules, noticeFunnels, normaliseRule, previewRule, removeRule, suggestFor, validRule,
  type PageChange, type RuleInput,
} from '../../../packages/db/src/page-types/owner-rules.ts';
import { dismissSuggestion, suggestedRules } from '../../../packages/db/src/page-types/suggest-rules.ts';
import { PAGE_TYPES, type PageType } from '../../../packages/db/src/page-types/types.ts';
import { SITE_TYPES, readSiteType, setSiteType, undoSiteType, type SiteType } from '../../../packages/db/src/page-types/site-type.ts';
import {
  MAX_CUSTOM_NAME, MAX_CUSTOM_TYPES, addCustomType, listCustomTypes, notBackWords, renameCustomType, resolveCustomType, retireCustomType,
  type CustomType,
} from '../../../packages/db/src/page-types/custom-types.ts';
import { PAGE_VIEWS_CTES } from '../../web/page-types-sql.mjs';

export interface PageTypeRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const SET = '/connect/page-types/set';
const UNDO = '/connect/page-types/undo';
const PREVIEW = '/connect/page-types/preview';
const RULES = '/connect/page-types/rules';
const SUGGESTIONS = '/connect/page-types/suggestions';
const DISMISS = '/connect/page-types/suggestion-dismiss';
const SITE_TYPE = '/connect/page-types/site-type';
const SITE_TYPE_UNDO = '/connect/page-types/site-type-undo';
const CUSTOM = '/connect/page-types/custom';
const OWNED: ReadonlySet<string> = new Set([
  `POST ${SET}`, `POST ${UNDO}`, `GET ${PREVIEW}`, `GET ${RULES}`, `POST ${RULES}`, `DELETE ${RULES}`, `GET ${SUGGESTIONS}`, `POST ${DISMISS}`,
  `GET ${SITE_TYPE}`, `POST ${SITE_TYPE}`, `POST ${SITE_TYPE_UNDO}`,
  `GET ${CUSTOM}`, `POST ${CUSTOM}`, `DELETE ${CUSTOM}`,
]);
const NOT_YOURS = 'That page type is not one of this site’s. Reload and look again.';
const UNDER_PARENT = 'That page type sits under another built-in type.';

/** A type of the site's own, as the room and Settings read it (the person's id, as the team list has it). */
const customOut = (c: CustomType) => ({
  id: c.id, name: c.name, parent: c.parent, pages: c.pages, created_by: c.createdBy, created_by_user: c.createdByUser,
  created_label: c.createdLabel, created_at: c.createdAt,
});

/**
 * The type a body names: one of the 17 alone, or a site's own type (custom_type_id) whose parent it is
 * (`type` may then be left out). A string error is the 400's words.
 */
async function typeAndCustom(db: ReturnType<typeof asDbDriver>, ws: string, body: Record<string, unknown> | null):
  Promise<{ type: PageType | null; custom: string | null } | string> {
  const named = (PAGE_TYPES as readonly string[]).includes(body?.type as string) ? (body!.type as PageType) : null;
  const id = body?.custom_type_id;
  if (id === undefined || id === null || id === '') return { type: named, custom: null };
  const c = typeof id === 'string' && UUID_RE.test(id) ? await resolveCustomType(db, ws, id) : null;
  if (!c) return NOT_YOURS;
  if (body?.type !== undefined && body.type !== null && named !== c.parent) return UNDER_PARENT;
  return { type: c.parent, custom: c.id };
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The suggestions are kept 15 seconds per site, as apps/web/server.mjs keeps /page-types: the room reads
 * them on every visit, and they move only with a crawl or a write. Any write of this file for the site
 * clears its entry, so the owner who dismissed or applied reads straight back.
 */
const SUGGESTIONS_TTL_MS = 15_000;
const suggestionsCache = new Map<string, { at: number; body: unknown }>();
/** A path key is at most 1,024 characters (0311): a longer address is no page the store can hold. */
const MAX_KEY = 1024;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The paths of a set: 1 to 100 non-empty strings, each the address of a page the store can hold. */
function pathsOf(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_SET_PATHS) return null;
  if (!v.every((p) => typeof p === 'string' && p.trim() !== '' && p.length <= 4 * MAX_KEY && pagePathKey(p).length <= MAX_KEY)) return null;
  return v as string[];
}

/** A rule from a body or a query: a known kind and type, a folder "/x/" or a template id. */
function ruleOf(get: (k: string) => unknown): RuleInput | null {
  const example = get('example');
  const r = normaliseRule({
    kind: get('kind') as RuleInput['kind'],
    pattern: get('pattern') as string,
    type: get('type') as PageType,
    includeFuture: get('include_future') !== false && get('include_future') !== 'false',
    example: typeof example === 'string' && example !== '' ? pagePathKey(example) : null,
  });
  return validRule(r) ? r : null;
}

/** The funnel notices of a batch. Never fails the change that made them. */
async function notice(db: ReturnType<typeof asDbDriver>, ws: string, changes: readonly PageChange[], batchId: string, actorUserId: string): Promise<void> {
  try {
    await noticeFunnels(db, ws, changes, batchId, actorUserId);
  } catch (error) {
    console.error(`page types: the funnel notice for batch ${batchId} was not written`, error);
  }
}

export async function handlePageTypeRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: PageTypeRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (!OWNED.has(`${method} ${url.pathname}`)) return false;
  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  // Reading the list of rules, the suggestions, the site's type or your own types is any member's; everything else is the Tasks right.
  const authz = await deps.requireRole(req, ws, method === 'GET'
    && (url.pathname === RULES || url.pathname === SUGGESTIONS || url.pathname === SITE_TYPE || url.pathname === CUSTOM) ? 'member' : 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const db = asDbDriver(deps.store);
  if (method !== 'GET') suggestionsCache.delete(ws);
  const actor = { kind: authz.role === 'owner' ? 'you' as const : 'teammate' as const, userId: authz.account.userId };

  if (url.pathname === SITE_TYPE) {
    if (method === 'POST') {
      const type = (SITE_TYPES as readonly string[]).includes(body?.type as string) ? (body!.type as SiteType) : null;
      if (!type) { json(res, 400, { error: `one of the site types is required: ${SITE_TYPES.join(', ')}` }); return true; }
      const result = await setSiteType(db, ws, type, actor);
      json(res, 200, { changed: result.changed, undo: result.undo, siteType: await readSiteType(db, ws) });
      return true;
    }
    json(res, 200, { siteType: await readSiteType(db, ws) });
    return true;
  }

  if (url.pathname === SITE_TYPE_UNDO) {
    const result = await undoSiteType(db, ws);
    if (!result.restored) { json(res, 409, { error: 'Nothing to put back: the site type was not changed since.' }); return true; }
    json(res, 200, result);
    return true;
  }

  if (url.pathname === SET) {
    const paths = pathsOf(body?.paths);
    const named = await typeAndCustom(db, ws, body);
    if (typeof named === 'string') { json(res, 400, { error: named }); return true; }
    const { type, custom } = named;
    if (!paths || !type) { json(res, 400, { error: `between 1 and ${MAX_SET_PATHS} pages and one of the page types are required` }); return true; }
    const result = await setPageTypes(db, ws, { paths, type, actor, customTypeId: custom });
    let suggest = null;
    if (result.changed.length > 0) {
      await notice(db, ws, await batchChanges(db, ws, result.batchId), result.batchId, actor.userId);
      // One page changed: may its folder or template follow?
      if (result.changed.length === 1) suggest = await suggestFor(db, ws, result.changed[0]!, type);
      // [removed when published: a note that named a real site or a private business detail]
      if (suggest && custom) {
        const c = await resolveCustomType(db, ws, custom);
        suggest = c ? { ...suggest, customType: { id: c.id, name: c.name } } : null;
      }
    }
    json(res, 200, { batch_id: result.batchId, changed: result.changed, missing: result.missing, suggest });
    return true;
  }

  if (url.pathname === UNDO) {
    const batchId = typeof body?.batch_id === 'string' ? body.batch_id : '';
    if (!UUID_RE.test(batchId)) { json(res, 400, { error: 'a batch id is required' }); return true; }
    const result = await undoBatch(db, ws, batchId, actor);
    if (result.status === 'not_found') { json(res, 404, { error: 'Nothing to undo there. It may already be gone — reload and look again.' }); return true; }
    if (result.status === 'already_undone') { json(res, 409, { error: 'That change was already undone.' }); return true; }
    // Taking a change back re-types pages too: a saved funnel that uses one hears of it.
    await notice(db, ws, await batchChanges(db, ws, result.undoBatchId), result.undoBatchId, actor.userId);
    json(res, 200, {
      restored: result.restored, skipped: result.skipped, orphaned: result.orphaned,
      // PT24: the Undo of a retire says whether the type came back, and why not when it did not.
      ...(result.typeBack === undefined ? {} : { type_back: result.typeBack }),
      ...(result.typeBack === false && result.type ? { message: notBackWords(result.type, result.notBack) } : {}),
    });
    return true;
  }

  if (url.pathname === PREVIEW) {
    const q = Object.fromEntries(url.searchParams);
    const named = await typeAndCustom(db, ws, q);
    if (typeof named === 'string') { json(res, 400, { error: named }); return true; }
    const rule = ruleOf((k) => (k === 'type' ? named.type ?? q.type : q[k]));
    if (!rule) { json(res, 400, { error: 'a folder or template, and one of the page types, are required' }); return true; }
    json(res, 200, await previewRule(db, ws, { ...rule, customTypeId: named.custom }, { viewsCtes: PAGE_VIEWS_CTES }));
    return true;
  }

  if (url.pathname === SUGGESTIONS) {
    const hit = suggestionsCache.get(ws);
    if (hit && Date.now() - hit.at < SUGGESTIONS_TTL_MS) { json(res, 200, hit.body); return true; }
    const answer = { suggestions: await suggestedRules(db, ws, { viewsCtes: PAGE_VIEWS_CTES }) };
    suggestionsCache.set(ws, { at: Date.now(), body: answer });
    json(res, 200, answer);
    return true;
  }

  if (url.pathname === CUSTOM) {
    if (method === 'GET') {
      json(res, 200, { custom_types: (await listCustomTypes(db, ws)).map(customOut), max: MAX_CUSTOM_TYPES, max_name: MAX_CUSTOM_NAME });
      return true;
    }
    if (method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      const r = UUID_RE.test(id) ? await retireCustomType(db, ws, id, actor) : { status: 'not_found' as const };
      if (r.status === 'not_found') { json(res, 404, { error: 'That page type is already gone. Reload and look again.' }); return true; }
      await notice(db, ws, await batchChanges(db, ws, r.batchId), r.batchId, actor.userId);
      json(res, 200, { batch_id: r.batchId, reverted: r.reverted.length, parent: r.parent, name: r.name });
      return true;
    }
    if (typeof body?.id === 'string') {
      if (body.parent !== undefined) {
        json(res, 400, { error: 'A page type’s parent cannot change: retire it and add a new one.' });
        return true;
      }
      const r = await renameCustomType(db, ws, body.id, body.name);
      if (r.status === 'not_found') { json(res, 404, { error: 'That page type is already gone. Reload and look again.' }); return true; }
      if (r.status === 'refused') { json(res, r.reason === 'duplicate' ? 409 : 400, { error: r.message, reason: r.reason }); return true; }
      json(res, 200, { custom_type: customOut(r.type) });
      return true;
    }
    const r = await addCustomType(db, ws, { name: body?.name, parent: body?.parent }, actor);
    if (r.status === 'refused') {
      json(res, r.reason === 'duplicate' || r.reason === 'too_many' ? 409 : 400, { error: r.message, reason: r.reason });
      return true;
    }
    json(res, 200, { custom_type: customOut(r.type) });
    return true;
  }

  if (url.pathname === DISMISS) {
    const rule = ruleOf((k) => body?.[k]);
    if (!rule) { json(res, 400, { error: 'a folder or template, and one of the page types, are required' }); return true; }
    await dismissSuggestion(db, ws, rule);
    json(res, 200, { dismissed: true });
    return true;
  }

  // ── /connect/page-types/rules ──
  if (method === 'GET') {
    json(res, 200, { rules: await listRules(db, ws) });
    return true;
  }
  if (method === 'POST') {
    const named = await typeAndCustom(db, ws, body);
    if (typeof named === 'string') { json(res, 400, { error: named }); return true; }
    const rule = ruleOf((k) => (k === 'type' ? named.type ?? body?.type : body?.[k]));
    if (!rule) { json(res, 400, { error: 'a folder or template, and one of the page types, are required' }); return true; }
    const result = await applyRule(db, ws, { ...rule, customTypeId: named.custom }, actor);
    await notice(db, ws, result.changed, result.batchId, actor.userId);
    json(res, 200, {
      rule_id: result.ruleId, batch_id: result.batchId, matched: result.matched, changed: result.changed.map((c) => c.pathKey),
      // What each page was, so the room moves its counts at once (its read is cached for a few seconds).
      changes: result.changed.map((c) => ({ path: c.pathKey, from_status: c.fromStatus ?? null, from_type: c.fromType })),
    });
    return true;
  }
  const id = url.searchParams.get('id') ?? '';
  const removed = UUID_RE.test(id) ? await removeRule(db, ws, id, actor) : { status: 'not_found' as const };
  if (removed.status === 'not_found') { json(res, 404, { error: 'Your rule is already gone. Reload and look again.' }); return true; }
  await notice(db, ws, removed.changed, removed.batchId, actor.userId);
  json(res, 200, { batch_id: removed.batchId, reverted: removed.reverted, reassigned: removed.reassigned });
  return true;
}
