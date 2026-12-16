import type { FormPurpose } from './forms';
import { FORM_TREE, FORM_TREE_BITS, type FormTreeNode } from './form-tree';
import type { FormDesc } from './tag-forms';

/**
 * CVL-403 — A FORM AS BITS (owner-approved 2026-10-21, platform-wide).
 *
 * A form is described by yes/no questions any form on any site can answer — does it have a message box, an
 * email field, a password, filter-style field names, a "subscribe" button, does it send to /cart … — never
 * by one site's markup. The answers are a bit string; the same string on two sites is the same kind of form.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * platform names the form itself (Shopify form_type, WooCommerce, Magento, Drupal, Contact Form 7,
 * Mailchimp): 97% right on sites it never saw. The bits never read those platform names, so it learned what
 * any form shows. scripts/form-bits/ holds the training; packages/db/tests/form-bits.test.ts holds this file
 * equal to the Python bits on real forms. The training read field labels too; the live tag sends none (its byte
 * [removed when published: a note that named a real site or a private business detail]
 * forms it counts are real (CVL-403 S5). The shipped tree: max_depth 12, min_samples_leaf 10 (scripts/form-bits/export.py).
 */

const R = (p: string) => new RegExp(p, 'i');
/** A whole word in any script (JavaScript's \b only knows ASCII letters). */
const W = (p: string) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${p})(?![\\p{L}\\p{N}_])`, 'iu');
const EMAIL = R('e-?mail|correo|courriel|بريد');
const PHONE = R('phone|tel\\b|mobile|whatsapp|telefon|téléphone|هاتف|جوال');
const MSG = R('message|comment|enquir|inquir|question|details|nachricht|mensaje|رسالة');
const NAME = R('^(name|fname|lname|first|last|full|your-name|nom|vorname|nachname|nombre)|name\\]?$');
const COMPANY = R('company|organi[sz]ation|business|firma|empresa');
const SUBJECT = R('subject|topic|betreff|asunto|موضوع');
const SEARCHN = R('^(q|s|query|search|keyword|keywords|term|search_query|searchword)$');
const FILTERN = R('^filter\\.|facet|^sort|orderby|price\\.(gte|lte)|min_price|max_price');
const BUTTON: Array<[string, RegExp]> = [
  ['send', W('send|submit|envoyer|enviar|senden|absenden|invia|إرسال|ارسال')],
  ['contact', R('contact|kontakt|contacto|تواصل')],
  ['subscribe', R('subscri|abonn|suscrib|newsletter|اشترك|keep me|notify')],
  ['signup', R('sign ?up|register|create( an)? account|join|registr|s.inscrire|crear cuenta|get started|start free|التسجيل|إنشاء')],
  ['login', R('log ?in|sign ?in|connexion|anmelden|iniciar|accedi|دخول')],
  ['search', R('^(search|go|find|suche|buscar|rechercher|cerca|بحث)$|search')],
  ['cart', R('add to (cart|bag|basket)|buy|warenkorb|panier|carrito|carrello|السلة|اشتر')],
  ['lead', R('quote|book|request|appointment|demo|call ?back|reserv|enquire|inquire|termin|cita|حجز')],
  ['filter', R('apply|filter|sort|refine|update results')],
  ['reset', R('reset|forgot|recover|lost')],
];
const ACTION: Array<[string, RegExp]> = [
  ['a_search', R('search|/find')], ['a_cart', R('cart|basket|/bag')], ['a_contact', R('contact|enquir|inquir|kontakt')],
  ['a_login', R('login|signin|sign-in|session|auth')], ['a_register', R('register|signup|sign-up|join|account/create|create')],
  ['a_news', R('subscri|newsletter|list')], ['a_reset', R('password|forgot|reset|recover')],
];

/** Every bit by name, in the order the tree was trained on. */
export function formFacts(d: FormDesc): Record<string, boolean> {
  const all = d.f.map((s) => { const [type = '', name = '', ac = ''] = s.split(':'); return { type, name, ac }; });
  // A captcha box is hidden machinery, never a visitor's field; a fieldset/output/object is in form.elements (the tag)
  // but never in the training (input, textarea, select only).
  const f = all.filter((x) => x.type !== 'hidden' && !/^(fieldset|output|object)$/.test(x.type) && !/captcha/.test(x.name));
  const t = f.map((x) => x.type);
  const n = f.map((x) => x.name);
  const ac = f.map((x) => x.ac).join(' ');
  const lab = (d.l ?? []).join(' ');
  const words = `${n.join(' ')} ${lab}`;
  const typed = f.filter((x) => x.type !== 'checkbox' && x.type !== 'radio');
  const btn = d.b.join(' | ');
  const a = `${d.a || ''} `;
  const hid = all.filter((x) => x.type === 'hidden').map((x) => x.name);
  const v: Record<string, boolean> = {
    textarea: t.includes('textarea'), email: t.includes('email') || ac.includes('email') || EMAIL.test(words),
    phone: t.includes('tel') || ac.includes('tel') || PHONE.test(words), password: t.includes('password'),
    password2: t.filter((x) => x === 'password').length >= 2,
    searchfield: t.includes('search') || n.some((x) => SEARCHN.test(x)) || lab.includes('search'),
    number: t.some((x) => x === 'number' || x === 'range'), ticks: t.filter((x) => x === 'checkbox' || x === 'radio').length >= 2,
    select: t.some((x) => x.startsWith('select')), date: t.some((x) => x === 'date' || x === 'datetime-local' || x === 'time'),
    file: t.includes('file'), namefield: n.some((x) => NAME.test(x)) || ac.includes('name'),
    company: COMPANY.test(words) || ac.includes('organization'), subject: SUBJECT.test(words), msgfield: MSG.test(words),
    name_filter: n.some((x) => FILTERN.test(x)), qty: [...n, ...hid].some((x) => x.includes('quantity') || x === 'qty'),
    id_hidden: hid.includes('id') || hid.includes('product_id') || hid.includes('product'),
    n0: typed.length === 0, n1: typed.length === 1, n2: typed.length === 2, n3_5: typed.length >= 3 && typed.length <= 5, n6p: typed.length >= 6,
    other_host: !!d.h, role_search: d.r === 'search', no_button: d.b.length === 0,
    ac_name: ac.includes('name'), ac_email: ac.includes('email'), ac_pw_new: ac.includes('new-password'), ac_pw_cur: ac.includes('current-password'),
  };
  for (const [k, re] of BUTTON) v[`b_${k}`] = re.test(btn);
  for (const [k, re] of ACTION) v[k] = re.test(a);
  return v;
}

/** The bit string: '1' or '0' per bit, in the trained order. Two forms with the same string are the same kind. */
export function formBits(d: FormDesc): string {
  const v = formFacts(d);
  return FORM_TREE_BITS.map((k) => (v[k] ? '1' : '0')).join('');
}

/** The tree's answer for a bit string: the kind and how sure the training forms at that leaf were. */
export function treeKind(bits: string): { kind: string; share: number } {
  let node: FormTreeNode = FORM_TREE;
  while (typeof node[1] !== 'number') {
    const [bit, zero, one] = node as [string, FormTreeNode, FormTreeNode];
    node = bits[FORM_TREE_BITS.indexOf(bit)] === '1' ? one : zero;
  }
  return { kind: node[0], share: node[1] as number };
}

/** Below this share the tree does not name the form; it stays Not sorted yet for the model. */
export const TREE_MIN_SHARE = 0.8;
const LEAD_WORDS = /quote|book|request|appointment|demo|call ?back|reserv/i;

/** What the trained tree says the form is for, in the registry's words; null when it is not sure. */
export function bitsPurpose(d: FormDesc): FormPurpose | null {
  const { kind, share } = treeKind(formBits(d));
  if (share < TREE_MIN_SHARE) return null;
  switch (kind) {
    case 'enquiry': return LEAD_WORDS.test(`${d.b.join(' ')} ${(d.l ?? []).join(' ')} ${d.w.join(' ')}`) ? 'lead' : 'contact';
    case 'password_reset': return 'login';
    case 'signup': case 'login': case 'newsletter': case 'search': case 'cart': case 'picker': case 'filter': return kind;
    default: return null;
  }
}

/**
 * What the platform itself wrote on the form, when it wrote it (certain, no guess): Shopify's hidden
 * form_type, sent by the tag as `hv`. Only the platform's own words — never a value a visitor typed.
 */
export function platformPurpose(d: FormDesc): FormPurpose | null {
  const hv = new Map((d.hv ?? []).map((s) => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)] as const; }));
  switch (hv.get('form_type')) {
    case 'contact': return hv.get('contact[tags]')?.includes('newsletter') ? 'newsletter' : 'contact';
    case 'customer': return 'newsletter';
    case 'create_customer': return 'signup';
    case 'customer_login': case 'recover_customer_password': return 'login';
    case 'localization': return 'picker';
    case 'product': return 'cart';
    default: return null;
  }
}
