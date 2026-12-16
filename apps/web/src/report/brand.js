/**
 * AN AGENCY'S BRAND ON A SHARED REPORT (SEO-1 story 31): which colours go
 * where, and the text that sits on them.
 *
 * The workspace's brand (apps/web/seo-white-label.mjs) is a name, a logo and
 * two colours the agency picked freely, so nothing here may assume a colour is
 * dark or light. Each colour is used only as a BACKGROUND — the header band
 * (the main colour) and the page's one button (the accent) — and the text on
 * it is black or white, whichever contrasts more. That choice always clears
 * WCAG AA for normal text: the worse of the two is at least 4.58:1 for every
 * colour there is, so an agency cannot pick its way into an axe failure.
 *
 * NOTHING OF OURS, EITHER WAY. With no brand set the report carries no header
 * at all — not ours in its place.
 *
 * WHY THIS FILE IS HERE, beside the report entry, and not in the room's
 * folder: tests/seo-layout-guard.test.ts holds every colour in
 * src/dashboard/seo to one of our theme tokens, and these are by definition
 * not ours — the agency's own colours, and black and white as WCAG defines
 * them. Nothing in the room reads this file; SeoReportPage.jsx does.
 */

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** WCAG relative luminance of `#rrggbb`. */
export function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `hex`. */
export function inkOn(hex) {
  return contrastRatio(hex, '#000000') >= contrastRatio(hex, '#ffffff') ? '#000000' : '#ffffff';
}

const colour = (value) => (typeof value === 'string' && HEX_RE.test(value) ? value.toLowerCase() : null);

/**
 * Where the brand goes, or null when there is none:
 *   band    the header's background and text (null: a header on the page's own white)
 *   button  the Save / Open button's background and text (null: the theme's own)
 */
export function brandLook(brand) {
  if (!brand || !(brand.name || brand.logo || brand.primaryColor || brand.accentColor)) return null;
  const main = colour(brand.primaryColor);
  const accent = colour(brand.accentColor) ?? main;
  return {
    name: typeof brand.name === 'string' && brand.name.trim() !== '' ? brand.name.trim() : null,
    logo: typeof brand.logo === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(brand.logo) ? brand.logo : null,
    band: main ? { bg: main, fg: inkOn(main) } : null,
    button: accent ? { bg: accent, fg: inkOn(accent) } : null,
  };
}

/** The tab's title, and the PDF's: the report's own, then the agency's name. */
export function reportTitle(host, brand) {
  const base = host ? `SEO audit of ${host}` : 'SEO audit';
  const name = brandLook(brand)?.name;
  return name ? `${base} · ${name}` : base;
}
