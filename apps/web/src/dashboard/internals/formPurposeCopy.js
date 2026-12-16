/**
 * FORMS IN THE PAGE TYPES ROOM — every word an owner reads about what a form is for (Page types epic,
 * slice PT25). The why line itself is built on the server from form facts only
 * (packages/db/src/page-types/forms.ts formWhy); this file says the rest. No method is ever named:
 * the owner is told what a form is for and how sure we may be, never how it was decided.
 */
import { FORM_PURPOSES } from '../../../../../packages/db/src/owner-words';
import { RIGHT_LABELS } from './team-logic';

/** The 12 purposes in the fixed order (packages/db/src/page-types/forms.ts FORM_PURPOSES). */
export const PURPOSE_ORDER = Object.freeze(['newsletter', 'lead', 'contact', 'signup', 'login', 'checkout', 'search', 'cart', 'filter', 'picker', 'calculator', 'other']);

/** The owner's names; held equal to the server's FORM_PURPOSE_LABELS by apps/web/tests/page-types-forms.test.ts. */
export const PURPOSE_NAMES = Object.freeze({ ...FORM_PURPOSES }); // GLOSSARY D25

export const FORMS_TITLE = 'Forms';
export const FORMS_CAPTION = 'What each form on your site is for. Only lead, contact and sign-up forms count as intent in your funnels and on What to do.';
export const FORMS_LABEL = 'Your forms by page';
export const COUNTS_AS_INTENT = 'Counts as intent';
export const NOT_INTENT = 'Not counted as intent';
export const CHANGE_WORD = 'Change';
export const NO_RIGHT_TO_SET_FORMS = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can change what a form is for.`;
export const FORMS_CANT_LOAD = "We couldn't load your forms just now.";
export const FORMS_LOADING = 'Loading your forms';
export const SEE_FORMS = 'See forms';
/** A reading of a needs-you form that no form fact points to. */
export const NO_FORM_FACTS = 'Nothing on the form points to it directly.';

/** The room's pointer to the Forms section: "2 forms need you". */
export const formsNeedYouLine = (x) => (x === 1 ? '1 form needs you' : `${x} forms need you`);

const FIELD_NAMES = { email: 'email', tel: 'phone', password: 'password', search: 'search box', cc: 'card', date: 'date', 'datetime-local': 'date and time', number: 'number', file: 'file' };

/** "Email, phone" — the field types the form has; never what anyone typed. */
export function fieldsLine(fields) {
  const words = (fields ?? []).map((f) => FIELD_NAMES[f] ?? f);
  if (words.length === 0) return 'No contact fields';
  const line = words.join(', ');
  return line[0].toUpperCase() + line.slice(1);
}

/** Where a form sits: its page, or how many pages hold it. */
export const formPlace = (form) => (form.shared ? `${form.pageCount} pages` : form.pages?.[0] ?? '');

/** "On 42 pages" for a form many pages share; else the page that holds it. */
export const groupTitle = (form) => (form.shared ? `On ${form.pageCount} pages` : form.pages?.[0] ?? '');

/** The forms, under the page that holds them: shared forms first (most pages first), then pages in address order. */
export function formGroups(forms) {
  const groups = new Map();
  for (const f of forms ?? []) {
    const title = groupTitle(f);
    if (!groups.has(title)) groups.set(title, { title, shared: Boolean(f.shared), pages: f.pageCount ?? 0, forms: [] });
    groups.get(title).forms.push(f);
  }
  return [...groups.values()].sort((a, b) => (a.shared === b.shared ? (a.shared ? b.pages - a.pages : a.title < b.title ? -1 : a.title > b.title ? 1 : 0) : a.shared ? -1 : 1));
}

/** "Sign-up or Log-in?" — the question a needs-you form asks. */
export const needsYouQuestion = (candidates) => `${(candidates ?? []).map((c) => PURPOSE_NAMES[c] ?? c).join(' or ')}?`;

/** The Change button's name: its visible word first, then which form it is for. */
export const changeFor = (form) => `${CHANGE_WORD} what the form on ${formPlace(form)} is for`;
/** A needs-you reading's button name. */
export const markFormAs = (form, purpose) => `Mark the form on ${formPlace(form)} as ${PURPOSE_NAMES[purpose] ?? purpose}`;

/** "The form on /contact is now Lead." */
export const formSetLine = (place, purpose) => `The form on ${place} is now ${PURPOSE_NAMES[purpose] ?? purpose}.`;
