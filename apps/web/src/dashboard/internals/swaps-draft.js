// The New swap panel's answers, and a saved swap read back in the owner's own
// words (app audit 2026-09-30, 05-grow/swaps). Pure: pinned by
// apps/web/tests/swaps-draft.test.ts.
//
// "WHO SEES IT" IS A REQUIRED CHOICE. `who` starts null and a draft without an
// answer is refused here: everybody is never assumed (the server refuses an
// absent audience too — 0140_swaps.sql: an empty array is everybody, and is not
// the same thing as a missing rule). "Everyone on that page" sends [] on
// purpose; "Only some people" with no rule is refused, never widened.
import { CHANNEL } from './liveSteps';
import { CHANGE_KINDS, MAX_TERMS, PAGE_KINDS, TERM_OPS } from './swaps-logic';

/** The utm terms in words, keeping the code an ad tool shows in brackets. */
const TERM_WORDS = {
  utm_source: 'The campaign source on the link (utm_source)',
  utm_medium: 'The campaign medium on the link (utm_medium)',
  utm_campaign: 'The campaign name on the link (utm_campaign)',
};
const OPTION_WORDS = { device: { mobile: 'phone-sized', tablet: 'tablet-sized', desktop: 'desktop-sized' } };

export const termLabel = (term) => TERM_WORDS[term?.id] ?? term?.label ?? term?.id ?? '';

/** An option in the words Analytics already uses — never a raw id. */
export function optionLabel(termId, value) {
  if (termId === 'channel') return CHANNEL[value] ?? String(value ?? '').replace(/_/g, ' ');
  return OPTION_WORDS[termId]?.[value] ?? String(value ?? '').replace(/_/g, ' ');
}

/** A choice is or is not; free text can also contain or start with. */
export const opsFor = (term) => (term?.options ? TERM_OPS.slice(0, 2) : TERM_OPS);

/* ------------------------------------------------------------------------- *
 * The draft
 * ------------------------------------------------------------------------- */

export const emptyDraft = () => ({
  id: null,
  name: '',
  page_kind: 'any',
  page_value: '',
  part: 'h1',
  element_selector: '',
  change_kind: 'text',
  change_value: '',
  who: null,
  audience: [],
});

export function draftFromRow(row) {
  const audience = (row?.audience ?? []).map((t) => ({ ...t }));
  const h1 = row?.element_selector === 'h1';
  return {
    id: row?.id ?? null,
    name: row?.name ?? '',
    page_kind: row?.page_kind ?? 'any',
    page_value: row?.page_value ?? '',
    part: h1 ? 'h1' : 'other',
    element_selector: h1 ? '' : row?.element_selector ?? '',
    change_kind: row?.change_kind ?? 'text',
    change_value: row?.change_value ?? '',
    who: audience.length ? 'some' : 'all',
    audience,
  };
}

/** Where, in words: "every page", "your homepage (/)", "pages that start with /blog". */
export function pageWords(kind, value) {
  if (kind === 'any') return 'every page';
  const v = String(value ?? '').trim();
  if (kind === 'prefix') return `pages that start with ${v}`;
  return v === '/' ? 'your homepage (/)' : v;
}

export const partWords = (selector) => (selector === 'h1' ? 'the main headline (h1)' : `the part of the page at ${selector}`);

/** The name, written from the answers — so it can never be the reason a save fails. */
export function autoName(d) {
  const part = d.part === 'h1' ? 'Main headline' : 'Swap';
  const rules = d.audience ?? [];
  const one = rules[0];
  const who = d.who === 'all'
    ? 'everyone'
    : rules.length === 1 && one.t === 'channel' && one.op === 'is' && one.v
      ? `people from ${optionLabel('channel', one.v)}`
      : 'some people';
  return `${part} on ${pageWords(d.page_kind, d.page_value)} for ${who}`;
}

/**
 * What the server would refuse, asked here so a person is told before the
 * request rather than after it. THE SERVER IS STILL THE GATE — this does NOT
 * re-implement the content rules (prices, stock, legal wording, markup): those
 * live in one place and are why `refusal_notes` is published.
 *
 * `enabled` rides a create only ("Save and switch on" / "Save, keep it off");
 * an edit never sends it — switching has its own call.
 */
export function readDraft(draft, { enabled } = {}) {
  const kind = PAGE_KINDS.find((k) => k.id === draft?.page_kind);
  if (!kind) return { ok: false, field: 'page_value', because: 'That is not a way we can match a page.' };
  const pageValue = String(draft?.page_value ?? '').trim();
  if (kind.id !== 'any' && pageValue === '') {
    return { ok: false, field: 'page_value', because: 'Say which page, or choose Every page.' };
  }
  const selector = draft?.part === 'h1' ? 'h1' : String(draft?.element_selector ?? '').trim();
  if (selector === '') {
    return { ok: false, field: 'element_selector', because: 'Say where it is on the page, or choose The main headline.' };
  }
  if (!CHANGE_KINDS.some((c) => c.id === draft?.change_kind)) {
    return { ok: false, field: 'change_value', because: 'That is not something we can change on a page.' };
  }
  const changeValue = String(draft?.change_value ?? '').trim();
  if (changeValue === '') return { ok: false, field: 'change_value', because: 'Say what it should say instead.' };

  if (draft?.who !== 'all' && draft?.who !== 'some') {
    return { ok: false, field: 'who', because: 'Say who sees it: everyone on that page, or only some people.' };
  }
  const audience = draft.who === 'all' ? [] : Array.isArray(draft.audience) ? draft.audience : [];
  if (draft.who === 'some') {
    if (audience.length === 0) {
      return { ok: false, field: 'audience', because: 'Add a rule to say who sees it, or choose Everyone on that page.' };
    }
    if (audience.length > MAX_TERMS) {
      return { ok: false, field: 'audience', because: `A swap can have up to ${MAX_TERMS} rules. More than that and nobody can tell who it is for.` };
    }
    for (const term of audience) {
      if (!term?.t || !TERM_OPS.some((o) => o.id === term.op) || String(term.v ?? '').trim() === '') {
        return { ok: false, field: 'audience', because: 'Finish each rule: what it looks at, and the value.' };
      }
    }
  }

  const named = String(draft?.name ?? '').trim();
  const body = {
    action: 'save',
    ...(draft.id ? { id: draft.id } : {}),
    name: named || autoName({ ...draft, audience }),
    page_kind: kind.id,
    page_value: kind.id === 'any' ? '' : pageValue,
    element_selector: selector,
    change_kind: draft.change_kind,
    change_value: changeValue,
    // AN EMPTY LIST IS SENT, NOT OMITTED: it is how "everybody" is said on purpose.
    audience: audience.map((t) => ({ t: t.t, op: t.op, v: String(t.v).trim() })),
  };
  if (!draft.id && typeof enabled === 'boolean') body.enabled = enabled;
  return { ok: true, body };
}

