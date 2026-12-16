import { createHash } from 'node:crypto';
import type { PgDriver } from '../driver';
import { bitsPurpose, formBits, platformPurpose } from './form-bits';
import { SHARED_FORM_SITES, type FormPurpose } from './forms';

/**
 * FORMS S1 — THE FORMS THE TAG SEES (owner-approved 2026-10-16, platform-wide; 0351 on PT25's 0327).
 *
 * ONE registry: form_purposes. The crawl adds the forms it reads (forms.ts / form-store.ts); the tag
 * adds every other form a visitor actually uses — an app's sign-in, a shop's collection filters,
 * Shopify's country picker — the first time ingest sees its fingerprint. Each is named here by the
 * shared rules (`classifyForm`, held to real-world markup by packages/db/tests/tag-forms.test.ts),
 * or left Not sorted yet for PT25's model question; the owner's correction in the Page types room
 * always wins. A tracked event then finds its form by the exact fingerprint (form_sig).
 *
 * The tag's description (never a value; email-, phone- and token-like words dropped in the tag and
 * again here):
 *   a  the action path, any id-like segment replaced by ':'
 *   h  the host it sends to when that is another site, else ''
 *   m  get or post
 *   w  words from the form's id, class and name
 *   f  each field as type:name:autocomplete
 *   b  the words on its buttons
 *   hv, l, r CVL-403: the platform's own hidden name=value pairs (Shopify form_type, contact[tags]), field labels and
 *      placeholders as words, and the role. Accepted and read by the server (platformPurpose, the bits). The tag sends
 *      hv (CVL-403 S1); l and r it does not send today. Measured held-out: +0.5 points.
 * hv, l and r are not in the fingerprint (form_sig), so a form keeps its fingerprint when the tag learns them.
 *
 * ONE FORM, ANY BUTTON WORDS (formShapeSig). The tag's form_sig covers the button words, so a translated site sent
 * one fingerprint per language for the same form. The server now knows a form by its SHAPE: a, h, m, w and f, never b.
 * The first fingerprint seen is the row's tag_sig; every later fingerprint of the same shape joins the row's also_sigs,
 * so one name (and one owner's answer) covers every language, and a new language adds no row. No tag change: the tag
 * keeps sending form_sig and form_desc as it does. The stored description keeps the button words first seen, so the
 * bits (which read them) do not move; a form still Not sorted yet takes the first later wording the rules can name.
 */
export interface FormDesc {
  a: string;
  h: string;
  m: 'get' | 'post';
  w: string[];
  f: string[];
  b: string[];
  l?: string[];
  hv?: string[];
  r?: string;
}

/** The hidden fields whose value is the platform's own label for the form (never a visitor's). */
const HIDDEN_KEEP = /^(form_type|contact\[tags\])=/;

/** The same scrub as the tag: a word like an email, a phone number or a token never reaches storage. */
const SCRUB = /@|\d{3,}|[0-9a-f]{12,}|[\w-]{25,}|^(sk|pk|tok)_/i;
const list = (v: unknown, n: number): unknown[] => (Array.isArray(v) ? v.slice(0, n) : []);

/** Every invisible or control character: format (Cf: the bidi overrides, isolates and marks, ZWSP, word joiner, soft
 *  hyphen, interlinear annotation and the TAG characters an LLM reads as hidden ASCII, review of #1974), control
 *  (Cc: C0, C1, DEL), private use (Co) and unassigned (Cn). Whitespace is kept for the split, which drops it anyway,
 *  and the zero-width joiner, which holds an emoji family together. */
