// G7 (SPEED-SCALE-BUILD): the dashboard half of the point-and-click picker.
// The owner's own page is opened with ?cvl_pick; the tag there loads
// /picker.js, which posts the clicked element back here. Only a message from
// [removed when published: a note that named a real site or a private business detail]
// shape the picker sends.

const bare = (host) => String(host || '').toLowerCase().replace(/^www\./, '');

/** The page to open for picking, or null when the site has no usable address. */
export function pickUrl(siteUrl, path = '/') {
  try {
    const u = new URL(siteUrl);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.pathname = path && path.startsWith('/') ? path : '/';
    u.search = '';
    u.hash = '';
    u.searchParams.set('cvl_pick', '1');
    return u.toString();
  } catch {
    return null;
  }
}

/** The pick a message carries, or null when it is not one from this site. */
export function readPick(event, siteUrl) {
  let site;
  let from;
  try {
    site = new URL(siteUrl);
    from = new URL(event?.origin ?? '');
  } catch {
    return null;
  }
  if (bare(from.hostname) !== bare(site.hostname)) return null;
  const d = event?.data;
  if (!d || d.type !== 'cvl-pick') return null;
  if (typeof d.selector !== 'string' || d.selector === '' || d.selector.length > 300) return null;
  const text = typeof d.text === 'string' ? d.text.slice(0, 2000) : '';
  const path = typeof d.path === 'string' && d.path.startsWith('/') ? d.path.slice(0, 300) : '/';
  return { selector: d.selector, text, path };
}

/**
 * Open the owner's page to pick, and call `onPick` once with what they
 * clicked. Opened inside the click so the browser allows it; returns a
 * function that stops listening.
 */
export function startPick(siteUrl, path, onPick) {
  const url = pickUrl(siteUrl, path);
  if (!url || typeof window === 'undefined') return () => undefined;
  const listen = (event) => {
    const pick = readPick(event, siteUrl);
    if (!pick) return;
    window.removeEventListener('message', listen);
    onPick(pick);
  };
  window.addEventListener('message', listen);
  // Not `noopener`: the page needs `window.opener` to send the pick back.
  window.open(url, '_blank');
  return () => window.removeEventListener('message', listen);
}