/** The server names 'element', 'change' or 'audience'; the panel's fields. */
export function formField(serverField) {
  return { element: 'element_selector', change: 'change_value', audience: 'audience' }[serverField] ?? null;
}

/* ------------------------------------------------------------------------- *
 * A saved swap, read back
 * ------------------------------------------------------------------------- */

/** Who a swap is for, as people. One rule reads as a sentence; several are counted. */
export function whoWords(audience) {
  const a = audience ?? [];
  if (a.length === 0) return 'Everyone on that page';
  if (a.length > 1) return `People who match all ${a.length} rules`;
  const { t, op, v } = a[0];
  const neg = op === 'is_not';
  const val = optionLabel(t, v);
  switch (t) {
    case 'channel': return `People who ${neg ? 'did not come' : 'came'} from ${val}`;
    case 'device': return neg ? `People on a window that is not ${val}` : `People on a ${val} window`;
    case 'ad_click': return (v === 'yes') !== neg ? 'People who arrived from an ad click' : 'People who did not arrive from an ad click';
    case 'seen_before': return (v === 'yes') !== neg ? 'People who have been here before' : 'People here for the first time';
    case 'referrer_domain': return `People ${neg ? 'not ' : ''}sent by ${val}`;
    case 'landing_path': return `People ${neg ? 'not ' : ''}on ${val}`;
    case 'did_event': return `People who have ${neg ? 'not ' : 'already '}done “${val}”`;
    default: {
      const opWord = TERM_OPS.find((o) => o.id === op)?.label ?? op;
      return `People whose ${termLabel({ id: t }).replace(/^The /, '').toLowerCase()} ${opWord} “${val}”`;
    }
  }
}

/** "Where: …", "People who came from Social see:", "“…”", "Everyone else sees the page as it is." */
export function readback(row, _terms) {
  const audience = row?.audience ?? [];
  const who = whoWords(audience);
  const s = audience.length ? '' : 's';
  const value = String(row?.change_value ?? '');
  const quoted = `“${value}”`;
  const kinds = {
    text: [`see${s}:`, quoted],
    html: [`see${s}:`, quoted],
    href: [`get${s} a link that goes to`, value],
    image: [`see${s} the image at`, value],
    class: [`see${s} it in the style`, quoted],
  };
  const [verb, shown] = kinds[row?.change_kind] ?? kinds.text;
  return {
    where: `Where: ${pageWords(row?.page_kind, row?.page_value)}, ${partWords(row?.element_selector)}`,
    lead: `${who} ${verb}`,
    value: shown,
    rest: audience.length ? 'Everyone else sees the page as it is.' : null,
  };
}

/* ------------------------------------------------------------------------- *
 * The server's policy strings, in plain words where they use jargon
 * ------------------------------------------------------------------------- */

// Keyed by the EXACT server string (packages/db/src/swap-refusals.ts and
// SWAP_TERMS_WE_CANNOT_OFFER in swaps.ts), so a changed string falls back to
// itself rather than to a stale rewording. The rest are shown word for word.
const PLAIN_NOTES = {
  'Markup beyond plain formatting — a swap may use bold, italic, a span, a line break and a link, and nothing else.':
    'Formatting beyond the basics: a swap may use bold, italic, a line break and a link, and nothing else.',
  'Links and images that are not an ordinary address: https, http, mailto, tel, sms, or a path on your own site.':
    'Links and images that do not go to an ordinary web address, an email address, a phone number, a text message, or a page on your own site.',
  'Anything aimed at a part of the page nobody reads — a stylesheet, a script, or the page head.':
    'Anything aimed at a part of the page people never read, such as the hidden code and styling behind it.',
};
const PLAIN_CANNOT = {
  'Which country they are in':
    'We work out the country when the visit is recorded, after the page has loaded. A swap has to decide before that, so it cannot use it.',
  'Anything from your CRM, your ad accounts or your shop':
    'A swap decides as the page loads, without asking us for anything. Anything we would have to go and ask for cannot be part of that decision.',
};

export const plainNote = (note) => PLAIN_NOTES[note] ?? note;
export const plainCannot = (entry) => ({ what: entry?.what ?? '', because: PLAIN_CANNOT[entry?.what] ?? entry?.because ?? '' });
