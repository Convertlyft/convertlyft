// SAMPLE DATA ONLY. Every event is invented by a seeded generator, so the
// [removed when published: a note that named a real site or a private business detail]
//
// The output has the shape a tracker produces: a stream of raw events. Each
// event belongs to a visit and each visit to a user. Nothing is rolled up in
// this file; that is rollup.js.

export const HOUR = 36e5;
export const DAY = 24 * HOUR;
export const DAYS = 60;
export const END = Date.UTC(2026, 10, 21); // exclusive: complete through 20 Nov 2026
export const START = END - DAYS * DAY;
const INCIDENT = Date.UTC(2026, 10, 16); // a planted checkout fault on one site, worth finding
const SALE = [Date.UTC(2026, 10, 6), Date.UTC(2026, 10, 10)]; // a planted four-day sale

// The kinds of event in the sample, and which of them count as a conversion.
export const EVENT_TYPES = ['Page view', 'Add to cart', 'Checkout started', 'Purchase', 'Booking sent', 'Error'];
export const [PAGE, CART, CHECKOUT, PURCHASE, BOOKING, ERROR] = [0, 1, 2, 3, 4, 5];
export const CONVERTS = [false, false, false, true, true, false];

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// W([['a', 3], ['b', 1]]) returns a picker that gives 'a' three times in four.
const W = (pairs) => {
  const total = pairs.reduce((s, p) => s + p[1], 0);
  return (r) => {
    let x = r() * total;
    for (const [v, w] of pairs) if ((x -= w) < 0) return v;
    return pairs[pairs.length - 1][0];
  };
};

const GEO = {
  'United States': { city: W([['New York', 22], ['Los Angeles', 18], ['Chicago', 12], ['Houston', 9], ['Seattle', 9], ['Austin', 8], ['Denver', 7], ['Boston', 7], ['Atlanta', 8]]), lang: W([['en-US', 93], ['es-US', 7]]) },
  'United Kingdom': { city: W([['London', 55], ['Manchester', 20], ['Bristol', 12], ['Edinburgh', 13]]), lang: W([['en-GB', 100]]) },
  'United Arab Emirates': { city: W([['Dubai', 58], ['Abu Dhabi', 26], ['Sharjah', 16]]), lang: W([['en-AE', 55], ['ar-AE', 35], ['hi-IN', 10]]) },
  'Saudi Arabia': { city: W([['Riyadh', 60], ['Jeddah', 40]]), lang: W([['ar-SA', 80], ['en-US', 20]]) },
  Germany: { city: W([['Berlin', 40], ['Munich', 32], ['Hamburg', 28]]), lang: W([['de-DE', 90], ['en-GB', 10]]) },
  Canada: { city: W([['Toronto', 50], ['Vancouver', 30], ['Montreal', 20]]), lang: W([['en-CA', 80], ['fr-CA', 20]]) },
  Australia: { city: W([['Sydney', 55], ['Melbourne', 45]]), lang: W([['en-AU', 100]]) },
  Netherlands: { city: W([['Amsterdam', 60], ['Rotterdam', 40]]), lang: W([['nl-NL', 75], ['en-GB', 25]]) },
  France: { city: W([['Paris', 65], ['Lyon', 35]]), lang: W([['fr-FR', 95], ['en-GB', 5]]) },
  India: { city: W([['Mumbai', 45], ['Bengaluru', 35], ['Delhi', 20]]), lang: W([['en-IN', 75], ['hi-IN', 25]]) },
};
const HOME_WEST = W([['United States', 64], ['Canada', 9], ['United Kingdom', 9], ['Germany', 5], ['Australia', 5], ['Netherlands', 3], ['France', 3], ['India', 2]]);
const HOME_GULF = W([['United Arab Emirates', 72], ['Saudi Arabia', 12], ['India', 7], ['United Kingdom', 5], ['United States', 4]]);