const INVISIBLE = /(?![\s\u200d])[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu;
/** Half a character: a UTF-16 surrogate without its pair is never text (what String#toWellFormed would replace). */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** At most `max` characters (code points), whole graphemes only: a ZWJ family, a flag or a letter with its marks is
 *  kept whole or left out, never split. */
const cut = (s: string, max: number): string => {
  let out = '';
  let n = 0;
  for (const { segment } of GRAPHEMES.segment(s)) {
    const len = Array.from(segment).length;
    if (n + len > max) break;
    out += segment;
    n += len;
  }
  return out.trimEnd();
};

/** What the scrub reads (review of #1989): look-alikes folded (NFKC: ＠ ﹫ to @, full-width digits and letters to
 *  ASCII), and the marks, fillers and blanks that render as nothing removed (U+034F, U+0301…, Hangul fillers, the
 *  Braille blank), so none of them can split a number, a run or a key prefix past SCRUB. Never what is stored. */
const skeleton = (s: string): string => s.normalize('NFKC').replace(/[\p{M}\u115F\u1160\u3164\uFFA0\u2800]/gu, '');
/** SCRUB's server-side half for words, on the skeleton (the tag's SCRUB is ASCII and stays as it ships): an email
 *  (any @), three digits in a row in any script, and a phone written in groups (7+ digits with spaces, dots, dashes,
 *  brackets or a plus between them). */
const WORD_PII = /@|\p{Nd}{3,}|(?:\p{Nd}[\s().+-]*){7,}/u;

/** CVL-727 (review of #1974): a word of the form's description (its w, f and l), cleaned as buttonLabel cleans one:
 *  no half character and no invisible or control character, scrubbed AFTER that, on its skeleton (so neither an
 *  invisible character nor a look-alike can hide a token from the scrub), lower case, at most `max` characters, never
 *  half a grapheme. */
const word = (s: unknown, max: number): string => {
  if (typeof s !== 'string') return '';
  const clean = s.replace(LONE, '').replace(INVISIBLE, '');
  const skel = skeleton(clean);
  return SCRUB.test(skel) || WORD_PII.test(skel) ? '' : cut(clean.toLowerCase(), max);
};

/** A button's words as the tag cleans them: no word with a number in any script (ASCII, Arabic-Indic, full-width,
 *  circled, superscript, fractions, Roman), an email, a token or a long run; no invisible or control character; lower case; 32
 *  characters at most, never half a character and never half a grapheme (a ZWJ family, a flag). Also
 *  applied wherever a stored label is shown (cvl_checkout_health by_button), since anyone with a site key can send one. */
export function buttonLabel(s: unknown): string {
  if (typeof s !== 'string') return '';
  // CVL-564 (review of #1729): \p{N}, every number in every script (circled ①, superscript ², ½, Roman Ⅻ), not only
  // decimal digits; half characters out first; cut by grapheme.
  const words = s.replace(LONE, '').replace(INVISIBLE, '').split(/\s+/).filter((x) => x && !/\p{N}/u.test(x) && !SCRUB.test(x)).join(' ').toLowerCase();
  return cut(words, 32);
}

/** The tag's description, checked and scrubbed again at the trust boundary; null when it is not one. */
export function cleanFormDesc(raw: unknown): FormDesc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    a: typeof r.a === 'string' ? r.a.slice(0, 200).split('/').map((s) => (SCRUB.test(s) ? ':' : s)).join('/') : '',
    h: typeof r.h === 'string' && /^[a-z0-9.-]{1,253}$/i.test(r.h) && !SCRUB.test(r.h) ? r.h.toLowerCase().replace(/^www\./, '') : '',
    m: r.m === 'post' ? 'post' : 'get',
    w: list(r.w, 6).map((s) => word(s, 32)).filter(Boolean),
    f: list(r.f, 24).map((s) => (typeof s === 'string' ? s.split(':').slice(0, 3).map((p) => word(p, 32)).join(':') : '')).filter(Boolean),
    b: list(r.b, 3).map(buttonLabel),
    ...(Array.isArray(r.l) ? { l: list(r.l, 16).map((s) => word(s, 32)).filter(Boolean) } : {}),
    ...(Array.isArray(r.hv) ? { hv: list(r.hv, 4).filter((s): s is string => typeof s === 'string' && HIDDEN_KEEP.test(s))
      .map((s) => s.toLowerCase().slice(0, 40)).filter((s) => !SCRUB.test(s.split('=')[1] ?? '')) } : {}),
    ...(r.r === 'search' ? { r: 'search' } : {}),
  };
}

/** Fingerprints one form may hold besides its first (a language, a "Sending…" button). Anyone with a site key can send
 *  one, so the list is capped; past the cap a new wording's events find no form (not counted, as an unknown form). */
