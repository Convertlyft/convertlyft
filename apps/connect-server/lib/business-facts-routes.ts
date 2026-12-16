/**
 * SETTINGS → BUSINESS FACTS (CVL-750 S2 + S3; owner Q98, 3 Nov): the review page's cards, and the owner's answers.
 *
 *   GET  /connect/business-facts           ?ws                              the cards, any member reads (S2)
 *   POST /connect/business-facts/decide    {ws, id, answer: yes | no}       Yes: confirmed, used; No: hidden (S3)
 *   POST /connect/business-facts/override  {ws, id, value, note?}           Edit: the owner's own value (S3)
 *                                          {ws, id: null, subject, value, note?}  Add: a price not on the site (S3)
 *   POST /connect/business-facts/undo      {ws, undo}                       puts back what one answer changed (S3)
 *
 * The role gate runs first, then the switch (business_facts, or the site's own business_facts_ws_<id>: the fill's own
 * check), so a stranger never learns it. Off: GET answers { on: false } and nothing is read; a write is 404.
 * Reading is any member's; every answer is the `tasks` right, names a fact of ?ws only (0559's two-column link backs the
 * same rule in the database), runs in one transaction and keeps one row in business_fact_decisions (who and when).
 * Undo is compare-and-set: it applies only while the fact is still as that answer left it and that answer is the card's
 * latest, else 409; it never clobbers a newer answer. A decision is stamped with clock_timestamp(), its real write time,
 * so "latest" holds when two answers queue on the same fact's lock (review L1 of #2132).
 * Every refusal carries a `code`; the page says it in the owner's words (owner-words BUSINESS_FACTS err*) and never
 * shows the `error` text below, which is for logs and API readers (review M1 of #2132).
 * An undone Edit leaves its override row (history): any reader of overrides must gate on the fact's state =
 * 'overridden', or on not_on_site for an added price (useFact does; review L3 of #2132).
 *
 * GET: every fact the store lists for the site, oldest first, with its group and, on a card to decide, the stored rule's
 * recommendation (apps/web/business-facts-review.mjs); who and when only from a real decision or override row; the
 * owner's own value on an overridden card; the prices the owner added (not on the site); the full crawl the newest facts
 * came from (never a list re-check) and the fill's page cap. S4's stale and retired are not listed.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { FACT_PAGES_PER_CRAWL, businessFactsOn } from '../../web/business-facts-fill.mjs';
import { factGroup, factRecommendation, ownPriceValue } from '../../web/business-facts-review.mjs';

export interface BusinessFactsRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/business-facts';
const DECIDE = `${PATH}/decide`;
const OVERRIDE = `${PATH}/override`;
const UNDO = `${PATH}/undo`;
const WRITES: ReadonlySet<string> = new Set([DECIDE, OVERRIDE, UNDO]);

const NOT_YOURS = 'That fact is not one of this site’s. Reload and look again.';
const EDIT_ONLY = 'We couldn’t read this price for sure, so Yes is not offered: use Edit to set it.';
const GONE = 'That fact is no longer on your site.';
// An added price was never on the site: removed meanwhile is its own answer (review L4 of #2132).
const REMOVED = 'That price was removed. Reload and look again.';
const STALE = 'This card changed since that answer. Reload and look again.';
const NOT_READY = 'Saving answers is not set up on this deployment yet.';
const NOTE_MAX = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ponytail: at most 1,000 facts on the page; a site past that needs paging (a crawl reads at most 40 pages).
const FACTS = `select f.id::text, f.kind, f.subject, f.value, f.quote, f.page_url, f.run_id, f.state, f.usable, f.held_reason,
    f.first_seen_at, f.last_seen_at, d.decided_by::text as d_by, d.decided_at as d_at,
    o.value as o_value, o.note as o_note, o.created_by::text as o_by, o.created_at as o_at
  from business_facts f
  left join lateral (select decided_by, decided_at from business_fact_decisions
                      where workspace_id = f.workspace_id and fact_id = f.id order by decided_at desc limit 1) d on true
  left join lateral (select value, note, created_by, created_at from business_fact_overrides
                      where workspace_id = f.workspace_id and fact_id = f.id order by created_at desc limit 1) o on true
 where f.workspace_id = $1 and f.state not in ('stale', 'retired')
 order by f.first_seen_at, f.page_url, f.subject
 limit 1000`;
// An added price is listed while its latest answer leaves it 'added' (review L2 of #2132), with that answer's value.
const ADDED = `select * from (
    select distinct on (d.added_id) d.added_id::text as id, d.state_after, d.decided_by::text as d_by, d.decided_at as d_at,
           o.kind, o.subject, o.value, o.note
      from business_fact_decisions d
      join business_fact_overrides o on o.workspace_id = d.workspace_id and o.id = d.override_id
     where d.workspace_id = $1 and d.added_id is not null
     order by d.added_id, d.decided_at desc) a
  where a.state_after = 'added' order by a.d_at limit 200`;
const ADDED_FOR_UPDATE = `select id::text, kind, subject from business_fact_overrides
  where workspace_id = $1 and id = $2 and fact_id is null and not_on_site for update`;
const LATEST_ADDED = `select id::text, override_id::text, state_after, decided_at from business_fact_decisions
  where workspace_id = $1 and added_id = $2 order by decided_at desc limit 1`;
const DECISION_ADDED = `insert into business_fact_decisions (workspace_id, added_id, override_id, answer, state_before, state_after, usable_before, decided_by, decided_at)
  values ($1, $2, $3, $4, $5, $6, false, $7, clock_timestamp()) returning id::text`;
// The crawl line: the full crawl the newest facts came from, else the newest full crawl. A list re-check (source 'list',
// 0199: a handful of addresses) is never the site's crawl, as for cvl_seo_audit's full_run; live 3 Nov it read "opened 1".
const CRAWL = `select finished_at, summary->'documents' as documents, summary->'crawl_status'->'pages_crawled' as crawled
  from seo_audit_runs where workspace_id = $1 and status = 'done' and source is distinct from 'list'
 order by (task_id = $2) desc nulls last, finished_at desc nulls last limit 1`;
const FACT_FOR_UPDATE = `select id::text, kind, subject, value, state, usable, held_reason from business_facts
  where workspace_id = $1 and id = $2 for update`;
const DECISION = `insert into business_fact_decisions (workspace_id, fact_id, answer, state_before, state_after, usable_before, held_reason_before, decided_by, decided_at)
  values ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp()) returning id::text`;
const SET_FACT = `update business_facts set state = $3, usable = $4, held_reason = $5 where workspace_id = $1 and id = $2`;

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** An answer's refusal, carried out of the transaction. */
class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readCards(store: PgDriver, ws: string) {
  const rows = await store.query<Row>(FACTS, [ws]);
  const facts: Row[] = rows.map((r) => {
    const group = factGroup(r);
    const who = r.d_at != null ? { by: r.d_by ?? null, at: iso(r.d_at) } : r.o_at != null ? { by: r.o_by ?? null, at: iso(r.o_at) } : null;
    return {
      id: r.id, kind: r.kind, subject: r.subject, value: r.value, quote: r.quote, page_url: r.page_url, state: r.state, usable: r.usable,
      held_reason: r.held_reason, first_seen_at: iso(r.first_seen_at), last_seen_at: iso(r.last_seen_at), group,
      recommendation: group === 'decide' ? factRecommendation(r) : null,
      decided: group === 'decided' ? who : null,
      override: r.state === 'overridden' && r.o_value != null ? { value: r.o_value, note: r.o_note ?? null } : null,
      not_on_site: false,
    };
  }).filter((f) => f.group !== null);
  const added = (await store.query<Row>(ADDED, [ws])).map((o) => ({
    id: o.id, kind: o.kind, subject: o.subject, value: null, quote: null, page_url: null, state: 'added', usable: true, held_reason: null,
    first_seen_at: iso(o.d_at), last_seen_at: iso(o.d_at), group: 'decided', recommendation: null,
    decided: { by: o.d_by ?? null, at: iso(o.d_at) }, override: { value: o.value, note: o.note ?? null }, not_on_site: true,
  }));
  const newest = [...rows].sort((a, b) => Date.parse(String(b.last_seen_at)) - Date.parse(String(a.last_seen_at)))[0];
  const [run] = await store.query<Row>(CRAWL, [ws, typeof newest?.run_id === 'string' ? newest.run_id : null]);
  return {
    on: true,
    facts: [...facts, ...added],
    crawl: run ? { finished_at: iso(run.finished_at), opened: count(run.documents) ?? count(run.crawled) } : null,
    cap: FACT_PAGES_PER_CRAWL,
    pages: [...new Set(facts.map((f) => f.page_url as string))].sort(),
  };
}

