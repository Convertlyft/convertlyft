// WHAT COUNTS AS YOUR RESULT (owner rulings 15 Nov, to-do 10 and Q-S10). See fixtures/demo.js for the rules: demo
// data only, never a customer's. GET /connect/results/counting answers the panel (opened from Setup's line under First
// visit, or Settings → This site → "Choose what counts"), Setup's line and the Settings row. Its write, PATCH
// /api/workspaces/<ws> with `results`, is answered by fixtures/settings-writes.js through patchResults below and read
// back on the next GET (until a reload). The page's own query picks a state:
//   (none)          demo-store, a shop: a purchase counts; its sent forms, contact taps and three of its own events listed
//   ?wc=service     a service business: only a purchase counts; a sent form and a contact tap are Suggested, not ticked
//   ?wc=readonly    the same, for a seat that may not change it (read-only, no button)
//   ?wc=none        a site that sent nothing in the last 30 days that could count
//   ?wc=byrule      a shop whose page view on one page also counts, by a rule our team set (CVL-1042)
const q = () => new URLSearchParams(globalThis.location?.search ?? '').get('wc');

const SHOP = [['purchase', 412], ['form_submit', 66], ['contact_click', 48], ['wishlist_added', 144], ['chat_started', 31], ['fitting_booked', 21]];
const SERVICE = [['purchase', 0], ['form_submit', 58], ['contact_click', 23], ['quote_requested', 9]];

let counting = null; // set by a save, until a reload

function answer() {
  const state = q();
  const service = state === 'service' || state === 'readonly';
  const siteType = state === 'none' ? 'saas' : service ? 'service' : 'shop';
  const now = counting ?? (state === 'none' ? [] : ['purchase']);
  const rows = state === 'none' ? [] : service ? SERVICE : SHOP;
  const choices = rows.map(([key, events]) => ({
    key,
    events,
    counts: now.includes(key),
    suggested: service && (key === 'form_submit' || key === 'contact_click') && !now.includes(key),
    own: !['purchase', 'form_submit', 'contact_click'].includes(key),
  }));
  const countingRules = state === 'byrule' ? [{ key: 'pageview', rule: { type: 'path_pattern', patterns: ['/thank-you'] } }] : [];
  return { windowDays: 30, siteType, hasStep: true, counting: [...now].sort(), countingRules, may_edit: state !== 'readonly', choices };
}

/** The archived write's answer for `results` (fixtures/settings-writes.js): { count: [keys] } or { stop: key }. */
export function patchResults(results) {
  if (q() === 'readonly') return { __status: 403, body: { error: 'Only the owner or an admin can change what counts.' } };
  const now = new Set(answer().counting);
  if (Array.isArray(results?.count)) for (const k of results.count) now.add(k);
  else if (typeof results?.stop === 'string') {
    if (!now.delete(results.stop)) return { __status: 404, body: { error: 'That does not count as a result now.' } };
  } else return { __status: 400, body: { errors: [{ field: 'results' }] } };
  counting = [...now].sort();
  return { counting };
}

export const routes = {
  'GET /connect/results/counting': () => answer(),
};
