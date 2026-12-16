import type { PgDriver } from '../driver';
import type { VendorCall, VendorCallFacts } from '../vendor-calls';
import {
  FORM_PURPOSES, askFormPurpose, distinctForms, formReading, formRules, countsAsForm, formWhy,
  type AskFormPurpose, type DistinctForm, type FormPurpose, type FormReading, type FormRow, type FormStatus, type MatchableForm,
} from './forms';
import { pagePathKey } from './path-key';
import { actorColumns, type PageTypeActor } from './store';

/**
 * THE FORM PURPOSE STORE (0327): the page-types job's forms step, the room's and a connected app's
 * corrections, and the reads the consumers take (Page types epic PT25).
 *
 * THE JOB (purposeForms), after a SITE crawl is typed: every distinct form of the crawl (forms.ts) gets a
 * reading. A form is ASKED at most once: a stored answer is reused for as long as its fingerprint is
 * found (an unchanged re-crawl asks 0 forms); a form that settles itself (a cart add, card fields, a
 * search box) and a confirmed form are never asked. A form asked without an answer (a failure, or a word
 * outside the 8) waits FORM_RETRY_DAYS before it is asked again (asked_at). Every call — failed ones included — is one
 * vendor_calls row under feature `form-purpose`, BILLED TO CONVERTLYFT (0314), never the customer's
 * credits. Without a question to ask (no key), forms that need one stay Not sorted yet.
 *
 * A CONFIRMED FORM IS NEVER OVERWRITTEN by a crawl: its system_reading keeps what the crawl reads, so
 * "back to the estimate" puts back the current reading. A connected app never overwrites a person's
 * confirmation (PT19's rule, F-Q8).
 */

export const FORM_PURPOSE_FEATURE = 'form-purpose';
/** Forms asked at once. */
export const FORM_ASK_CONCURRENCY = 6;
/** A form asked without an answer is asked again after this many days, not on every crawl. */
export const FORM_RETRY_DAYS = 7;
/** Pages listed with one form. */
const PAGES_LISTED = 10;

export interface FormJobDeps {
  ask?: AskFormPurpose;
  recordCall?: (call: VendorCall) => unknown;
}

export interface FormJobResult {
  /** Distinct forms in the crawl. */
  forms: number;
  /** Calls made (failed ones included). */
  asked: number;
  costUsd: number;
  estimated: number;
  needsYou: number;
  notSorted: number;
  confirmed: number;
}

interface Held {
  fingerprint: string;
  status: FormStatus;
  asked_purpose: FormPurpose | null;
  /** Asked within FORM_RETRY_DAYS. */
  recently_asked: boolean;
}

const UPSERT_SQL = `
  insert into form_purposes as t
    (workspace_id, fingerprint, shared, action_host, self_action, method, inputs, cart_add, status, purpose, candidates, facts,
     not_sorted_reason, rules_purpose, asked_purpose, asked_at, set_by, pages, run_id)
  select $1::uuid, r.fingerprint, r.shared, r.action_host, r.self_action, r.method, r.inputs, r.cart_add, r.status, r.purpose,
         r.candidates, coalesce(r.facts, '{}'::jsonb), r.not_sorted_reason, r.rules_purpose, r.asked_purpose,
         case when r.asked then now() end, 'system', r.pages, $2
    from jsonb_to_recordset($3::jsonb) as r(
      fingerprint text, shared boolean, action_host text, self_action boolean, method text, inputs text[], cart_add boolean,
      status text, purpose text, candidates text[], facts jsonb, not_sorted_reason text, rules_purpose text, asked_purpose text, asked boolean, pages int)
  on conflict (workspace_id, fingerprint) do update set
    pages = excluded.pages,
    run_id = excluded.run_id,
    rules_purpose = excluded.rules_purpose,
    asked_purpose = excluded.asked_purpose,
    asked_at = coalesce(excluded.asked_at, t.asked_at),
    status            = case when t.status = 'confirmed' then t.status            else excluded.status end,
    purpose           = case when t.status = 'confirmed' then t.purpose           else excluded.purpose end,
    candidates        = case when t.status = 'confirmed' then t.candidates        else excluded.candidates end,
    facts             = excluded.facts,
    not_sorted_reason = case when t.status = 'confirmed' then t.not_sorted_reason else excluded.not_sorted_reason end,
    system_reading    = case when t.status = 'confirmed' then jsonb_build_object('status', excluded.status, 'purpose', excluded.purpose,
                          'candidates', to_jsonb(excluded.candidates), 'not_sorted_reason', excluded.not_sorted_reason) else null end,
    updated_at = case
      when t.status <> 'confirmed' and (t.status, t.purpose, t.candidates, t.facts)
        is distinct from (excluded.status, excluded.purpose, excluded.candidates, excluded.facts) then now()
      else t.updated_at end`;