export const ALSO_SIGS_MAX = 100;

/**
 * A form's shape: everything the tag describes except its button words (b), which change with the language. The same
 * form in two languages has one shape. The SQL twin is the carry-over migration's shape expression (form_shape_identity),
 * held equal by packages/db/tests/tag-forms-shape.test.ts. U+001E and U+001F never survive the scrub (word), so the
 * joins are unambiguous.
 */
export function formShapeSig(d: FormDesc): string {
  return createHash('md5').update([d.a, d.h, d.m, d.w.join('\u001f'), d.f.join('\u001f')].join('\u001e')).digest('hex');
}

const field = (f: string) => {
  const [type = '', name = '', ac = ''] = f.split(':');
  return { type, name, ac };
};

/**
 * What a form is for, from its description alone; null when nothing is sure (PT25 asks the model).
 * CVL-403 order: the platform's own word → what the markup proves (certainPurpose) → the trained bits (form-bits.ts,
 * [removed when published: a note that named a real site or a private business detail]
 * held-out public forms they were right far less often, and their loose words would put forms into the counts.
 */
export function classifyForm(d: FormDesc): FormPurpose | null {
  return platformPurpose(d) ?? certainPurpose(d) ?? bitsPurpose(d);
}

/** The hand rules alone, as before CVL-403 — for the history relabel, whose stored metadata has no names for the bits. */
export function classifyFormByRules(d: FormDesc): FormPurpose | null {
  return rulesPurpose(d);
}

/** The few things a form's markup proves outright (CVL-403: before the trained bits). */
function certainPurpose(d: FormDesc): FormPurpose | null {
  const fields = d.f.map(field);
  const typed = fields.filter((x) => !/^(hidden|checkbox|radio)$/.test(x.type));
  const names = fields.map((x) => x.name);
  const has = (re: RegExp) => names.some((n) => re.test(n));
  if (/\/localization\b/.test(d.a)) return 'picker';
  // A shop's filter fields name themselves (Shopify filter.v.* / filter.p.*, sort_by).
  if (has(/^(filter\.|sort_by$|sort$)/)) return 'filter';
  // Add to cart before checkout: Magento's sends to /checkout/cart/add/….
  if (/\/cart\/add\b|\/cart(\/(change|update))?(\.js)?\/?$/.test(d.a) || (has(/^id$/) && (has(/^(quantity|selling_plan)$/) || /add to (cart|bag|basket)|buy/.test(d.b.join(' | '))))) return 'cart';
  if (fields.some((x) => /^cc-/.test(x.ac)) || /\/(checkout|payment)s?\b/.test(d.a)) return 'checkout';
  // An email tool's own form or a shop's newsletter tag names itself (its class, field names or Shopify's contact[tags]).
  if (has(/^contact\[tags\]$/) || /newsletter|subscri|mailchimp|mc-embedded|klaviyo|omnisend/.test(`${d.w.join(' ')} ${d.a} ${names.join(' ')}`)) return 'newsletter';
  const buttons = d.b.join(' | ');
  // A short email box whose button subscribes (the CF7 answer key calls many of these "contact": the hand rule wins).
  if (typed.length <= 2 && typed.some((x) => x.type === 'email') && /subscri|newsletter|abonn|keep me|notify/.test(buttons)) return 'newsletter';
  // Passwords: two, or a new-password field, is Sign-up; one current-password field is Log-in. Anything else with a
  // password is left to the trained bits (a register form's button words vary too much).
  const passwords = fields.filter((x) => x.type === 'password');
  if (passwords.length >= 2 || passwords.some((x) => x.ac === 'new-password')) return 'signup';
  if (passwords.length === 1 && (passwords[0]!.ac === 'current-password' || /log ?in|sign ?in|continue/.test(buttons))) return 'login';
  if (!d.b.length && typed.length && typed.every((x) => /^(number|range)$/.test(x.type))) return 'calculator';
  if (typed.length === 1 && (typed[0]!.type === 'url' || typed[0]!.ac === 'url')) return 'other';
  if (!typed.length && /\b(google|github|apple|microsoft|facebook|linkedin|sso)\b/.test(buttons)) return 'login';
  return null;
}

