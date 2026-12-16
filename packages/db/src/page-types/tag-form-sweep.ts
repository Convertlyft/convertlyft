import type { PgDriver } from '../driver';
import type { VendorCall, VendorCallFacts } from '../vendor-calls';
import { FORM_PURPOSE_FEATURE, FORM_RETRY_DAYS } from './form-store';
import { askFormPurpose, formReading, INTENT_PURPOSES, type AskFormPurpose, type DistinctForm, type FormPurpose } from './forms';
import { pagePathKey } from './path-key';
import { applySharedNames, type FormDesc } from './tag-forms';

/**
 * FORMS S2 — THE MODEL NAMES WHAT THE RULES COULD NOT (owner-approved 2026-10-16).
 *
 * A form the tag found (form_purposes.source = 'tag') that is still Not sorted yet is asked PT25's one
 * closed question (forms.ts askFormPurpose), through the same metered client, billed to Convertlyft
 * under feature `form-purpose`. The question shows only what PT25 shows: where the form sits, where it
 * sends, the field TYPES and closed button codes — never a field name, a label, a page title or a value.
 *
 * Honesty: PT25's formReading (an answer no form fact supports is Needs you) plus one rule more — the
 * model alone never puts a form INTO the counts (CVL-403, owner 2026-10-21: only a form named Contact, Lead
 * or Sign-up counts). An answer that would count it with no rule behind it is Needs you, so the owner
 * decides with one click and nothing is added to Started / Sent on a guess. The one answer the model may give
 * alone is "other" (owner 2026-11-11, formReading): it names nothing countable and only takes the form out of
 * the counts, so it is Estimated and the owner is not asked. The owner's word still changes it.
 * A form is asked once, then again only after FORM_RETRY_DAYS (asked_at).
 */

const BUTTON_CODES: Array<[RegExp, string]> = [
  [/subscri/, 'subscribe'], [/quote/, 'get_quote'], [/\bbook\b/, 'book_now'], [/contact/, 'contact_us'], [/sign ?up|register/, 'sign_up'],
  [/trial/, 'start_trial'], [/checkout/, 'checkout'], [/buy/, 'buy_now'], [/add to (cart|bag|basket)/, 'add_to_cart'],
];

/**
 * A shop's product filters, named by where they are used (owner 2026-10-17): a GET form that sends to
 * no address of its own (or to a /collections or /search page), with five or more fields and none of
 * email, password or phone, used only on search and collection pages. Shopify's filter forms change
 * their fields with every result list, so each list is a new fingerprint — measured on
 * [removed when published: a note that named a real site or a private business detail]
 * (`FacetFiltersForm`). This is a form fact, not the model's guess, so it may take the form out of
 * the counts. `paths`: the page keys its events came from.
 */
const LISTING_PAGE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:search|collections)(?:\/|$)/i;
export function listingFilter(d: FormDesc | null, paths: readonly string[]): boolean {
  if (!d || d.m !== 'get' || paths.length === 0) return false;
  if (d.a !== '' && !LISTING_PAGE.test(d.a)) return false;
  if (d.f.length < 5 || d.f.some((x) => /^(email|password|tel):/.test(x))) return false;
  return paths.every((p) => LISTING_PAGE.test(p));
}

/**
 * A shop's product form, named by where it is used (owner 2026-10-17): a form with no address of its
 * own, three or more fields and none of email, password or phone, used only on /products/ pages —
 * [removed when published: a note that named a real site or a private business detail]
 */
const PRODUCT_PAGE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/[^/]+$/i;
export function productPageForm(d: FormDesc | null, paths: readonly string[]): boolean {
  if (!d || d.a !== '' || paths.length === 0) return false;
  if (d.f.length < 3 || d.f.some((x) => /^(email|password|tel):/.test(x))) return false;
  return paths.every((p) => PRODUCT_PAGE.test(p));
}

interface TagRow {
  workspace_id: string; fingerprint: string; tag_sig: string; also_sigs: string[]; action_host: string | null; self_action: boolean;
  method: 'get' | 'post'; inputs: string[]; cart_add: boolean; descriptor: FormDesc | null;
}

