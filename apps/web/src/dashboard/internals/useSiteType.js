import { useLiveJson } from './useLiveJson';
import { CONNECT_BASE } from './channels-logic';
import { setPurchaseSite } from './eventNames';
import { withZone } from './reportZone';

/**
 * The site's type (shop, service, lead_gen, saas, content), or null until it is known or while it needs the
 * owner. Home and Traffic both read it, so the same number carries the same word in both rooms (CVL-388 S10-1).
 */
export function useSiteType(ws) {
  return useSiteTypeRead(ws).type;
}

/** The same type, and whether it is still our own guess (status 'estimated') rather than the owner's answer (CVL-921 S8). */
export function useSiteTypeRead(ws) {
  const { data: site } = useLiveJson(ws ? `${CONNECT_BASE}/connect/page-types/site-type?ws=${ws}` : null);
  const st = site?.siteType;
  const type = st && st.status !== 'needs_you' ? st.type ?? null : null;
  return { type, guessed: type !== null && st.status === 'estimated' };
}

/** The roster row of the site on screen, with what every label below reads set first: its zone and what a purchase is called (CVL-572). */
export function useSiteOnScreen(site, ws) {
  setPurchaseSite(useSiteType(ws));
  return withZone(site);
}
