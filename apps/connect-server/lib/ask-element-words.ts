/**
 * CVL-770 (owner, 3 Nov, before the Friday pitch: "The home page element div.wrap received 5 unanswered clicks" on the
 * owner's screen) — A CLICKED ELEMENT AND A FORM AS THE OWNER WOULD SAY THEM, for Ask's citations only.
 *
 * The friction readers' `label` is the element's own text when it has some, else the dashboard's name for it ("the url
 * box", "the section #hero"), else what the tracker captured (`div.wrap`, `div in #hero`, a field's `name`, a bare tag);
 * a form is its own id (`scanForm`). That is our debugger, not words, and the gate quotes a cited text whole. Ask cites
 * `named` instead: the label when it reads as words, else the dashboard's word for the element's kind and the page it is
 * on ("an area on the home page", "a section on the /pricing page"); a form named in code is the form on its page.
 * The MCP's own answer is unchanged (an agent reads `label` and `element` as they are).
 */
import { CLICK_NAME_WORDS } from '../../../packages/db/src/element-name-sql.mjs';

/**
 * The tag's kind, in the Friction room's words (element-name-sql.mjs CLICK_NAME_WORDS.bare) where it has one; a list item
 * as the to-do says it (todo-do.ts); anything else is an area of the page (a div: what people tap expecting it to open).
 */
function bareWord(tag: string): string {
  const b = CLICK_NAME_WORDS.bare;
  if (tag === 'a') return b.link;
  if (tag === 'button') return b.button;
  if (tag === 'img' || tag === 'picture') return b.picture;
  if (tag === 'svg') return b.icon;
  if (tag === 'video') return b.video;
  // A form field with no name in words, as the room says it ("a box with no name"): a box, or a list.
  if (tag === 'input' || tag === 'textarea') return `a ${CLICK_NAME_WORDS.kinds.box}`;
  if (tag === 'select') return `a ${CLICK_NAME_WORDS.kinds.list}`;
  if (tag === 'li') return 'a list item';
  if (tag === 'section') return b.section;
  return /^(p|h[1-6]|span)$/.test(tag) ? b.text : 'an area';
}

/** The page in words: the home page, or the page at its address. */
export const pageWords = (path: unknown): string =>
  path === '/' ? 'the home page' : typeof path === 'string' && path.startsWith('/') ? `the ${path} page` : 'a page';

/**
 * Code, not words: a tag with a class or id (`div.wrap`, `section#hero`), a name holding one (`the section #hero`,
 * `div in .card`), a key with the tracker's separators, or a name in code case (`user_email`, `scanForm`, `contact-form`).
 */
const CODE = /[.#][A-Za-z_][\w-]*|\|/;
const CODE_CASE = /^[a-z]+(?:[A-Z_-][A-Za-z0-9]*)+$/;
const isCode = (s: string, tag: string): boolean => CODE.test(s) || CODE_CASE.test(s) || s === tag || s === 'element not recorded';

type Row = Record<string, unknown>;

/** One friction row's element, in the owner's words. */
export function elementNamed(row: Row): string {
  const label = typeof row.label === 'string' ? row.label.trim() : '';
  const tag = typeof row.element === 'string' ? row.element.split('|')[0]!.toLowerCase() : '';
  if (label !== '' && !isCode(label, tag)) return label;
  return `${tag ? bareWord(tag) : 'something'} on ${pageWords(row.path)}`;
}

/** One form, in the owner's words: its own name when that reads as words, else the form on its page. */
export function formNamed(row: Row): string {
  const form = typeof row.form === 'string' ? row.form.trim() : '';
  return form !== '' && !isCode(form, '') && !form.startsWith('/') ? form : `the form on ${pageWords(row.path)}`;
}

/**
 * CVL-770 item 2 ("So what's the resolution here?" answered "inspect the clicks"): the change to make, beside each
 * element, quoted whole. A click that did nothing on something that is not a link or button (an area, a section, text,
 * a picture: on our site every one, Ask Lead's read of 2-3 Nov) is people expecting it to open something; on a link or
 * button, and for repeated clicks, it is the rage Do line (todo-do.ts); with no element, CVL-392's (owner Q28).
 */
export const FRICTION_FIX = {
  notControl: 'It is not a link or button, so a click on it does nothing. Make it a link to where people expect it to go, or stop it looking clickable.',
  control: 'Make it respond on the first click: a real button or link that does what it looks like it does.',
  unknown: 'Make it a real link, or stop it looking clickable.',
} as const;
const CONTROL_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea']);

/** The change to make for one friction row. */
export function frictionFix(tool: string, row: Row): string {
  const tag = typeof row.element === 'string' ? row.element.split('|')[0]!.toLowerCase() : '';
  if (tool === 'cvl_rage_clicks') return FRICTION_FIX.control;
  if (!tag) return FRICTION_FIX.unknown;
  return CONTROL_TAGS.has(tag) ? FRICTION_FIX.control : FRICTION_FIX.notControl;
}

/** The friction payloads with `named` (and `fix`) beside each row's label; every other payload as it came. */
export function withOwnerNames(tool: string, payload: Row): Row {
  if ((tool === 'cvl_dead_clicks' || tool === 'cvl_rage_clicks') && Array.isArray(payload.targets)) {
    return { ...payload, targets: payload.targets.map((r: Row) => ({ ...r, named: elementNamed(r), fix: frictionFix(tool, r) })) };
  }
  if (tool === 'cvl_form_friction' && Array.isArray(payload.forms)) {
    return { ...payload, forms: payload.forms.map((r: Row) => ({ ...r, named: formNamed(r) })) };
  }
  return payload;
}