/** The hand rules (Forms S1, 2026-10-16), unchanged — since CVL-403 they name only the frozen history rows. */
function rulesPurpose(d: FormDesc): FormPurpose | null {
  const fields = d.f.map(field);
  const typed = fields.filter((x) => !/^(hidden|checkbox|radio)$/.test(x.type));
  const names = fields.map((x) => x.name);
  const words = `${d.w.join(' ')} ${d.a}`;
  const buttons = d.b.join(' | ');
  const has = (re: RegExp) => names.some((n) => re.test(n));
  const passwords = fields.filter((x) => x.type === 'password').length;

  if (/\/localization\b/.test(d.a) || has(/^(country_code|locale_code|language_code|currency_code)$/)) return 'picker';
  if (fields.some((x) => /^cc-/.test(x.ac)) || /\/(checkout|payment)s?\b/.test(d.a)) return 'checkout';
  if (/\/cart(\/(add|change|update))?(\.js)?\/?$/.test(d.a) || (has(/^id$/) && (has(/^(quantity|selling_plan)$/) || /add to (cart|bag|basket)|buy/.test(buttons)))) return 'cart';
  if (has(/^(filter\.|sort_by$|sort$)/) || /\b(filter|facet)s?\b/.test(words)) return 'filter';
  if (/\/search\b/.test(d.a) || fields.some((x) => x.type === 'search') || (typed.length <= 2 && has(/^(q|s|query|search|keyword|keywords)$/))) return 'search';
  if (has(/^contact\[tags\]$/) || /newsletter|subscri|mailchimp|mc-embedded|klaviyo|omnisend/.test(`${words} ${names.join(' ')} ${buttons}`)) return 'newsletter';
  if (passwords >= 2 || (passwords && /sign ?up|register|create|join|get started/.test(buttons)) || /sign-?up|register/.test(words)) return 'signup';
  if (passwords || /sign-?in|log-?in/.test(words)) return 'login';
  if (!d.b.length && typed.length && typed.every((x) => /^(number|range)$/.test(x.type))) return 'calculator';
  const asks = `${words} ${buttons}`;
  const reaches = fields.some((x) => x.type === 'textarea') || typed.some((x) => /^(email|tel)$/.test(x.type));
  if (reaches && /quote|enquir|inquir|book|appointment|request|callback|call back|demo/.test(asks)) return 'lead';
  if (fields.some((x) => x.type === 'textarea') || (reaches && /contact|message|send|submit/.test(asks))) return 'contact';
  return null;
}

/** The crawler's field types for a description (PT4 pageFacts.forms), so 0327's columns and the shape fallback read it. */
function crawlInputs(d: FormDesc): string[] {
  const out = new Set<string>();
  for (const { type, ac } of d.f.map(field)) {
    if (/^cc-/.test(ac)) out.add('cc');
    else if (/^(password|email|tel|date|datetime-local|number|file|search)$/.test(type)) out.add(type);
  }
  return [...out].sort();
}

/**
 * Ingest, at a form event: a form the registry does not hold yet becomes a row (source 'tag'), named
 * by the rules at first sight (Estimated) or Not sorted yet for the model. A held form is untouched:
 * no rule here ever overwrites a reading, a model answer or anyone's correction.
 */
/** An ad pixel's sending form (Meta's /tr/): never a visitor's form (the tag skips it too; older tags may not). */
export function pixelForm(d: FormDesc): boolean {
  return /^\/tr\/?$/.test(d.a) && (d.h === '' || /(^|\.)facebook\.com$/.test(d.h));
}

/** No other row of the site holds the incoming shape (inside recordTagForm's upsert: `t` the held row). */
const SHAPE_FREE = `not exists (select 1 from form_purposes x where x.workspace_id = t.workspace_id and x.shape_sig = excluded.shape_sig)`;