const noteOf = (v: unknown): string | null | Refusal => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length > NOTE_MAX) return new Refusal(400, 'bad_note', `A note is ${NOTE_MAX} characters or fewer.`);
  return v.trim() || null;
};

/** The added price a body names (`added`, its first override row), locked so its answers queue; and its latest answer. */
async function addedOf(tx: PgDriver, ws: string, body: Row) {
  if (typeof body.added !== 'string' || !UUID_RE.test(body.added)) throw new Refusal(400, 'bad_request', 'Name the added price.');
  const [o] = await tx.query<Row>(ADDED_FOR_UPDATE, [ws, body.added]);
  if (!o) throw new Refusal(404, 'not_yours', NOT_YOURS);
  const [latest] = await tx.query<Row>(LATEST_ADDED, [ws, o.id]);
  return { o, latest };
}

async function decide(tx: PgDriver, ws: string, body: Row, userId: string) {
  const answer = body.answer;
  if (body.added !== undefined) {
    // An added price takes No (it stops being listed or used); Yes means nothing for a price the owner set.
    if (answer !== 'no') throw new Refusal(400, 'bad_request', 'An added price is removed with No.');
    const { o, latest } = await addedOf(tx, ws, body);
    if (latest?.state_after !== 'added') throw new Refusal(409, 'removed', REMOVED);
    const [d] = await tx.query<{ id: string }>(DECISION_ADDED, [ws, o.id, latest.override_id, 'no', 'added', 'removed', userId]);
    return { state: 'removed', undo: d!.id };
  }
  if (answer !== 'yes' && answer !== 'no') throw new Refusal(400, 'bad_request', 'The answer is yes or no.');
  if (typeof body.id !== 'string' || !UUID_RE.test(body.id)) throw new Refusal(400, 'bad_request', 'Name the fact to answer.');
  const [f] = await tx.query<Row>(FACT_FOR_UPDATE, [ws, body.id]);
  if (!f) throw new Refusal(404, 'not_yours', NOT_YOURS);
  if (f.state === 'stale' || f.state === 'retired') throw new Refusal(409, 'gone', GONE);
  if (answer === 'yes' && factRecommendation(f).yes_offered === false) throw new Refusal(409, 'edit_only', EDIT_ONLY);
  const after = answer === 'yes' ? { state: 'confirmed', usable: true, held: null } : { state: 'hidden', usable: false, held: f.held_reason };
  const [d] = await tx.query<{ id: string }>(DECISION, [ws, f.id, answer, f.state, after.state, f.usable, f.held_reason, userId]);
  await tx.exec(SET_FACT, [ws, f.id, after.state, after.usable, after.held]);
  return { state: after.state, undo: d!.id };
}

