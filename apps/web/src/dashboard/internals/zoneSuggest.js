// CVL-921 S9 (owner ruling 2026-11-15, to-do 9): A SITE COUNTED ON ONE CLOCK WHILE ITS PEOPLE ARE ON ANOTHER.
// Home reads where the people on screen were (/summary's countries, people by country). When more than half of at
// least COMPARE_FLOOR people were in one country, and that country's clock is not the one the site's days are counted
// in, Home offers that clock once. A country with several clocks (the US, Australia) is offered only the browser's own
// zone when it is one of them: the country alone does not say which. Nothing changes until the owner presses it.

import { countryName } from './homeFormat';
import { COMPARE_FLOOR } from './homeMetrics';
import { zoneWords } from './reportZone';

/** The zones of a country (ISO code), from the browser's own tz data; [] where it cannot say. */
function zonesOf(code) {
  if (!/^[A-Za-z]{2}$/.test(code ?? '')) return [];
  try {
    const loc = new Intl.Locale(`und-${code.toUpperCase()}`);
    return (typeof loc.getTimeZones === 'function' ? loc.getTimeZones() : loc.timeZones) ?? [];
  } catch {
    return [];
  }
}

/** Minutes ahead of UTC in `zone` at instant `ms`. */
function offset(zone, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
}

/** Same wall clock in January and in July: one clock, whatever its name. */
function sameClock(a, b) {
  const y = new Date().getUTCFullYear();
  return [Date.UTC(y, 0, 15), Date.UTC(y, 6, 15)].every((ms) => offset(a, ms) === offset(b, ms));
}

/** { zone, country, share } to offer, or null. */
export function suggestZone({ countries, sightings, current, browser }) {
  if (!Array.isArray(countries) || !(sightings >= COMPARE_FLOOR)) return null;
  const top = countries.reduce((a, c) => (c.value > (a?.value ?? 0) ? c : a), null);
  if (!top || top.value * 2 <= sightings) return null;
  const zones = zonesOf(top.label);
  const zone = zones.length === 1 ? zones[0] : zones.includes(browser) ? browser : null;
  if (!zone || !current) return null;
  try {
    if (sameClock(zone, current)) return null;
  } catch {
    return null;
  }
  return { zone, country: top.label, share: top.value / sightings };
}

/* [removed when published: a note that named a real site or a private business detail] */
export const zoneLine = (s, current) =>
  `${Math.round(s.share * 100)}% of the people on these days were in ${countryName(s.country)}, but this site counts its days in ${zoneWords(current)}. Count them in ${zoneWords(s.zone)} instead?`;

export const useZone = (zone) => `Use ${zoneWords(zone)}`;
export const NOT_NOW = 'Not now';
