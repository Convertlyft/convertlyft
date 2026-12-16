// The roll-up. Raw events go in; one row per user comes out.
//
// For the dates asked, every user with at least one event gets a row holding
// what they did in that time (events, visits, steps reached, orders) and who
// they are (where they first came from, their device, their place). Every
// number on the screen is then a count over these rows.
import { BOOKING, CART, CHECKOUT, CONVERTS, DAY, ERROR, PAGE } from './data.js';

const BANDS = ['1 visit', '2 visits', '3 to 5 visits', '6 or more visits'];
const STEPS = ['Looked only', 'Added to cart', 'Started checkout', 'Converted'];
const YES_NO = ['No', 'Yes'];
const AGE = ['New in this period', 'Seen before'];

const bits = (x) => { let n = 0; for (; x; x &= x - 1) n++; return n; };

/** Roll up the events in [from, to) to one row per user. */
export function rollUp(data, from, to) {
  const { events: e, visits: v, users: u } = data;
  const cap = u.max + 1;
  const rowOf = new Int32Array(cap).fill(-1); // user id -> row
  const id = new Uint32Array(cap), first = new Float64Array(cap), last = new Float64Array(cap);
  const events = new Uint32Array(cap), visits = new Uint16Array(cap), pages = new Uint16Array(cap);
  const carts = new Uint16Array(cap), checkouts = new Uint16Array(cap), orders = new Uint16Array(cap), errors = new Uint16Array(cap);
  const value = new Float64Array(cap), engaged = new Uint32Array(cap), dayMask = new Uint32Array(cap);
  const lastVisit = new Int32Array(cap).fill(-1), latestVisit = new Int32Array(cap).fill(-1);
  const day0 = Math.floor(from / DAY);
  let n = 0;

  for (let i = 0; i < e.n; i++) {
    const t = e.ts[i];
    if (t < from || t >= to) continue;
    let r = rowOf[e.user[i]];
    if (r < 0) { r = rowOf[e.user[i]] = n++; id[r] = e.user[i]; first[r] = last[r] = t; }
    if (t < first[r]) first[r] = t;
    if (t >= last[r]) { last[r] = t; latestVisit[r] = e.visit[i]; }
    events[r]++;
    // A visit's events sit together in the stream, so a change of visit id is a new visit.
    if (e.visit[i] !== lastVisit[r]) { lastVisit[r] = e.visit[i]; visits[r]++; engaged[r] += v.engaged[e.visit[i]]; }
    dayMask[r] |= 1 << Math.min(31, Math.floor(t / DAY) - day0); // one bit per active day
    const type = e.type[i];
    if (type === PAGE) pages[r]++;
    else if (type === CART) carts[r]++;
    else if (type === CHECKOUT) checkouts[r]++;
    else if (type === ERROR) errors[r]++;
    if (CONVERTS[type]) { orders[r]++; value[r] += e.value[i]; }
  }

  // Who they are: read from the user's first visit ever, so it does not change with the dates asked.
  const copy = (key, visitOf) => {
    const src = v.dims[key], codes = new Uint16Array(n);
    for (let r = 0; r < n; r++) codes[r] = src.codes[visitOf(r)];
    return { codes, labels: src.labels };
  };
  const made = (labels, pick) => {
    const codes = new Uint16Array(n);
    for (let r = 0; r < n; r++) codes[r] = pick(r);
    return { codes, labels };
  };
  const firstEver = (r) => u.firstVisit[id[r]];
  const currency = copy('currency', firstEver);
  const noOrder = currency.labels.indexOf('(no order)') >= 0 ? currency.labels.indexOf('(no order)') : currency.labels.push('(no order)') - 1;

  const dims = {
    site: copy('site', firstEver),
    first_channel: copy('channel', firstEver),
    last_channel: copy('channel', (r) => latestVisit[r]),
    first_source: copy('utm_source', firstEver),
    first_campaign: copy('utm_campaign', firstEver),
    first_referrer: copy('referrer', firstEver),
    first_landing: copy('landing', firstEver),
    device: copy('device', firstEver),
    browser: copy('browser', firstEver),
    os: copy('os', firstEver),
    language: copy('language', firstEver),
    country: copy('country', firstEver),
    city: copy('city', firstEver),
    visits_band: made(BANDS, (r) => (visits[r] >= 6 ? 3 : visits[r] >= 3 ? 2 : visits[r] - 1)),
    step: made(STEPS, (r) => (orders[r] ? 3 : checkouts[r] ? 2 : carts[r] ? 1 : 0)),
    is_new: made(AGE, (r) => (u.born[id[r]] >= from ? 0 : 1)),
    converted: made(YES_NO, (r) => (orders[r] ? 1 : 0)),
    hit_error: made(YES_NO, (r) => (errors[r] ? 1 : 0)),
    currency: { codes: currency.codes.map((c, r) => (value[r] > 0 ? c : noOrder)), labels: currency.labels },
  };
  const days = new Uint8Array(n);
  for (let r = 0; r < n; r++) days[r] = bits(dayMask[r]);

  return { n, from, to, rowOf, id, first, last, events, visits, pages, carts, checkouts, orders, errors, value, engaged, days, dims };
}

/** Everything one user did in [from, to), oldest first: the detail behind a row. */
export function timeline(data, userId, from, to) {
  const { events: e } = data;
  const out = [];
  for (let i = 0; i < e.n; i++) {
    if (e.user[i] === userId && e.ts[i] >= from && e.ts[i] < to) out.push({ ts: e.ts[i], visit: e.visit[i], type: e.type[i], path: data.paths[e.path[i]], value: e.value[i] });
  }
  return out.sort((a, b) => a.ts - b.ts);
}
