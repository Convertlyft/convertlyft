/**
 * CVL-770 S24 P1 — THE WORDS A PRESS CARD SHOWS, ONE LOOKUP FOR BOTH SIDES. The server that records a card (S3
 * recordCard) and the pane that shows it (P2) read a field's label and a fixed value's word here, from owner-words'
 * ASK_PRESS (GLOSSARY.md ASK_PRESS), so the two can never drift. A field or a fixed value with no word is null, and the
 * card is not offered (fail closed): no argument name and no internal value reaches an owner's screen.
 *
 * Fields are writesOf's paths (ask-tool-gate.ts): `kind`, `statement`, `steps[2].path`. Browser-safe: owner-words and
 * funnels.ts only (no driver).
 */
import { ASK_PRESS } from './owner-words';
import { CONTACT_METHOD_WORDS } from './funnels';

const own = <T extends object>(table: T, key: string): T[keyof T] | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key as keyof T] : undefined;

/** A funnel step's field: `steps[<i>].<event|path|method>`, numbered for people from 1. */
const STEP_FIELD = /^steps\[(\d+)\]\.(event|path|method)$/;

/** The label a card shows for one field it will write, or null (no word: the card is not offered). */
export function pressFieldWord(tool: string, field: string): string | null {
  if (tool === 'cvl_create_funnel') {
    if (field === 'name') return ASK_PRESS.field.cvl_create_funnel.name;
    const step = STEP_FIELD.exec(field);
    return step ? ASK_PRESS.field.cvl_create_funnel[step[2] as 'event' | 'path' | 'method'].replace('{n}', String(Number(step[1]) + 1)) : null;
  }
  if (tool === 'cvl_remember') return own(ASK_PRESS.field.cvl_remember, field) ?? null;
  return null;
}

/**
 * What a card shows for one field's value: a fixed value by its word (a note's kind; a step's way of getting in touch,
 * by the Funnels room's own words), free text as written. Null when the field has no word, or a fixed value has none.
 */
export function pressValueWord(tool: string, field: string, text: string): string | null {
  if (pressFieldWord(tool, field) === null) return null;
  if (tool === 'cvl_remember' && field === 'kind') return own(ASK_PRESS.value.cvl_remember.kind, text) ?? null;
  if (tool === 'cvl_create_funnel' && STEP_FIELD.exec(field)?.[2] === 'method') return own(CONTACT_METHOD_WORDS, text) ?? null;
  return text;
}
