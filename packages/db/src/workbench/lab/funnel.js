// Funnel steps, written once for the screen, the program and the terminal.
// A step is text:  page:/checkout   (a page view of exactly that path)
//                  page:/products/* (a page view of any path that starts so)
//                  event:add_to_cart (an event of that name)
// A funnel counts the users of the question on screen (its site, days and filters) who
// did step 1, then step 2 later, then step 3 later still, and so on, inside its days.
export const MIN_STEPS = 2, MAX_STEPS = 8;
// Event names both sources share (the sample's own events are named like the tracker's).
export const COMMON_EVENTS = ['pageview', 'add_to_cart', 'checkout_start', 'payment_info', 'purchase', 'form_start', 'form_submit', 'site_search', 'signup_joined', 'exception'];

const bad = (message) => Object.assign(new Error(message), { code: 400 });

/** One step from its text, checked: { kind: 'page' | 'event', value, prefix }. */
export function parseStep(text) {
  const t = String(text ?? '').trim();
  const m = /^(page|event):(.+)$/.exec(t);
  if (!m) throw bad(`A step is page:/path or event:name, not "${t.slice(0, 60)}".`);
  const [, kind, raw] = m;
  if (kind === 'event') {
    if (!/^[a-z0-9_.:-]{1,80}$/i.test(raw)) throw bad(`"${raw.slice(0, 60)}" is not an event name.`);
    return { kind, value: raw, prefix: false };
  }
  const prefix = raw.endsWith('*'), value = prefix ? raw.slice(0, -1) : raw;
  if (!value.startsWith('/') || value.length > 300 || /[\s*]/.test(value)) throw bad(`A page step is a path such as /checkout, or /products/* for every path that starts so.`);
  // [removed when published: a note that named a real site or a private business detail]
  // it is a minute of reading raw events: so it is refused rather than slow.
  if (prefix && value === '/') throw bad('page:/* is every page view, so nearly every user: the funnel already starts from the users of the question. Start from a page or an event.');
  return { kind, value, prefix };
}

/** The steps of a funnel, checked: between MIN_STEPS and MAX_STEPS of them. */
export function parseSteps(list) {
  const steps = (Array.isArray(list) ? list : [list]).filter((s) => String(s ?? '').trim() !== '').map(parseStep);
  if (steps.length < MIN_STEPS || steps.length > MAX_STEPS) throw bad(`A funnel has ${MIN_STEPS} to ${MAX_STEPS} steps.`);
  return steps;
}

export const stepText = (s) => `${s.kind}:${s.value}${s.prefix ? '*' : ''}`;
export const stepLabel = (s) => (s.kind === 'event' ? `Event ${s.value}` : `Viewed ${s.value}${s.prefix ? '…' : ''}`);

/** Whether an event matches a step (the sample's way; live does the same in SQL). */
export const matches = (s, key, path) => (s.kind === 'event' ? key === s.value : key === 'pageview' && (s.prefix ? String(path).startsWith(s.value) : path === s.value));

/**
 * Users who did each step in order. `events` are { user, ts, key, path }, in any order.
 * Each user moves on one step at a time, on the earliest event that matches the next step
 * strictly after the last one: the earliest chain is the one that gets furthest.
 */
export function walk(steps, events) {
  const at = new Map(), sorted = [...events].sort((a, b) => a.ts - b.ts);
  const done = new Array(steps.length).fill(0);
  for (const ev of sorted) {
    const p = at.get(ev.user) || { n: 0, t: -Infinity };
    if (p.n >= steps.length || ev.ts <= p.t || !matches(steps[p.n], ev.key, ev.path)) continue;
    done[p.n]++;
    at.set(ev.user, { n: p.n + 1, t: ev.ts });
  }
  return done;
}
