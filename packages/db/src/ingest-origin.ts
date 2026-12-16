/**
 * The public key is on every page of the owner's site, so another site could
 * paste it and fill the owner's reports (audit 2026-10-10). A browser always
 * names the page in Origin: another site's page is refused; the site's host,
 * www. and any subdomain pass. No Origin or "null" (a server, a sandboxed
 * Shopify pixel) passes — a non-browser can type any Origin, so this stops
 * other people's pages, not a forger. A workspace with no site takes anything.
 *
 * ONE COPY for every tracker-facing lane: the event lane
 * (.archive/web/app/api/ingest/route.ts) imports it from @convertlyft/db, and
 * the replay, rec and heatmap lanes in staging/api load the bundle
 * scripts/build-staging.mjs vendors from this file.
 */
export function originAllowed(origin: string | null | undefined, siteUrl: string | null | undefined): boolean {
  if (!origin || origin === 'null' || !siteUrl) return true;
  let host: string;
  let site: string;
  try {
    site = new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return true; // ponytail: an unparseable site_url is the owner's typo, not an attack; ingest as before
  }
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false; // CVL-834: an Origin that does not parse (e.g. invalid punycode) is no page of the site's
  }
  // CVL-827: a visitor reading the site through Google Translate. Google names that page `<host>.translate.goog`, the
  // [removed when published: a note that named a real site or a private business detail]
  // its www. pass, exactly: never another site's, a subdomain's, or a host that merely ends in translate.goog's name.
  const translated = (h: string) => `${h.replace(/-/g, '--').replace(/\./g, '-')}.translate.goog`;
  return host === site || host.endsWith(`.${site}`) || host === translated(site) || host === translated(`www.${site}`);
}