async function override(tx: PgDriver, ws: string, body: Row, userId: string) {
  const checked = ownPriceValue(body.value);
  if (checked.error) throw new Refusal(400, 'bad_value', checked.error);
  const note = noteOf(body.note);
  if (note instanceof Refusal) throw note;
  if (body.id === null) {
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    if (!subject || subject.length > 300) throw new Refusal(400, 'bad_subject', 'Name the service, in 300 characters or fewer.');
    const [o] = await tx.query<{ id: string }>(
      `insert into business_fact_overrides (workspace_id, fact_id, kind, subject, value, note, not_on_site, created_by)
       values ($1, null, 'service_price', $2, $3::jsonb, $4, true, $5) returning id::text`, [ws, subject, JSON.stringify(checked.value), note, userId]);
    const [d] = await tx.query<{ id: string }>(DECISION_ADDED, [ws, o!.id, o!.id, 'add', 'removed', 'added', userId]);
    return { added: o!.id, undo: d!.id };
  }
  if (body.added !== undefined) {
    // Edit an added price: a new override row becomes its value; the first row stays its name (review L2 of #2132).
    const { o, latest } = await addedOf(tx, ws, body);
    if (latest?.state_after !== 'added') throw new Refusal(409, 'removed', REMOVED);
    const [v] = await tx.query<{ id: string }>(
      `insert into business_fact_overrides (workspace_id, fact_id, kind, subject, value, note, not_on_site, created_by)
       values ($1, null, $2, $3, $4::jsonb, $5, true, $6) returning id::text`, [ws, o.kind, o.subject, JSON.stringify(checked.value), note, userId]);
    const [d] = await tx.query<{ id: string }>(DECISION_ADDED, [ws, o.id, v!.id, 'edit', 'added', 'added', userId]);
    return { state: 'added', undo: d!.id };
  }
  if (typeof body.id !== 'string' || !UUID_RE.test(body.id)) throw new Refusal(400, 'bad_request', 'Name the fact to edit.');
  const [f] = await tx.query<Row>(FACT_FOR_UPDATE, [ws, body.id]);
  if (!f) throw new Refusal(404, 'not_yours', NOT_YOURS);
  if (f.state === 'stale' || f.state === 'retired') throw new Refusal(409, 'gone', GONE);
  if (f.kind !== 'service_price') throw new Refusal(400, 'bad_value', 'Only a price can be edited here for now.');
  await tx.exec(`insert into business_fact_overrides (workspace_id, fact_id, kind, subject, value, note, not_on_site, created_by)
                 values ($1, $2, $3, $4, $5::jsonb, $6, false, $7)`, [ws, f.id, f.kind, f.subject, JSON.stringify(checked.value), note, userId]);
  const [d] = await tx.query<{ id: string }>(DECISION, [ws, f.id, 'edit', f.state, 'overridden', f.usable, f.held_reason, userId]);
  await tx.exec(SET_FACT, [ws, f.id, 'overridden', true, null]);
  return { state: 'overridden', undo: d!.id };
}