export async function recordTagForm(
  db: Pick<PgDriver, 'query'>, workspaceId: string, sig: string, d: FormDesc, purpose: FormPurpose | null = classifyForm(d),
  opts: { history?: boolean } = {},
): Promise<void> {
  if (!/^[0-9a-f]{8}$/.test(sig)) return;
  if (pixelForm(d)) return;
  // CVL-403: a live form carries its bits (the shared memory and the sweep read them); a history-relabel row does not —
  // its stored metadata has no field names, so its bits would be blind, and history rows are frozen (and keep no shape).
  const bits = opts.history ? null : formBits(d);
  const shape = opts.history ? null : formShapeSig(d);
  const descriptor = JSON.stringify(bits ? { ...d, bits } : d);
  // A fingerprint that is no row's first (one indexed read, the usual event stops here): the same shape under another
  // fingerprint (other button words) means this one joins that form. A row of its own (stored before the shape was
  // known) is left to the upsert below; the carry-over migration merges those.
  // ponytail: the second read scans the site's form rows (also_sigs has no index); index it if a site holds 10k+ forms.
  if (shape && (await db.query('select 1 from form_purposes where workspace_id = $1 and tag_sig = $2', [workspaceId, sig])).length === 0) {
    const [other] = await db.query<{ fingerprint: string; held: boolean }>(
      `select fingerprint, $2 = any(also_sigs) as held from form_purposes
        where workspace_id = $1 and ($2 = any(also_sigs) or shape_sig = $3)
        order by 2 desc limit 1`,
      [workspaceId, sig, shape],
    );
    if (other?.held) return;
    if (other) {
      await db.query(
        `update form_purposes set also_sigs = array_append(also_sigs, $3)
          where workspace_id = $1 and fingerprint = $2 and not ($3 = any(also_sigs)) and cardinality(also_sigs) < $4`,
        [workspaceId, other.fingerprint, sig, ALSO_SIGS_MAX],
      );
      // A form nothing has named yet takes the first wording the rules can name (its first visitor read another language).
      // A name already held never moves here.
      if (purpose) {
        await db.query(
          `update form_purposes set status = 'estimated', purpose = $3, not_sorted_reason = null, rules_purpose = $3, cart_add = $4,
                  descriptor = $5::jsonb, updated_at = now()
            where workspace_id = $1 and fingerprint = $2 and status = 'not_sorted'`,
          [workspaceId, other.fingerprint, purpose, purpose === 'cart', descriptor],
        );
      }
      return;
    }
  }
  // A held form's description is refreshed when the tag sends something it did not before (an empty hv is not news),
  // or when the row has no bits yet (stored before CVL-403). Its NAME never moves here: renaming held forms is the
  // controlled backfill's job. Review of #1977: an event with no hv (a tag cached from before hv, an open tab) never
  // wipes a stored hv, or the row would flip platform-named off and on and the shared memory could rename it.
  // ponytail: so a form whose platform words are later removed keeps its last hv; a correction can still rename it.
  // A row stored before the shape was known takes it here, when no other row of the site holds it (two such rows of
  // one shape wait for the carry-over migration to merge them).
  // Two wordings of one new form arriving at once: the second insert fails on the shape index and its caller logs it
  // (ingest: "costs the form's name, never the event"); its next event joins the row.
  const rows = await db.query<{ inserted: boolean }>(
    `insert into form_purposes as t (workspace_id, fingerprint, shared, action_host, self_action, method, inputs, cart_add,
                                status, purpose, not_sorted_reason, rules_purpose, source, tag_sig, descriptor, shape_sig)
     values ($1, $2, false, $3, $4, $5, $6::text[], $7, $8, $9, $10, $9, 'tag', $11, $12::jsonb, $13)
     on conflict (workspace_id, fingerprint) do update
       set descriptor = case when jsonb_array_length(coalesce(excluded.descriptor->'hv', '[]'::jsonb)) = 0 and t.descriptor ? 'hv'
                             then excluded.descriptor || jsonb_build_object('hv', t.descriptor->'hv') else excluded.descriptor end,
           shape_sig = coalesce(t.shape_sig, (select excluded.shape_sig where ${SHAPE_FREE})),
           updated_at = now()
     where (t.descriptor - 'bits' - 'hv') is distinct from (excluded.descriptor - 'bits' - 'hv')
        or (jsonb_array_length(coalesce(excluded.descriptor->'hv', '[]'::jsonb)) > 0 and t.descriptor->'hv' is distinct from excluded.descriptor->'hv')
        or (excluded.descriptor ? 'bits' and not coalesce(t.descriptor ? 'bits', false))
        or (t.shape_sig is null and excluded.shape_sig is not null and ${SHAPE_FREE})
     returning (xmax = 0) as inserted`,
    [workspaceId, createHash('sha256').update(`tag:${sig}`).digest('hex'), d.h || null, !d.h, d.m, crawlInputs(d), purpose === 'cart',
      purpose ? 'estimated' : 'not_sorted', purpose, purpose ? null : 'not_read_yet', sig, descriptor, shape],
  );
  // The platform's own word is certain: a shared name never overrides it.
  if (bits && rows[0]?.inserted && !platformPurpose(d)) await applySharedName(db, workspaceId, sig, bits);
}