// Five made-up sites. `cr` is the base chance a visit converts, `aov` the typical order.
const SITES = [
  { name: 'fernhill-bikes.example', w: 30, cur: 'USD', cr: 0.021, aov: 310, sale: true, home: HOME_WEST, done: '/checkout/thank-you',
    page: W([['/', 26], ['/collections/gravel-bikes', 17], ['/products/fernhill-gr2', 15], ['/products/trail-helmet', 10], ['/collections/sale', 11], ['/blogs/journal/gravel-tyre-guide', 15], ['/pages/size-guide', 6]]) },
  { name: 'saltmarsh-coffee.example', w: 24, cur: 'USD', cr: 0.032, aov: 42, sale: true, home: HOME_WEST, done: '/checkout/thank-you',
    page: W([['/', 30], ['/collections/beans', 18], ['/products/house-espresso', 16], ['/products/monthly-subscription', 13], ['/blogs/brew/pour-over-ratio', 17], ['/pages/wholesale', 6]]) },
  { name: 'lanternlight-books.example', w: 20, cur: 'USD', cr: 0.019, aov: 31, home: HOME_WEST, done: '/checkout/thank-you',
    page: W([['/', 26], ['/collections/new-releases', 19], ['/products/the-salt-road', 15], ['/products/gift-card', 8], ['/blogs/reading-lists/winter', 24], ['/pages/events', 8]]) },
  { name: 'dunes-home.example', w: 16, cur: 'AED', cr: 0.014, aov: 520, home: HOME_GULF, done: '/checkout/thank-you',
    page: W([['/', 29], ['/collections/sofas', 23], ['/products/majlis-floor-set', 18], ['/collections/lighting', 16], ['/pages/delivery-uae', 14]]) },
  { name: 'brightwell-dental.example', w: 10, cur: null, cr: 0.045, aov: 0, home: HOME_WEST, done: '/book/confirmed',
    page: W([['/', 32], ['/services/implants', 22], ['/services/whitening', 18], ['/pricing', 15], ['/blog/how-long-do-implants-last', 13]]) },
];

// `cr` multiplies the site's conversion chance, `mob` is the share on a phone,
// `ret` the share of visits by someone seen before, `sale` the lift during the sale.
const AI = W([['chatgpt.com', 62], ['perplexity.ai', 22], ['gemini.google.com', 16]]);
const CHANNELS = [
  { name: 'Organic search', w: 26, cr: 1.0, mob: 0.55, ref: W([['google.com', 86], ['bing.com', 8], ['duckduckgo.com', 6]]) },
  { name: 'Direct', w: 20, cr: 1.3, mob: 0.45, ret: 0.5 },
  { name: 'Paid search', w: 14, cr: 1.4, mob: 0.5, src: W([['google', 85], ['bing', 15]]), camp: W([['brand-search', 45], ['nonbrand-category', 35], ['competitor-terms', 20]]) },
  { name: 'Paid social', w: 14, cr: 0.45, mob: 0.84, bounce: 0.38, sale: 1.6, src: W([['facebook', 48], ['instagram', 37], ['tiktok', 15]]), camp: W([['prospecting-lookalike', 50], ['retargeting-30d', 30], ['always-on-video', 20]]) },
  { name: 'Email', w: 7, cr: 2.2, mob: 0.6, ret: 0.7, sale: 2.4, src: W([['klaviyo', 70], ['newsletter', 30]]), camp: W([['weekly-digest', 60], ['back-in-stock', 40]]) },
  { name: 'Referral', w: 5, cr: 0.9, mob: 0.4, ref: W([['gearjournal.example', 40], ['dailydeals.example', 35], ['localguide.example', 25]]) },
  { name: 'Organic social', w: 5, cr: 0.5, mob: 0.8, ref: W([['instagram.com', 45], ['reddit.com', 25], ['youtube.com', 20], ['pinterest.com', 10]]) },
  { name: 'Paid shopping', w: 4, cr: 1.5, mob: 0.6, src: W([['google', 100]]), camp: W([['shopping-all-products', 100]]) },
  { name: 'AI assistant', w: 3, cr: 1.6, mob: 0.3, src: AI, ai: true },
  { name: 'Campaign', w: 2, cr: 1.1, mob: 0.6, src: W([['partner-newsletter', 60], ['qr-flyer', 40]]), camp: W([['partner-drop', 100]]) },
];

