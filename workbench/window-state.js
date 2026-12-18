// CVL-994 A1: what ONE window asks of the program and tells it (rendering review 30 Nov, findings 1 and 2). No DOM, so
// check-window.mjs loads it in node.

/** A Pages read for this window: always names the window's own question, so its site and dates are this window's,
 * never whatever another window or the terminal last put on the shared screen. Page and device only where used. */
export function pagesUrl(tab, { path = '', device = '', question, kind = '' }) {
  const q = new URLSearchParams({ question });
  if ((tab === 'clicks' || tab === 'scroll' || tab === 'map') && path) q.set('path', path);
  if (tab === 'map' && kind) q.set('kind', kind);
  if (tab !== 'outbound' && tab !== 'list' && device) q.set('device', device);
  return `/api/pages/${tab}?${q}`;
}

/** report(byUser): a window tells the program its question only once the owner has used it (a click, Back, focus), so
 * opening a window, or a second tab, never takes the screen the terminal follows. After that, every change is told. */
export function createReporter(post) {
  let used = false;
  return (byUser = false) => {
    if (byUser) used = true;
    if (used) post();
  };
}

// CVL-994 A3: the Pages tabs' dates in the header's words. Pages count whole UTC days (the click roll-ups are by UTC
// hour); the Users answer may count the site's own days, so that is said, with its dates when they differ.
// ponytail: UTC only on Pages; read zone-aligned hours if a site's owner needs the Pages days to be the site's.
const dShort = (t, zone = 'UTC') => new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short' }).format(t);
const span = (from, to, zone) => (to - from <= 864e5 ? dShort(from, zone) : `${dShort(from, zone)} to ${dShort(to - 1, zone)}`);
/** "Last 7 days: 23 Nov to 29 Nov, whole UTC days." plus the site's own days when the header counts them. */
export function pagesDates({ range, to_day: toDay, from, to }, header) {
  const days = Math.round((to - from) / 864e5);
  const words = toDay ? `${days} days to ${toDay}` : range === '1d' ? 'Yesterday' : `Last ${days} days`;
  let s = `${words}: ${span(from, to)}, ${days === 1 ? 'a whole UTC day' : 'whole UTC days'}.`;
  if (header?.zone) {
    const theirs = span(header.from, header.to, header.zone);
    s += ` The Users answer counts the site's own days (${header.zone})${theirs === span(from, to) ? '' : `: ${theirs}`}.`;
  }
  return s;
}
/** The clicks tab: a page whose clicks start inside the range says so; none stored says that. */
export function pagesSince(since, from) {
  if (!since) return 'This page has no stored clicks.';
  const t = Date.parse(`${since}T00:00:00Z`);
  return t > from ? `This page's clicks are stored from ${dShort(t)}, so the days before have none.` : '';
}
