import { LOCATIONS } from './locations';

// S4 (SEO marginal gains, owner rulings 2026-10-15 Q3/Q5): the country is filled in for the owner
// [removed when published: a note that named a real site or a private business detail]
// customers are, so it is not guessed: the owner picks. Never a silent default.

/** The country a site's own address names, or null. */
export function guessCountry(siteUrl) {
  let host = '';
  try { host = new URL(/^https?:\/\//i.test(String(siteUrl ?? '')) ? siteUrl : `https://${siteUrl}`).hostname; } catch { return null; }
  const tld = host.split('.').pop() ?? '';
  if (tld.length !== 2) return null;
  const iso = tld.toUpperCase(); // the table spells the UK 'UK', as its address does
  const loc = LOCATIONS.find((l) => l.short === iso && !l.adsOnly);
  return loc ? { code: loc.code, label: loc.label, tld: `.${tld}` } : null;
}

/** Countries the keyword data serves, for the picker. */
export const MARKET_COUNTRIES = LOCATIONS.filter((l) => !l.adsOnly).map((l) => ({ code: l.code, label: l.label }));
