// CVL-463 #4 (owner 2026-10-31): the brand check, pure, apart from seo-digest.ts so a test can import it without
// pulling the digest's plain-JS imports into apps/web's typecheck (their @ts-expect-error lines would read as unused).
import type { SeoWindow } from '../../packages/db/src/insight/signals-seo';

/** CVL-463 #4 (owner 2026-10-31): a new site is not judged on its own name until its first crawl is this old. */
export const BRAND_SETTLE_DAYS = 28;

/** Text as a brand match reads it (review of #1915): NFKC, lower case, every run of non-letters and non-digits one
 *  space, padded so a whole-word test is a substring test ("Acme Co." and "acme co"; Joe’s and Joe's; Coca-Cola). */
const brandText = (s: unknown): string => ` ${String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const hostOf = (s: unknown): string => String(s ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#:]/)[0]!.replace(/^www\./, '');
/** One site under another host: the same host, a subdomain of it, or its parent. */
const sameSite = (a: string, b: string): boolean => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/**
 * A tracked search for the site's own name that no market's newest checked page (30 days) showed the site for in its top
 * 10, by its own host, a subdomain or its parent, and whose "People also ask" questions name none of the brand's words.
 * Null when no brand search was checked, no page held questions (nothing to quote), or the site is younger than
 * BRAND_SETTLE_DAYS. Reads only what the rank check already stored (seo-brand-sql.mjs): nothing is bought. The date and
 * the question quoted come from one page, the newest that holds questions (review M1 of #1915), so the to-do never
 * says a page asked what another page asked.
 */
export function brandUnrecognisedOf(raw: Record<string, any>): SeoWindow['brandUnrecognised'] {
  const b = raw.brand ?? {};
  const terms: string[] = (Array.isArray(b.terms) ? b.terms : []).map((t: unknown) => String(t).trim()).filter(Boolean);
  if (!terms.length || !(Number(b.firstCrawlDays) >= BRAND_SETTLE_DAYS)) return null;
  const sites: string[] = (Array.isArray(b.sites) ? b.sites : []).map(hostOf).filter(Boolean);
  const words = terms.map(brandText).flatMap((t) => [t, ` ${t.replace(/ /g, '')} `]);
  const namesUs = (q: string): boolean => { const text = brandText(q); return words.some((w) => w.trim() !== '' && text.includes(w)); };
  const shown = (r: any): boolean => (r.status === 'ranked' && Number(r.position) <= 10)
    || (Array.isArray(r.top10) ? r.top10 : []).some((d: unknown) => sites.some((s) => sameSite(hostOf(d), s)));
  for (const brand of terms) {
    const key = brand.toLowerCase();
    const readings = (Array.isArray(b.readings) ? b.readings : []).filter((r: any) => String(r.keyword).trim().toLowerCase() === key)
      .sort((x: any, y: any) => String(y.runDate).localeCompare(String(x.runDate)));
    if (!readings.length || readings.some(shown)) continue;
    const questions: string[] = readings.flatMap((r: any) => (Array.isArray(r.questions) ? r.questions.map(String) : []));
    if (!questions.length || questions.some(namesUs)) continue;
    const quoted = readings.find((r: any) => Array.isArray(r.questions) && r.questions.length > 0)!;
    return { brand, date: String(quoted.runDate).slice(0, 10), question: String(quoted.questions[0]) };
  }
  return null;
}
