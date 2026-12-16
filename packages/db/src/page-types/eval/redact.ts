import { createHash } from 'node:crypto';
import type { PageFacts } from '../page-facts';

/**
 * REDACTION of the evaluation set's page text (Page types PT6, code review B2).
 *
 * The set keeps public page content so labellers and the eval can read it, but a committed file must
 * not carry who the site is or how to reach a person. Every text field (title, h1, description,
 * main text) is rewritten:
 *   e-mail addresses                          → ‹email›
 *   social handles (@name)                    → ‹handle›
 *   phone numbers (+971 / 00971 / any +CC, and
 * [removed when published: a note that named a real site or a private business detail]
 *   the site's own host, with and without www → ‹site›
 *   the site's brand (title suffix shared by
 *   most pages, and the host's first label)   → ‹brand›
 * Redaction changes text only: page facts (schema types, forms, contact link counts) stay as they
 * were, so the rules readings do not move.
 */

/** A social handle (@name), matched after the e-mails are gone. */
export const HANDLE = /(^|[^\w@])@[A-Za-z0-9_.]{3,}/g;
export const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** International (+CC or 00CC) then digits with spaces, dots, dashes or brackets between them. */
const PHONE_INTL = /(?:\+|\b00)\d{1,3}[\s.\-()]*(?:\d[\s.\-()]*){6,12}\d/g;
/* [removed when published: a note that named a real site or a private business detail] */
const PHONE_LOCAL = /\b0\d{1,2}[\s.-]?\d{3}[\s.-]?\d{4}\b|\b800[\s.-]?\d{3,7}\b/g;

export const PHONE_PATTERNS: readonly RegExp[] = [PHONE_INTL, PHONE_LOCAL];

/** Hosts look like this inside text. */
export const HOST_TOKEN = /\b(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** The one-way fingerprint of a host kept in the snapshot, so a test can prove the host is gone without naming it. */
export const hostHash = (host: string): string => createHash('sha256').update(bare(host)).digest('hex').slice(0, 16);

/* [removed when published: a note that named a real site or a private business detail] */
export const labelOf = (host: string): string => bare(host).split('.')[0]!;

export interface SiteIdentity {
  host: string;
  brands: string[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A title segment shared by at least this share of the site's titles is the site's name. */
export const BRAND_TITLE_SHARE = 0.25;

/**
 * The site's brand, from its pages: every title segment (titles split on " | ", " - ", " – ", " — ",
 * ": ") that at least BRAND_TITLE_SHARE of the titles share (two at least), and the host's first label
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * owner's name in the body text), from an untracked list.
 */
export function siteIdentity(url: string, titles: ReadonlyArray<string | null | undefined>, extra: readonly string[] = []): SiteIdentity {
  const host = bare(new URL(url).hostname);
  const brands = new Set<string>(extra.filter((x) => x.trim().length >= 3));
  const counts = new Map<string, number>();
  const named = titles.filter((t): t is string => typeof t === 'string' && t.trim() !== '');
  for (const t of named) {
    for (const seg of new Set(t.split(/\s+[|\-–—]\s+|:\s+/).map((x) => x.trim()))) {
      if (seg.length >= 3 && seg !== '‹brand›') counts.set(seg, (counts.get(seg) ?? 0) + 1);
    }
  }
  for (const [seg, n] of counts) if (n >= 2 && n >= named.length * BRAND_TITLE_SHARE) brands.add(seg);
  const label = labelOf(host);
  if (/^[a-z][a-z0-9]{3,}$/.test(label)) brands.add(label);
  return { host, brands: [...brands].sort((a, b) => b.length - a.length) };
}

/** A brand as a pattern: a host label lets spaces or hyphens between its letters; a phrase is matched as written, any case. */
function brandPattern(b: string): RegExp {
  // [removed when published: a note that named a real site or a private business detail]
  if (/^[a-z0-9]+$/.test(b)) return new RegExp(`(?<![A-Za-z0-9])${b.split('').map(escape).join('[\\s-]?')}`, 'gi');
  return new RegExp(/^[\w\s-]+$/.test(b) ? `(?<![A-Za-z0-9])${escape(b)}(?![A-Za-z0-9])` : escape(b), 'gi');
}

export function redactText(text: string | null | undefined, id: SiteIdentity): string | null {
  if (typeof text !== 'string') return null;
  let out = text.replace(EMAIL, '‹email›').replace(HANDLE, '$1‹handle›');
  for (const p of PHONE_PATTERNS) out = out.replace(p, '‹phone›');
  out = out.replace(new RegExp(`\\b(?:https?://)?(?:www\\.)?${escape(id.host)}\\b`, 'gi'), '‹site›');
  for (const b of id.brands) out = out.replace(brandPattern(b), '‹brand›');
  return out;
}

export interface RedactableContent {
  title: string | null;
  h1: string | null;
  description: string | null;
  pageFacts: PageFacts | null;
}

/** The same content with every text field redacted (title, h1, description, main text, product name); other page facts untouched. */
export function redactContent<T extends RedactableContent>(c: T, id: SiteIdentity): T {
  return {
    ...c,
    title: redactText(c.title, id),
    h1: redactText(c.h1, id),
    description: redactText(c.description, id),
    pageFacts: c.pageFacts
      ? {
        ...c.pageFacts,
        ...(typeof c.pageFacts.mainText === 'string' ? { mainText: redactText(c.pageFacts.mainText, id) ?? '' } : {}),
        // The product's schema name is text too (it often carries the brand); price, SKU and currency stay.
        ...(c.pageFacts.product ? { product: { ...c.pageFacts.product, name: redactText(c.pageFacts.product.name, id) } } : {}),
      }
      : c.pageFacts,
  };
}

/** A brand as it appears in an address slug: words joined by hyphens (or not at all), any case. */
function slugPattern(b: string): RegExp {
  if (/^[a-z0-9]+$/.test(b)) return brandPattern(b);
  const words = b.trim().split(/\s+/).map(escape);
  return new RegExp(`(?<![A-Za-z0-9])${words.join('[\s_-]*')}(?![A-Za-z0-9])`, 'gi');
}

/**
 * The site's brand inside its URL path: each segment's brand words → ‹brand›, decoded; the structure
 * the rules read (/products/, /pages/, /blogs/news/, the locale) and every other word stay. A path with
 * no brand in it comes back unchanged, byte for byte.
 */
export function redactPath(path: string, id: SiteIdentity): string {
  return path.split('/').map((seg) => {
    let text = seg;
    try {
      text = decodeURIComponent(seg);
    } catch {
      // not valid percent-encoding: read as written
    }
    let out = text;
    for (const b of id.brands) out = out.replace(slugPattern(b), '‹brand›');
    return out === text ? seg : out;
  }).join('/');
}