async function undo(tx: PgDriver, ws: string, body: Row, userId: string) {
  if (typeof body.undo !== 'string' || !UUID_RE.test(body.undo)) throw new Refusal(400, 'bad_request', 'Name the answer to undo.');
  const [d] = await tx.query<Row>(`select id::text, fact_id::text, added_id::text, override_id::text, state_before, state_after,
      usable_before, held_reason_before, decided_at
    from business_fact_decisions where workspace_id = $1 and id = $2`, [ws, body.undo]);
  if (!d) throw new Refusal(404, 'not_yours', NOT_YOURS);
  if (d.added_id) {
    // An added price: back to the answer before this one (its value and state); before its Add, it is removed.
    const { o, latest } = await addedOf(tx, ws, { added: d.added_id });
    if (latest?.id !== d.id) throw new Refusal(409, 'stale', STALE);
    const [prev] = await tx.query<Row>(`select override_id::text, state_after from business_fact_decisions
      where workspace_id = $1 and added_id = $2 and decided_at < $3 order by decided_at desc limit 1`, [ws, o.id, d.decided_at]);
    const state = prev ? String(prev.state_after) : 'removed';
    await tx.query(DECISION_ADDED, [ws, o.id, prev ? prev.override_id : d.override_id, 'undo', d.state_after, state, userId]);
    return { state };
  }
  const [f] = await tx.query<Row>(FACT_FOR_UPDATE, [ws, d.fact_id]);
  if (!f) throw new Refusal(404, 'gone', GONE);
  const [latest] = await tx.query<{ id: string }>(`select id::text from business_fact_decisions where workspace_id = $1 and fact_id = $2
    order by decided_at desc limit 1`, [ws, f.id]);
  if (latest?.id !== d.id || f.state !== d.state_after) throw new Refusal(409, 'stale', STALE);
  await tx.query(DECISION, [ws, f.id, 'undo', f.state, d.state_before, f.usable, f.held_reason, userId]);
  await tx.exec(SET_FACT, [ws, f.id, d.state_before, d.usable_before, d.held_reason_before]);
  return { state: d.state_before };
}

export async function handleBusinessFactsRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: BusinessFactsRouteDeps): Promise<boolean> {
  const write = req.method === 'POST' && WRITES.has(url.pathname);
  if (!write && !(req.method === 'GET' && url.pathname === PATH)) return false;
  const body = write ? ((await deps.readJson(req)) ?? {}) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, write ? 'tasks' : 'member');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const on = await businessFactsOn(isFlagOn, deps.store, ws);
  if (!write) { json(res, 200, on ? await readCards(deps.store, ws) : { on: false }); return true; }
  if (!on) { json(res, 404, { error: 'Business facts is off for this site.', code: 'off' }); return true; }
  const run: (tx: PgDriver, w: string, b: Row, userId: string) => Promise<Row> = url.pathname === DECIDE ? decide : url.pathname === OVERRIDE ? override : undo;
  try {
    json(res, 200, await deps.store.transaction((tx) => run(tx, ws, body as Row, authz.account.userId)));
  } catch (e) {
    if (e instanceof Refusal) { json(res, e.status, { error: e.message, code: e.code }); return true; }
    // 0559 not applied yet (the code ships first): say so, never a 500.
    if ((e as { code?: string }).code === '42P01') { json(res, 503, { error: NOT_READY, code: 'not_ready' }); return true; }
    throw e;
  }
  return true;
}
