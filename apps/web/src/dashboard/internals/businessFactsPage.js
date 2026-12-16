// SETTINGS → BUSINESS FACTS (CVL-750 S2): every sentence the section prints, built from GET /connect/business-facts's
// answer and the owner words (BUSINESS_FACTS). Pure, no React. The page's own text (subjects, quotes, values, reasons)
// is data: it is only ever placed into these sentences as text, never as markup.
import { BUSINESS_FACTS as W } from '../../../../../packages/db/src/owner-words';
import { longDate } from './settingsPage';
import { connectCall } from './connect-call';

export const factsUrl = (ws) => `/connect/business-facts?ws=${encodeURIComponent(ws)}`;

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
const money = (n) => Number(n).toLocaleString('en-US');
const amountOk = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

/* [removed when published: a note that named a real site or a private business detail] */
export function priceLine(value) {
  if (!value || typeof value !== 'object' || !amountOk(value.amount)) return W.noAmount;
  const price = [typeof value.currency === 'string' ? value.currency : '', money(value.amount)].filter(Boolean).join(' ');
  let line = value.basis === 'from' ? fill(W.fromPrice, { price })
    : value.basis === 'range' && amountOk(value.max) ? fill(W.rangePrice, { price, max: money(value.max) }) : price;
  if (typeof value.unit === 'string' && value.unit) line += ` ${value.unit}`;
  return line;
}

/** What a non-price fact holds, as written ("+971 4 000 0000"); its quote is shown too. */
export const factValueLine = (f) => (f?.kind === 'service_price' ? priceLine(f.value)
  : typeof f?.value?.value === 'string' ? f.value.value : typeof f?.value?.name === 'string' ? f.value.name : '');

/** Only an http(s) address becomes a link; anything else is shown as text. */
export function safeHref(url) {
  try { return /^https?:$/.test(new URL(String(url)).protocol) ? String(url) : null; } catch { return null; }
}

/** The page's path, as the owner knows it: "/fees". */
export function pagePath(url) {
  try { return new URL(String(url)).pathname || '/'; } catch { return String(url ?? ''); }
}

const sentence = (s) => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '');

/** Our recommendation on a card to decide: its label and why, one plain line each. */
export function recommendationLines(f) {
  const r = f?.recommendation;
  if (r?.action === 'edit') return { label: W.editUnread, why: '' };
  if (r?.action === 'use') {
    const path = pagePath(f.page_url);
    return { label: W.use, why: sentence(fill(W.readExactly, { page: path === '/' ? W.homePage : path })) };
  }
  return { label: W.dontUse, why: sentence(typeof r?.why === 'string' ? r.why : '') };
}

const DECISION = { confirmed: W.confirmed, overridden: W.overridden, hidden: W.hiddenFact, added: W.notOnSite };

/** A decided card: its decision, and "Decided by … on …" only from a real overrides row (the answer's `decided`). */
export function decidedLines(f, team) {
  const d = f?.decided;
  if (!d?.at) return { decision: DECISION[f?.state] ?? '', by: '' };
  const who = d.by && d.by === team?.you?.user_id ? W.youWho
    : (team?.members ?? []).find((m) => m.user_id && m.user_id === d.by)?.email ?? W.teammateWho;
  return { decision: DECISION[f?.state] ?? '', by: fill(W.decidedBy, { who, date: longDate(d.at) }) };
}

/** The coverage line: only what the store holds (the pages the crawl opened, when stored) and the fill's cap. */
export function coverageLine(body) {
  const c = body?.crawl;
  if (!c) return '';
  const date = longDate(c.finished_at);
  if (!Number.isInteger(c.opened)) return fill(W.openedNoCount, { cap: body.cap, date });
  return fill(W.opened, { date, cap: body.cap, count: c.opened === 1 ? W.pageOne : fill(W.pagesMany, { n: money(c.opened) }) });
}

/**
 * The empty state: there are none, never "0 prices". After a crawl it claims no read: nothing records that the fill
 * ran on that crawl (the switch may have been off, the budget may have stopped it, its reads may have failed).
 */
export function emptyLine(body) {
  return body?.crawl ? W.noneYet : W.noCrawl;
}

export const GROUPS = [['decide', W.toDecide], ['decided', W.decided], ['inUse', W.inUse]];

// ── S3: the answers on each card ─────────────────────────────────────────────────────────────────────────────────────

/** Who may answer: the owner, or a seat with the Tasks & recommendations right (the routes' `tasks`). */
export const mayAnswer = (team) => team?.you?.role === 'owner' || (team?.you?.rights ?? []).includes('tasks');

/** The owner's price as the form holds it (strings), as the routes take it. Checking it is the route's (ownPriceValue). */
export function formValue(form) {
  const num = (x) => (String(x ?? '').trim() === '' ? null : Number(String(x).replace(/,/g, '')));
  const value = { amount: num(form?.amount), currency: form?.currency, basis: form?.basis };
  if (form?.basis === 'range') value.max = num(form?.max);
  if (String(form?.unit ?? '').trim()) value.unit = String(form.unit).trim();
  return value;
}

/** A form opened on a card: its value as the card holds it (the owner's own if set, else the site's). */
export function formFrom(f) {
  const v = (f?.override?.value ?? f?.value) || {};
  const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? String(x) : '');
  return { amount: n(v.amount), currency: v.currency || 'AED', basis: ['exact', 'from', 'range'].includes(v.basis) ? v.basis : 'exact',
    max: n(v.max), unit: typeof v.unit === 'string' ? v.unit : '', note: f?.override?.note ?? '' };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function ownLines(f) {
  if (!f?.override?.value) return { site: '', own: '' };
  return { site: f.not_on_site ? '' : fill(W.siteSays, { value: priceLine(f.value) }), own: fill(W.youSet, { value: priceLine(f.override.value) }) };
}

export const DONE = { yes: W.doneYes, no: W.doneNo, edit: W.doneEdit, add: W.doneAdd, undo: W.doneUndo, removed: W.doneRemoved };

/** The routes' calls, one place (the route test pins their shapes; this pins the paths). */
export function answerCalls(ws, call = connectCall) {
  const post = (path, body) => call(`/connect/business-facts/${path}`, { method: 'POST', body: { ws, ...body } });
  // A price the owner added is named `added` (its first override row); a crawled fact `id`.
  const who = (f) => (f?.not_on_site ? { added: f.id } : { id: f?.id });
  return {
    decide: (f, answer) => post('decide', { ...who(f), answer }),
    edit: (f, value, note) => post('override', { ...who(f), value, note }),
    add: (subject, value, note) => post('override', { id: null, subject, value, note }),
    undo: (token) => post('undo', { undo: token }),
  };
}

/** What a refused answer says, in the owner's words by the route's code (review M1 of #2132): the route's own `error`
 *  text is never shown. An unknown code, or no answer, is a plain retry. */
const FAILURE = { not_yours: W.errNotYours, edit_only: W.errEditOnly, gone: W.errGone, removed: W.errRemoved, stale: W.errStale, not_ready: W.errNotReady,
  bad_value: W.errValue, bad_note: W.errNote, bad_subject: W.errSubject };
export const failureLine = (res) => FAILURE[res?.body?.code] ?? W.failed;
