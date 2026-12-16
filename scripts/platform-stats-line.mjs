// CVL-787 VS5 (owner, 3 Nov) and VS5b (4 Nov): the home page's stats card under the hero, written into the page at
// build (build-staging.mjs --prod) from production's GET /api/public/platform-stats. Visitors without script and
// crawlers read the same card. CVL-820 (owner, 6 Nov): the live ticker in Home Page/site/home.js re-reads the same
// endpoint while the page is open and changes only the figures' digits and the note's time (tabular figures, room
// held), so nothing moves.
//
// The source (Home Page/site/index.html), right after the hero, tile words from owner-words PLATFORM_STATS:
//   <section aria-label="Convertlyft in numbers" class="stats" data-platform-stats hidden> … <li><b data-stat="events"></b><span>events processed</span></li> …
// [removed when published: a note that named a real site or a private business detail]
// the computer's row in global.css; em, not ch: the fallback font's "0" is narrower, so a ch room would move at the swap; owner 7 Nov: a figure that gains a digit moves no other tile. A phone's grid holds its columns), the note "Updated 6 Nov, 14:35 UTC", and the card shows. Without (a staging build, a failed
// read, the endpoint not live yet), the card goes; it is all four tiles or none.

export const PLATFORM_STATS_URL = 'https://convertlyft.example/api/public/platform-stats';
const KEYS = ['events', 'visits', 'websites', 'audits'];
const BAND = /<!--[^>]*-->\n<section aria-label="Convertlyft in numbers" class="stats" data-platform-stats hidden>([\s\S]*?)<\/section>\n/;
const STAT = /<b data-stat="(events|visits|websites|audits)"><\/b>/g;
/* [removed when published: a note that named a real site or a private business detail] */
export const DISPLAY = /^[1-9]\d{0,2}(,\d{3})*\+$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** CVL-820: the note's day and time, from the endpoint's updated_at ("2026-11-06T14:35Z" → "Updated 6 Nov, 14:35 UTC"); no line at all for anything else. */
export function updatedLine(at) {
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/.exec(String(at ?? ''));
  return m && !Number.isNaN(new Date(at).getTime()) ? `Updated ${Number(m[2])} ${MONTHS[m[1] - 1]}, ${m[3]}:${m[4]} UTC` : '';
}
/* [removed when published: a note that named a real site or a private business detail] */
// [removed when published: a note that named a real site or a private business detail]
const room = (display) => +(`${(10 ** display.replace(/\D/g, '').length).toLocaleString('en-US')}+`.length * 0.65).toFixed(2);

/** The endpoint's answer, or null for anything that is not exactly its shape. */
export async function readPlatformStats(url = PLATFORM_STATS_URL, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const body = await res.json();
    return KEYS.every((k) => DISPLAY.test(String(body?.[k]?.display ?? ''))) ? body : null;
  } catch {
    return null;
  }
}

/** The page with the figures written into the card, or with the card (and its comment) removed when there are none. */
export function fillPlatformStats(html, stats) {
  return html.replace(BAND, (whole, inner) => (stats
    ? whole.replace(' hidden>', '>').replace(inner, inner.replace(STAT, (_, k) => `<b data-stat="${k}" style="--room:${room(stats[k].display)}em">${stats[k].display}</b>`).replace('<span data-stats-asof></span>', `<span data-stats-asof>${updatedLine(stats.updated_at)}</span>`))
    : ''));
}

/** CVL-795: /seo-audit's one line ("<b data-stat="audits"></b> SEO audits run."); with no figures it stays empty, and site CSS hides it. */
export function fillStatLine(html, stats) {
  return stats ? html.replace(STAT, (_, k) => `<b data-stat="${k}">${stats[k].display}</b>`) : html;
}