/** CVL-403: owners on this many sites named the same bits the same way, and none named them otherwise. */
export const SHARED_SITES = SHARED_FORM_SITES;

/**
 * The bits owners agreed on: confirmed as one purpose (by a person or an app) on SHARED_SITES sites or more, and
 * confirmed as nothing else anywhere. `$1` = SHARED_SITES; `bitsParam` narrows it to one bit string.
 */
const agreedBitsSql = (bitsParam?: string) => `
  select descriptor->>'bits' bits, min(purpose) purpose from form_purposes
   where status = 'confirmed' and set_by in ('you', 'teammate', 'app') and descriptor ? 'bits'${bitsParam ? ` and descriptor->>'bits' = ${bitsParam}` : ''}
   group by 1 having count(distinct purpose) = 1 and count(distinct workspace_id) >= $1`;
/** A row its platform named (Shopify's form_type): the shared memory never renames it. */
const PLATFORM_NAMED = `exists (select 1 from jsonb_array_elements_text(coalesce(t.descriptor->'hv', '[]'::jsonb)) x where x like 'form_type=%')`;

/**
 * CVL-403 shared memory, for a new form: when owners agreed on its bits, it takes that name, Estimated, with the why
 * "site owners named this same form this way on 3 or more sites". An answer on one site helps every site.
 */
export async function applySharedName(db: Pick<PgDriver, 'query'>, workspaceId: string, sig: string, bits: string): Promise<void> {
  // [removed when published: a note that named a real site or a private business detail]
  await db.query(
    `with agreed as (${agreedBitsSql('$4')})
     update form_purposes t set status = 'estimated', purpose = a.purpose, not_sorted_reason = null, candidates = null,
            facts = jsonb_build_object(a.purpose, jsonb_build_array('named_on_other_sites')), updated_at = now()
       from agreed a
      where t.workspace_id = $2 and (t.tag_sig = $3 or $3 = any(t.also_sigs)) and t.set_by = 'system' and t.status <> 'confirmed' and not ${PLATFORM_NAMED}`,
    [SHARED_SITES, workspaceId, sig, bits],
  );
}

/**
 * The same for forms already held: every system-named form (not confirmed, not named by its platform, not a frozen
 * history row — those carry no bits) whose bits owners agreed on takes that name. Run by the hourly form sweep, so a
 * third site's confirmation reaches every site within the hour.
 */
export async function applySharedNames(db: Pick<PgDriver, 'query'>): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `with agreed as (${agreedBitsSql()}),
     moved as (
       update form_purposes t set status = 'estimated', purpose = a.purpose, not_sorted_reason = null, candidates = null,
              facts = jsonb_build_object(a.purpose, jsonb_build_array('named_on_other_sites')), updated_at = now()
         from agreed a
        where t.descriptor->>'bits' = a.bits and t.set_by = 'system' and t.status <> 'confirmed' and t.purpose is distinct from a.purpose
          and not ${PLATFORM_NAMED}
        returning 1)
     select count(*)::int n from moved`,
    [SHARED_SITES],
  );
  return rows[0]?.n ?? 0;
}
