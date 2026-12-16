// Admin clock rules (decisions doc §5, R19): UTC everywhere in admin, with a
// [removed when published: a note that named a real site or a private business detail]
// the screens draw them.

export const DEFAULT_ZONE = 'UTC';
/** First in the picker: UTC and the owner's own zone; the rest follow from Intl. */
export const PINNED_ZONES = ['UTC', 'Asia/Dubai'];

/** Every zone the browser knows, pinned ones first, no duplicates. */
export function zoneOptions(supported = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []) {
  return [...PINNED_ZONES, ...supported.filter((z) => !PINNED_ZONES.includes(z))];
}

/** A zone name the runtime accepts, else UTC. */
export function safeZone(zone) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_ZONE;
  }
}

function parts(value, zone) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeZone(zone), year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
}

/** "2026-10-11 14:05:09 UTC" — a timestamp in the chosen zone, always labelled. */
export function formatAt(value, zone = DEFAULT_ZONE) {
  const p = parts(value, zone);
  if (!p) return '';
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${safeZone(zone)}`;
}

/** "14:05:09 UTC" — the header clock. */
export function clockLabel(value, zone = DEFAULT_ZONE) {
  const p = parts(value, zone);
  return p ? `${p.hour}:${p.minute}:${p.second} ${safeZone(zone)}` : '';
}

/** "Updated 14:05 UTC" — when the numbers on a screen were read (Stripe's pattern, §10). */
export function updatedLabel(value, zone = DEFAULT_ZONE) {
  const p = parts(value, zone);
  return p ? `Updated ${p.hour}:${p.minute} ${safeZone(zone)}` : '';
}
