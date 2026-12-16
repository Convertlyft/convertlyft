import { collapseWhitespace } from './text-guards';

/**
 * Owner 2026-10-20 (support@ audit): every email about a site names the site, so an owner of several
 * can tell them apart. One label for every sender: the site's address without the scheme or www
 * [removed when published: a note that named a real site or a private business detail]
 */
export function siteLabel(ws: { name: string; site_url?: string | null }): string {
  if (ws.site_url) {
    try {
      return new URL(ws.site_url).hostname.replace(/^www\./, '');
    } catch {
      /* not an address: the name says it */
    }
  }
  return ws.name;
}

/* [removed when published: a note that named a real site or a private business detail]
 *  line break must not open a second header line in the Subject. */
export const withSite = (site: string, subject: string): string => {
  const name = collapseWhitespace(site);
  return subject.startsWith(`${name}: `) ? subject : `${name}: ${subject}`;
};