/** One pass: up to `limit` unnamed tag forms across every site, asked once each. */
export async function sweepTagForms(
  db: Pick<PgDriver, 'query'>,
  deps: { ask?: AskFormPurpose; recordCall?: (c: VendorCall) => unknown },
  limit = 20,
): Promise<{ asked: number; estimated: number; needsYou: number; costUsd: number; shared: number }> {
  // CVL-403: first, names owners agreed on across sites reach every held form with the same bits.
  const out = { asked: 0, estimated: 0, needsYou: 0, costUsd: 0, shared: await applySharedNames(db) };
  if (!deps.ask) return out;
  // CVL-403: the model is asked once per bit pattern, not once per form — an answer for the same bits (this pass, or
  // any site within FORM_RETRY_DAYS) is reused.
  const answers = new Map<string, FormPurpose | null>();
  const rows = await db.query<TagRow>(
    `select workspace_id::text, fingerprint, tag_sig, also_sigs, action_host, self_action, method, inputs, cart_add, descriptor
       from form_purposes
      where source = 'tag' and status = 'not_sorted' and (asked_at is null or asked_at < now() - make_interval(days => $1))
      order by created_at limit $2`,
    [FORM_RETRY_DAYS, limit],
  );
  for (const r of rows) {
    const paths = (await db.query<{ path: string }>(
      `select path from events_v2 where workspace_id = $1 and event_key in ('form_start', 'form_submit', 'form_abandon')
          and received_at > now() - interval '30 days' and properties->>'form_sig' = any($2::text[]) and path is not null
        group by path order by count(*) desc limit 5`, [r.workspace_id, [r.tag_sig, ...r.also_sigs]])).map((p) => pagePathKey(p.path));
    const words = (r.descriptor?.b ?? []).join(' | ');
    const f: DistinctForm = {
      fingerprint: r.fingerprint, shared: paths.length >= 3, pages: paths.length ? paths : ['/'], actionHost: r.action_host,
      selfAction: r.self_action, method: r.method, inputs: r.inputs, cartAdd: r.cart_add,
      buttons: BUTTON_CODES.filter(([re]) => re.test(words)).map(([, code]) => code), buttonsWhere: 'page',
    };
    const calls: VendorCallFacts[] = [];
    let answer: FormPurpose | null = null;
    const byPlace = listingFilter(r.descriptor, paths) ? (['filter', 'listing_pages_only'] as const)
      : productPageForm(r.descriptor, paths) ? (['cart', 'product_pages_only'] as const) : null;
    if (byPlace) {
      out.estimated += 1;
      await db.query(
        `update form_purposes set status = 'estimated', purpose = $3, candidates = null, facts = $4::jsonb, not_sorted_reason = null,
                rules_purpose = $3, updated_at = now()
          where workspace_id = $1 and fingerprint = $2 and status = 'not_sorted'`,
        [r.workspace_id, r.fingerprint, byPlace[0], JSON.stringify({ [byPlace[0]]: [byPlace[1]] })],
      );
      continue;
    }
    const bits = (r.descriptor as { bits?: unknown } | null)?.bits;
    const known = typeof bits === 'string' ? answers.get(bits) ?? (await db.query<{ asked_purpose: FormPurpose }>(
      `select asked_purpose from form_purposes where descriptor->>'bits' = $1 and asked_purpose is not null
          and asked_at > now() - make_interval(days => $2) order by asked_at desc limit 1`, [bits, FORM_RETRY_DAYS]))[0]?.asked_purpose : undefined;
    if (known) answer = known;
    else {
      try {
        answer = await askFormPurpose(deps.ask, f, (c) => calls.push(c));
      } catch (error) {
        console.error(`form purpose (tag): ${r.workspace_id}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
      }
      out.asked += 1;
      if (typeof bits === 'string' && answer) answers.set(bits, answer);
    }
    for (const c of calls) {
      if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd) && c.costUsd > 0) out.costUsd += c.costUsd;
      await deps.recordCall?.({ ...c, workspaceId: r.workspace_id, feature: FORM_PURPOSE_FEATURE, billedTo: 'convertlyft',
        meta: { ...(c.meta ?? {}), form: r.fingerprint.slice(0, 16), source: 'tag' } });
    }
    let reading = formReading(f, answer);
    if (reading.status === 'estimated' && reading.purpose && INTENT_PURPOSES.has(reading.purpose) && reading.rulesPurpose !== reading.purpose) {
      reading = { ...reading, status: 'needs_you', purpose: null, candidates: [reading.purpose] };
    }
    if (reading.status === 'estimated') out.estimated += 1;
    else if (reading.status === 'needs_you') out.needsYou += 1;
    await db.query(
      `update form_purposes set status = $3, purpose = $4, candidates = $5::text[], facts = $6::jsonb, not_sorted_reason = $7,
              asked_purpose = $8, asked_at = now(), updated_at = now()
        where workspace_id = $1 and fingerprint = $2 and status = 'not_sorted'`,
      [r.workspace_id, r.fingerprint, reading.status, reading.purpose, reading.candidates, JSON.stringify(reading.facts),
        reading.status === 'not_sorted' ? 'not_read_yet' : null, answer],
    );
  }
  return out;
}