const pickSite = W(SITES.map((s, i) => [i, s.w]));
const pickChannel = W(CHANNELS.map((c) => [c, c.w]));
const pickChannelSale = W(CHANNELS.map((c) => [c, c.w * (c.sale || 1)]));
const pickHour = W([2, 1.5, 1.2, 1, 1, 1.4, 2, 3, 4, 5, 5.5, 6, 6.5, 7, 7.5, 7.5, 7.8, 8, 8, 7.5, 6.5, 5, 4, 3].map((w, h) => [h, w]));
const WEEKDAY_LIFT = [1.08, 0.98, 0.97, 0.96, 0.98, 1.0, 1.1]; // Sunday first
const DEVICE_LIFT = { Desktop: 1.45, Mobile: 0.72, Tablet: 1.0 };

const IOS = W([['Safari', 82], ['Chrome', 14], ['Firefox', 4]]);
const ANDROID = W([['Chrome', 78], ['Samsung Internet', 17], ['Firefox', 5]]);
const DESK_OS = W([['Windows', 62], ['macOS', 30], ['Linux', 5], ['ChromeOS', 3]]);
const MAC = W([['Safari', 48], ['Chrome', 44], ['Firefox', 8]]);
const WIN = W([['Chrome', 66], ['Edge', 24], ['Firefox', 10]]);

function tech(r, mob) {
  const x = r();
  if (x < mob) {
    const os = r() < 0.56 ? 'iOS' : 'Android';
    return { device: 'Mobile', os, browser: (os === 'iOS' ? IOS : ANDROID)(r) };
  }
  if (x < mob + 0.04) {
    const apple = r() < 0.7;
    return { device: 'Tablet', os: apple ? 'iPadOS' : 'Android', browser: apple ? 'Safari' : 'Chrome' };
  }
  const os = DESK_OS(r);
  return { device: 'Desktop', os, browser: os === 'macOS' ? MAC(r) : os === 'Windows' ? WIN(r) : r() < 0.7 ? 'Chrome' : 'Firefox' };
}

// One dictionary-encoded column: small integer codes plus the list of labels.
class Col {
  constructor() { this.codes = []; this.labels = []; this.map = new Map(); }
  code(label) {
    let c = this.map.get(label);
    if (c === undefined) { c = this.labels.length; this.labels.push(label); this.map.set(label, c); }
    return c;
  }
  push(label) { this.codes.push(this.code(label)); }
  pack() { return { codes: Uint16Array.from(this.codes), labels: this.labels }; }
}

const VISIT_KEYS = ['site', 'channel', 'utm_source', 'utm_campaign', 'referrer', 'landing', 'device', 'browser', 'os', 'language', 'country', 'city', 'currency'];

