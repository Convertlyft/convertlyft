// THE SITE'S REPORT ZONE IN THE BROWSER (K3, SPEED-SCALE-BUILD.md track K).
//
// The server counts a site's days, and writes its wall-clock times, in the site's report zone
// [removed when published: a note that named a real site or a private business detail]
// The roster (/workspaces) carries it as `reportZone`; the dashboard sets it here when the site on
// screen changes, and every label and wall-clock reading takes it from here — never the device's zone.
//
// ponytail: one zone per open dashboard (one site is on screen at a time), held in this module rather
// [removed when published: a note that named a real site or a private business detail]
// said before K3, and what every site from before 0323 still uses.

let current = 'Asia/Dubai';

/** Called by the dashboard with the roster's `reportZone` for the site on screen. */
export function setReportZone(zone) {
  if (typeof zone === 'string' && zone) current = zone;
}

/** The roster row of the site on screen, its zone set first: every label below then reads it (idempotent). */
export function withZone(site) {
  setReportZone(site.reportZone);
  return site;
}

/** The zone labels and wall clocks on screen are in. */
export const reportZone = () => current;

/* [removed when published: a note that named a real site or a private business detail] */
export function zoneWords(zone = current) {
  if (!zone || zone === 'UTC' || zone === 'Etc/UTC') return 'UTC';
  const parts = zone.split('/');
  // "America/North_Dakota/Center" is not a city: its own name ("Central Time") says it better.
  if (parts.length > 2) return longName(zone) ?? `${parts.slice(1).join(' ').replace(/_/g, ' ')} time`;
  return `${parts.pop().replace(/_/g, ' ')} time`;
}

function longName(zone) {
  try {
    // Newer ICU (Node 22.23+, some browsers) adds the place: "Central Time (Center, North Dakota)". Keep the zone's name.
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' })
      .formatToParts(Date.now()).find((p) => p.type === 'timeZoneName')?.value;
    return name ? name.replace(/\s*\([^)]*\)$/, '') : null;
  } catch {
    return null;
  }
}

const fmts = new Map();
function partsOf(ms, zone) {
  let f = fmts.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmts.set(zone, f);
  }
  return Object.fromEntries(f.formatToParts(ms).map((p) => [p.type, p.value]));
}

/** The instant `ms` as wall clock in `zone`: "YYYY-MM-DDTHH:MM:SS". */
export function zoneIso(ms, zone = current) {
  const p = partsOf(ms, zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** The calendar day of `ms` in `zone`, "YYYY-MM-DD". */
export const zoneDay = (ms, zone = current) => zoneIso(ms, zone).slice(0, 10);

/**
 * A wall clock the server wrote in the report zone ("YYYY-MM-DD HH:MM[:SS]" or with a T) as the instant
 * it names. ponytail: a wall time inside a spring-forward gap takes the offset after it.
 */
export function wallMs(wall, zone = current) {
  const iso = String(wall).replace(' ', 'T');
  const asUtc = Date.parse(`${iso.length === 16 ? `${iso}:00` : iso}Z`);
  if (Number.isNaN(asUtc)) return NaN;
  const off = (at) => Date.parse(`${zoneIso(at, zone)}Z`) - Math.floor(at / 1000) * 1000;
  return asUtc - off(asUtc - off(asUtc));
}

// ── TZ-1 (CVL-388): every time a person reads is the site's clock, never "UTC" ───────────────────

const msOf = (at) => (typeof at === 'number' ? at : Date.parse(at));

/** An instant as the site's "HH:MM". */
export const siteClock = (at, zone = current) => zoneIso(msOf(at), zone).slice(11, 16);

/** An instant's day at the site, "YYYY-MM-DD". */
export const siteDay = (at, zone = current) => zoneDay(msOf(at), zone);

/** A job that runs every day at a UTC clock time ("06:00"), as the site's clock on `now`'s day. */
export const utcClockAtSite = (utcHhmm, zone = current, now = new Date()) =>
  siteClock(`${now.toISOString().slice(0, 10)}T${utcHhmm}:00Z`, zone);

/* [removed when published: a note that named a real site or a private business detail] */
export function utcDaySpan(zone = current, now = new Date()) {
  const start = utcClockAtSite('00:00', zone, now);
  return start === '00:00' ? 'midnight to midnight' : `${start} to ${start}`;
}