function rowOf(f: DistinctForm, r: FormReading, asked: boolean) {
  return {
    fingerprint: f.fingerprint, shared: f.shared, action_host: f.actionHost, self_action: f.selfAction, method: f.method,
    inputs: f.inputs, cart_add: f.cartAdd, status: r.status, purpose: r.purpose, candidates: r.candidates, facts: r.facts,
    not_sorted_reason: r.notSortedReason, rules_purpose: r.rulesPurpose, asked_purpose: r.askedPurpose, asked, pages: f.pages.length,
  };
}

/** The forms step of the page-types job for one site crawl of one workspace. */
export async function purposeForms(db: PgDriver, ws: string, runId: string, rows: readonly FormRow[], deps: FormJobDeps = {}): Promise<FormJobResult> {
  const forms = distinctForms(rows);
  const result: FormJobResult = { forms: forms.length, asked: 0, costUsd: 0, estimated: 0, needsYou: 0, notSorted: 0, confirmed: 0 };
  const held = new Map((await db.query<Held>(
    `select fingerprint, status, asked_purpose,
            coalesce(asked_at > now() - make_interval(days => $2), false) as recently_asked
       from form_purposes where workspace_id = $1`, [ws, FORM_RETRY_DAYS],
  )).map((h) => [h.fingerprint, h]));

  const readings = new Map<string, FormReading>();
  const toAsk: DistinctForm[] = [];
  for (const f of forms) {
    const was = held.get(f.fingerprint);
    const fresh = formReading(f, undefined);
    if (was?.asked_purpose) readings.set(f.fingerprint, formReading(f, was.asked_purpose));
    else if (!deps.ask || was?.status === 'confirmed' || was?.recently_asked || formRules(f)?.settled) {
      readings.set(f.fingerprint, fresh);
    } else toAsk.push(f);
  }

  const ask = deps.ask;
  if (ask && toAsk.length > 0) {
    let next = 0;
    const worker = async () => {
      while (next < toAsk.length) {
        const f = toAsk[next++]!;
        const calls: VendorCallFacts[] = [];
        let answer: FormPurpose | null = null;
        try {
          answer = await askFormPurpose(ask, f, (c) => calls.push(c));
        } catch (error) {
          console.error(`form purpose: ${ws}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
        }
        result.asked += 1;
        for (const c of calls) {
          if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd) && c.costUsd > 0) result.costUsd += c.costUsd;
          await deps.recordCall?.({
            ...c, workspaceId: ws, feature: FORM_PURPOSE_FEATURE, billedTo: 'convertlyft',
            meta: { ...(c.meta ?? {}), run_id: runId, form: f.fingerprint.slice(0, 16) },
          });
        }
        readings.set(f.fingerprint, formReading(f, answer));
      }
    };
    await Promise.all(Array.from({ length: Math.min(FORM_ASK_CONCURRENCY, toAsk.length) }, worker));
  }

  for (const f of forms) {
    if (held.get(f.fingerprint)?.status === 'confirmed') { result.confirmed += 1; continue; }
    const r = readings.get(f.fingerprint)!;
    if (r.status === 'estimated') result.estimated += 1;
    else if (r.status === 'needs_you') result.needsYou += 1;
    else result.notSorted += 1;
  }

  await db.transaction(async (tx) => {
    // A form this crawl no longer finds keeps its row (an owner's word is never dropped), on no page.
    await tx.exec('update form_purposes set pages = 0 where workspace_id = $1 and pages <> 0', [ws]);
    await tx.exec('delete from form_purpose_pages where workspace_id = $1', [ws]);
    if (forms.length === 0) return;
    const asked = new Set(toAsk.map((f) => f.fingerprint));
    await tx.exec(UPSERT_SQL, [ws, runId, JSON.stringify(forms.map((f) => rowOf(f, readings.get(f.fingerprint)!, asked.has(f.fingerprint))))]);
    const links = forms.flatMap((f) => f.pages.map((p) => ({ fingerprint: f.fingerprint, path_key: p })));
    for (let i = 0; i < links.length; i += 5000) {
      await tx.exec(
        `insert into form_purpose_pages (workspace_id, fingerprint, path_key)
         select $1::uuid, r.fingerprint, r.path_key from jsonb_to_recordset($2::jsonb) as r(fingerprint text, path_key text)
         on conflict do nothing`,
        [ws, JSON.stringify(links.slice(i, i + 5000))],
      );
    }
  });
  return result;
}

// ── the room's and the app's reads ────────────────────────────────────────

export interface ListedForm {
  id: string;
  shared: boolean;
  purpose: FormPurpose | null;
  status: FormStatus;
  candidates: FormPurpose[] | null;
  notSortedReason: 'not_read_yet' | null;
  /** The why line: form facts only, in the owner's words. */
  why: string;
  /** Needs you: each reading's own why line (empty when no form fact points to it). */
  whyBy: Partial<Record<FormPurpose, string>> | null;
  /** Its field types, as the crawler records them. */
  fields: string[];
  /** 'this_site', another site's host, or null (no web address). */
  sendsTo: string | null;
  addsToCart: boolean;
  /** Up to 10 pages holding it, in byte order. */
  pages: string[];
  pageCount: number;
  setBy: 'you' | 'teammate' | 'app' | 'system';
  setByName: string | null;
  /** Set by a teammate: their id (the room names them from its team list). Never in an MCP answer. */
  setByUser: string | null;
  countsAsIntent: boolean;
}

interface StoredRow {
  fingerprint: string;
  shared: boolean;
  action_host: string | null;
  self_action: boolean;
  inputs: string[];
  cart_add: boolean;
  status: FormStatus;
  purpose: FormPurpose | null;
  candidates: FormPurpose[] | null;
  facts: Partial<Record<FormPurpose, string[]>> | null;
  not_sorted_reason: 'not_read_yet' | null;
  set_by: ListedForm['setBy'];
  set_by_user: string | null;
  set_by_label: string | null;
  pages: number;
  page_list: string[] | null;
}

const STATUS_ORDER: Record<FormStatus, number> = { needs_you: 0, estimated: 1, not_sorted: 2, confirmed: 3 };

/** A form's why line. "On N pages" is left out: the room's heading and on_pages already say it. */
const whyLine = (codes: readonly string[]) => formWhy(codes.filter((c) => c !== 'shared'));

function whyOf(r: StoredRow): string {
  const facts = r.facts ?? {};
  const shown = r.status === 'needs_you' ? (r.candidates ?? []) : r.purpose ? [r.purpose] : [];
  return whyLine([...new Set(shown.flatMap((p) => facts[p] ?? []))]);
}

function whyByOf(r: StoredRow): Partial<Record<FormPurpose, string>> | null {
  if (r.status !== 'needs_you') return null;
  return Object.fromEntries((r.candidates ?? []).map((p) => [p, whyLine((r.facts ?? {})[p] ?? [])]));
}

/** Every form the last site crawl found, Needs you first, then by how many pages hold it. `path`: only that page's forms. */
export async function listForms(db: PgDriver, ws: string, opts: { path?: string } = {}): Promise<ListedForm[]> {
  const key = opts.path ? pagePathKey(opts.path) : null;
  const rows = await db.query<StoredRow>(
    `select f.fingerprint, f.shared, f.action_host, f.self_action, f.inputs, f.cart_add, f.status, f.purpose, f.candidates, f.facts,
            f.not_sorted_reason, f.set_by, f.set_by_user::text as set_by_user, f.set_by_label, f.pages,
            (select array_agg(p.path_key)
               from form_purpose_pages p where p.workspace_id = f.workspace_id and p.fingerprint = f.fingerprint) as page_list
       from form_purposes f
      where f.workspace_id = $1 and f.pages > 0
        and ($2::text is null or exists (select 1 from form_purpose_pages p
                                          where p.workspace_id = f.workspace_id and p.fingerprint = f.fingerprint and p.path_key = $2))`,
    [ws, key],
  );
  return rows
    .map((r): ListedForm => ({
      id: r.fingerprint,
      shared: r.shared,
      purpose: r.purpose,
      status: r.status,
      candidates: r.candidates,
      notSortedReason: r.not_sorted_reason,
      why: whyOf(r),
      whyBy: whyByOf(r),
      fields: [...r.inputs],
      sendsTo: r.action_host === null ? null : r.self_action ? 'this_site' : r.action_host,
      addsToCart: r.cart_add,
      pages: [...(r.page_list ?? [])].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).slice(0, PAGES_LISTED),
      pageCount: r.pages,
      setBy: r.set_by,
      setByName: r.set_by === 'app' ? r.set_by_label : null,
      setByUser: r.set_by === 'teammate' ? r.set_by_user : null,
      countsAsIntent: countsAsForm(r.status, r.purpose),
    }))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.pageCount - a.pageCount || (a.pages[0] ?? '').localeCompare(b.pages[0] ?? '') || a.id.localeCompare(b.id));
}

// ── corrections ─────────────────────────────────────────────────────────

export const MAX_SET_FORMS = 50;

interface SetRow {
  fingerprint: string;
  status: FormStatus;
  purpose: FormPurpose | null;
  set_by: string;
  set_by_user: string | null;
  set_by_token: string | null;
  system_reading: { status: FormStatus; purpose: FormPurpose | null; candidates: FormPurpose[] | null; not_sorted_reason: string | null } | null;
}

export interface FormSetInput {
  ids: readonly string[];
  /** One of the 8; null puts the form back to the estimate. */
  purpose: FormPurpose | null;
  actor: PageTypeActor;
}

export interface FormSetPlan {
  changes: string[];
  /** Kept as they are: a person confirmed them and the writer is an app. */
  kept: string[];
  /** Already exactly so. */
  unchanged: string[];
  missing: string[];
  rows: SetRow[];
}

async function plan(db: PgDriver, ws: string, input: FormSetInput): Promise<FormSetPlan> {
  const ids = [...new Set(input.ids)];
  const rows = await db.query<SetRow>(
    `select fingerprint, status, purpose, set_by, set_by_user::text as set_by_user, set_by_token::text as set_by_token, system_reading
       from form_purposes where workspace_id = $1 and fingerprint = any($2::text[])`,
    [ws, ids],
  );
  const by = new Map(rows.map((r) => [r.fingerprint, r]));
  const [setBy, user, token] = actorColumns(input.actor);
  const out: FormSetPlan = { changes: [], kept: [], unchanged: [], missing: [], rows: [] };
  for (const id of ids) {
    const r = by.get(id);
    if (!r) { out.missing.push(id); continue; }
    const personHeld = r.status === 'confirmed' && (r.set_by === 'you' || r.set_by === 'teammate');
    if (input.actor.kind === 'app' && personHeld) { out.kept.push(id); continue; }
    const already = input.purpose === null
      ? r.status !== 'confirmed'
      : r.status === 'confirmed' && r.purpose === input.purpose && r.set_by === setBy && r.set_by_user === user && r.set_by_token === token;
    if (already) { out.unchanged.push(id); continue; }
    out.changes.push(id);
    out.rows.push(r);
  }
  return out;
}

/** What a set would do, changing nothing. */
export async function previewSetFormPurpose(db: PgDriver, ws: string, input: FormSetInput): Promise<Omit<FormSetPlan, 'rows'>> {
  const { rows: _rows, ...rest } = await plan(db, ws, input);
  return rest;
}

export interface FormSetResult {
  changed: string[];
  kept: string[];
  unchanged: string[];
  missing: string[];
  /** What each changed form was: the room's and the app's Undo. */
  was: Array<{ id: string; status: FormStatus; purpose: FormPurpose | null }>;
  /** What each changed form reads now (back to the estimate: the status it really went back to). */
  now: Array<{ id: string; status: FormStatus; purpose: FormPurpose | null }>;
}

/** The owner's (or a connected app's) word on what forms are for; purpose null puts them back to the estimate. */
export async function setFormPurpose(db: PgDriver, ws: string, input: FormSetInput): Promise<FormSetResult> {
  if (input.purpose !== null && !(FORM_PURPOSES as readonly string[]).includes(input.purpose)) throw new Error(`unknown form purpose ${input.purpose}`);
  return db.transaction(async (tx) => {
    const p = await plan(tx, ws, input);
    const [setBy, user, token, label] = actorColumns(input.actor);
    // What was there, for the room's Undo: the row, and (in its own column, so the erase plan reaches it) the person.
    const UNDO = `undo_row = jsonb_build_object('status', status, 'purpose', purpose, 'candidates', to_jsonb(candidates),
                    'not_sorted_reason', not_sorted_reason, 'set_by', set_by, 'set_by_token', set_by_token, 'set_by_label', set_by_label,
                    'confirmed_at', confirmed_at),
                  undo_set_by_user = set_by_user`;
    for (const r of p.rows) {
      if (input.purpose === null) {
        const s = r.system_reading ?? { status: 'not_sorted' as const, purpose: null, candidates: null, not_sorted_reason: 'not_read_yet' };
        await tx.exec(
          `update form_purposes set ${UNDO}, status = $3, purpose = $4, candidates = $5::text[], not_sorted_reason = $6, system_reading = null,
                  set_by = 'system', set_by_user = null, set_by_token = null, set_by_label = null, confirmed_at = null, updated_at = now()
            where workspace_id = $1 and fingerprint = $2`,
          [ws, r.fingerprint, s.status, s.purpose, s.candidates, s.not_sorted_reason],
        );
      } else {
        await tx.exec(
          `update form_purposes set ${UNDO},
              system_reading = case when status = 'confirmed' then system_reading
                                    else jsonb_build_object('status', status, 'purpose', purpose, 'candidates', to_jsonb(candidates),
                                                            'not_sorted_reason', not_sorted_reason) end,
              status = 'confirmed', purpose = $3, candidates = null, not_sorted_reason = null,
              set_by = $4, set_by_user = $5::uuid, set_by_token = $6::uuid, set_by_label = $7, confirmed_at = now(), updated_at = now()
            where workspace_id = $1 and fingerprint = $2`,
          [ws, r.fingerprint, input.purpose, setBy, user, token, label],
        );
      }
    }
    const now = p.changes.length === 0 ? [] : await tx.query<{ id: string; status: FormStatus; purpose: FormPurpose | null }>(
      'select fingerprint as id, status, purpose from form_purposes where workspace_id = $1 and fingerprint = any($2::text[])',
      [ws, p.changes],
    );
    const order = new Map(p.changes.map((id, i) => [id, i]));
    return {
      changed: p.changes, kept: p.kept, unchanged: p.unchanged, missing: p.missing,
      was: p.rows.map((r) => ({ id: r.fingerprint, status: r.status, purpose: r.purpose })),
      now: now.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((r) => ({ id: r.id, status: r.status, purpose: r.purpose })),
    };
  });
}

/**
 * The room's Undo: put back exactly what the last correction replaced — status, purpose and who had set it
 * (a teammate's confirmation comes back as the teammate's). `expect` is what the toast's change made; a
 * form changed again since is left alone ('changed'). A form that was an estimate goes back to what the
 * crawl reads now (system_reading), not to an older reading.
 */
export async function undoFormPurpose(
  db: PgDriver, ws: string, input: { id: string; expect: { status: FormStatus; purpose: FormPurpose | null } },
): Promise<'restored' | 'changed' | 'not_found'> {
  return db.transaction(async (tx) => {
    const [r] = await tx.query<{ status: FormStatus; purpose: FormPurpose | null; has_undo: boolean }>(
      `select status, purpose, undo_row is not null as has_undo from form_purposes
        where workspace_id = $1 and fingerprint = $2 for update`, [ws, input.id]);
    if (!r || !r.has_undo) return 'not_found';
    if (r.status !== input.expect.status || r.purpose !== input.expect.purpose) return 'changed';
    await tx.exec(
      `update form_purposes set
          status            = case when undo_row->>'status' = 'confirmed' then 'confirmed' else coalesce(system_reading->>'status', undo_row->>'status') end,
          purpose           = case when undo_row->>'status' = 'confirmed' then undo_row->>'purpose' else coalesce(system_reading, undo_row)->>'purpose' end,
          candidates        = case when undo_row->>'status' = 'confirmed' then null
                                   else array(select jsonb_array_elements_text(coalesce(nullif(coalesce(system_reading, undo_row)->'candidates', 'null'::jsonb), '[]'::jsonb))) end,
          not_sorted_reason = case when undo_row->>'status' = 'confirmed' then null else coalesce(system_reading, undo_row)->>'not_sorted_reason' end,
          system_reading    = case when undo_row->>'status' = 'confirmed' then system_reading else null end,
          set_by            = undo_row->>'set_by',
          set_by_user       = undo_set_by_user,
          set_by_token      = (undo_row->>'set_by_token')::uuid,
          set_by_label      = undo_row->>'set_by_label',
          confirmed_at      = (undo_row->>'confirmed_at')::timestamptz,
          undo_row = null, undo_set_by_user = null, updated_at = now()
        where workspace_id = $1 and fingerprint = $2`,
      [ws, input.id],
    );
    // An empty candidates array means none (the CHECK holds needs_you ⇔ candidates).
    await tx.exec(`update form_purposes set candidates = null where workspace_id = $1 and fingerprint = $2 and candidates = '{}'`, [ws, input.id]);
    return 'restored';
  });
}

// ── the consumers: which form events count (CVL-403) ───────────────────────

/**
 * CVL-403 (owner 2026-10-21): the fingerprints of a site's forms that COUNT as forms — named Contact, Lead or
 * Sign-up (Confirmed or Estimated) — as SQL over the workspace parameter `ws`. Everything else (a search box,
 * filters, a picker, a newsletter, a log-in, a form nobody has named yet, an event with no fingerprint) is not
 * counted. A form holds every fingerprint the tag sent for it: its first (tag_sig) and the same shape under other
 * button words (also_sigs, tag-forms.ts formShapeSig), so an event in any language finds its one row.
 * Held equal to apps/web/form-purpose-sql.mjs COUNTED_FORM_SIGS by its test.
 */
export const countedFormSigsSql = (ws: string): string => `(select unnest(array_append(fp.also_sigs, fp.tag_sig)) from form_purposes fp where fp.workspace_id = ${ws} and fp.tag_sig is not null
    and fp.status in ('confirmed', 'estimated') and fp.purpose in ('contact', 'lead', 'signup'))`;

/** True when the form row `fp` holds the fingerprint `sig` (SQL): its first, or the same shape under other button words. */
export const formHoldsSigSql = (fp: string, sig: string): string => `(${fp}.tag_sig = ${sig} or ${sig} = any(${fp}.also_sigs))`;

/** The form events the tracker sends (form_start, form_submit, form_abandon). */
export const FORM_EVENT_KEYS = ['form_start', 'form_submit', 'form_abandon'] as const;

/**
 * CVL-619: true for an events_v2 row (alias `e`) that is a form event NOT counted as a form (countedFormSigsSql over the
 * workspace `ws`), so a read that takes the caller's event key adds `and not notACountedFormEventSql(...)` and a form
 * key counts only counted forms. Never NULL: "no fingerprint" is plainly not counted. The packages/db twin of
 * apps/web/form-purpose-sql.mjs notAFormEvent, held equal by its test.
 */
export const notACountedFormEventSql = (e: string, ws: string): string =>
  `(${e}.event_key in ('form_start', 'form_submit', 'form_abandon') and not coalesce(${e}.properties->>'form_sig' in ${countedFormSigsSql(ws)}, false))`;

/** The forms the tag named (0351), by any fingerprint they hold (the first, or another wording's). */
export async function tagForms(db: Pick<PgDriver, 'query'>, ws: string, sigs: readonly string[]): Promise<Map<string, MatchableForm>> {
  const out = new Map<string, MatchableForm>();
  if (sigs.length === 0) return out;
  const rows = await db.query<{ sig: string; action_host: string | null; self_action: boolean; inputs: string[]; status: string; purpose: FormPurpose | null }>(
    `select s.sig, fp.action_host, fp.self_action, fp.inputs, fp.status, fp.purpose
       from form_purposes fp cross join lateral unnest(array_append(fp.also_sigs, fp.tag_sig)) s(sig)
      where fp.workspace_id = $1 and fp.tag_sig is not null and s.sig = any($2::text[])`,
    [ws, [...new Set(sigs)]],
  );
  for (const r of rows) out.set(r.sig, { actionHost: r.action_host, selfAction: r.self_action, inputs: r.inputs, status: r.status, purpose: r.purpose });
  return out;
}

/** One request's form reads at ingest, keyed by workspace + fingerprint: the form, none, or a read that failed. */
export type FormReadCache = Map<string, Promise<MatchableForm | null | 'failed'>>;

/**
 * Whether one form event takes the funnel's Intent step at ingest (CVL-403, owner 2026-10-21). The step is stored once
 * and never re-read, so only what is settled takes it away: an event with no fingerprint (an old tag copy) never
 * counts, and a form named as something that is not a form (Confirmed or Estimated, not Contact / Lead / Sign-up) does
 * not. A form nobody has named yet keeps the step — it may still be named Contact. A read that fails keeps it too: a
 * database hiccup must not drop a real enquiry from its funnel step for good. A form is read at most once per request.
 */
export async function formEventIsIntent(
  db: Pick<PgDriver, 'query'>, ws: string, props: Record<string, unknown>, cache?: FormReadCache,
): Promise<boolean> {
  const sig = typeof props.form_sig === 'string' && /^[0-9a-f]{8}$/.test(props.form_sig) ? props.form_sig : null;
  if (!sig) return false;
  const ck = `${ws}:sig:${sig}`;
  let read = cache?.get(ck);
  if (!read) {
    read = tagForms(db, ws, [sig]).then((m) => m.get(sig) ?? null, (error) => {
      console.error(`form purpose: ingest read for ${ws} failed, counted as intent: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
      return 'failed' as const;
    });
    cache?.set(ck, read);
  }
  const own = await read;
  if (own === 'failed' || !own || (own.status !== 'confirmed' && own.status !== 'estimated')) return true;
  return countsAsForm(own.status, own.purpose);
}

const hasForms = async (db: Pick<PgDriver, 'query'>, ws: string) =>
  (await db.query("select 1 from form_purposes where workspace_id = $1 and (pages > 0 or source = 'tag') limit 1", [ws])).length > 0;

/**
 * The funnel suggester's form ladder: distinct sessions and events per form event key over its window, counting only
 * forms that count (CVL-403: named Contact, Lead or Sign-up — countedFormSigsSql, the rule every report reads). Null
 * when the site has no forms read yet — the caller keeps its plain count.
 */
export async function intentFormSessions(
  db: Pick<PgDriver, 'query'>,
  ws: string,
  keys: readonly string[],
  window: { windowDays: number; now: string | null },
): Promise<Array<{ eventKey: string; sessions: number; events: number }> | null> {
  const formKeys = keys.filter((k) => (FORM_EVENT_KEYS as readonly string[]).includes(k));
  if (formKeys.length === 0 || !(await hasForms(db, ws))) return null;
  return db.query<{ eventKey: string; sessions: number; events: number }>(
    `select e.event_key as "eventKey", count(distinct e.session_id)::int as sessions, count(*)::int as events
       from events_v2 e
      where e.workspace_id = $1 and e.event_key = any($4::text[]) and e.is_internal = false
        and e.occurred_at >= coalesce($3::timestamptz, now()) - ($2 || ' days')::interval
        and e.received_at >= coalesce($3::timestamptz, now()) - ($2 || ' days')::interval - interval '5 minutes'
        and e.occurred_at <= coalesce($3::timestamptz, now())
        and coalesce(e.properties->>'form_sig' in ${countedFormSigsSql('$1')}, false)
      group by 1`,
    [ws, String(window.windowDays), window.now, formKeys],
  );
}