export function buildData(seed = 20261121) {
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const inSale = (t) => t >= SALE[0] && t < SALE[1];

  const vd = Object.fromEntries(VISIT_KEYS.map((k) => [k, new Col()]));
  const vUser = [], vStart = [], vEngaged = [];
  const eTs = [], eUser = [], eVisit = [], eType = [], ePath = [], eValue = [];
  const paths = new Col();
  const pools = SITES.map(() => []);
  const people = [null]; // what stays the same about a user from visit to visit

  for (let d = 0; d < DAYS; d++) {
    const day = START + d * DAY;
    const sale = inSale(day);
    const count = Math.round(1280 * WEEKDAY_LIFT[new Date(day).getUTCDay()] * (0.9 + (0.2 * d) / DAYS) * (0.95 + 0.1 * r()) * (sale ? 1.22 : 1));
    for (let k = 0; k < count; k++) {
      const t = day + pickHour(r) * HOUR + Math.floor(r() * HOUR);
      const si = pickSite(r), site = SITES[si];
      const onSale = sale && site.sale;
      const ch = (onSale ? pickChannelSale : pickChannel)(r);
      const src = ch.src ? ch.src(r) : null;
      const camp = ch.camp ? (onSale && ch.sale && r() < 0.7 ? 'autumn-sale' : ch.camp(r)) : null;
      const ref = ch.ai ? src : ch.ref ? ch.ref(r) : null;

      // Someone seen before keeps their place and, most of the time, their device.
      const pool = pools[si];
      const ret = pool.length > 200 && r() < (ch.ret ?? 0.26);
      let uid, who;
      if (ret) {
        uid = pool[pool.length - 1 - Math.floor(r() * Math.min(pool.length, 6000))];
        who = people[uid];
      } else {
        uid = people.length;
        const country = site.home(r), geo = GEO[country];
        who = { country, city: geo.city(r), lang: geo.lang(r), tk: tech(r, ch.mob) };
        people.push(who);
        pool.push(uid);
      }
      const tk = ret && r() < 0.12 ? tech(r, ch.mob) : who.tk;

      const hit = si === 0 && tk.os === 'iOS' && tk.browser === 'Safari' && t >= INCIDENT;
      const crashed = r() < (hit ? 0.36 : 0.012);
      const p = site.cr * ch.cr * DEVICE_LIFT[tk.device] * (ret ? 1.8 : 1) * (onSale ? 1.2 : 1) * (hit ? 0.12 : 1);
      const conv = !crashed && r() < p;
      const bounce = !conv && r() < (ch.bounce ?? 0.24);
      const engaged = bounce ? (r() < 0.6 ? 0 : Math.round(1000 + r() * 3000)) : Math.min(1.2e6, Math.round(Math.exp(Math.log(38000) + 0.9 * gauss()) * (conv ? 2.2 : 1)));
      const pages = engaged === 0 ? 1 : Math.min(30, 1 + Math.floor(-Math.log(1 - r()) * 1.8));
      const order = conv && site.aov ? Math.round(site.aov * Math.exp(0.45 * gauss()) * 100) / 100 : 0;
      const landing = site.page(r);
      const shop = site.aov > 0;
      const stuck = hit && crashed && r() < 0.8; // the planted fault: the error lands at checkout
      const carted = shop && (conv || stuck || (pages > 1 && r() < 0.09));
      const checkout = shop && (conv || stuck || (carted && r() < 0.4));

      const v = vUser.length;
      vUser.push(uid); vStart.push(t); vEngaged.push(engaged);
      vd.site.push(site.name); vd.channel.push(ch.name);
      vd.utm_source.push(src || '(none)'); vd.utm_campaign.push(camp || '(none)'); vd.referrer.push(ref || '(none)');
      vd.landing.push(landing);
      vd.device.push(tk.device); vd.browser.push(tk.browser); vd.os.push(tk.os);
      vd.language.push(who.lang); vd.country.push(who.country); vd.city.push(who.city);
      vd.currency.push(site.cur || '(no order)');

      // The visit's events, in the order they happened.
      let at = t;
      const emit = (type, path, value = 0) => {
        eTs.push(at); eUser.push(uid); eVisit.push(v); eType.push(type); ePath.push(paths.code(path)); eValue.push(value);
        at += 4000 + Math.floor(r() * 70000);
      };
      emit(PAGE, landing);
      for (let i = 1; i < pages; i++) emit(PAGE, site.page(r));
      if (carted) emit(CART, '/cart');
      if (checkout) { emit(PAGE, '/checkout'); emit(CHECKOUT, '/checkout'); }
      if (!shop && conv) emit(PAGE, '/book');
      if (crashed) emit(ERROR, checkout ? '/checkout' : landing);
      if (conv) emit(shop ? PURCHASE : BOOKING, site.done, order);
    }
  }

  // When each user was first seen, and on which visit: read back from the events themselves.
  const max = people.length - 1;
  const born = new Float64Array(max + 1).fill(Infinity), firstVisit = new Int32Array(max + 1).fill(-1);
  for (let i = 0; i < eTs.length; i++) if (eTs[i] < born[eUser[i]]) { born[eUser[i]] = eTs[i]; firstVisit[eUser[i]] = eVisit[i]; }

  return {
    n: eTs.length,
    events: { n: eTs.length, ts: Float64Array.from(eTs), user: Uint32Array.from(eUser), visit: Uint32Array.from(eVisit), type: Uint8Array.from(eType), path: Uint16Array.from(ePath), value: Float32Array.from(eValue) },
    paths: paths.labels,
    visits: { n: vUser.length, user: Uint32Array.from(vUser), start: Float64Array.from(vStart), engaged: Uint32Array.from(vEngaged), dims: Object.fromEntries(VISIT_KEYS.map((k) => [k, vd[k].pack()])) },
    users: { max, born, firstVisit },
  };
}
