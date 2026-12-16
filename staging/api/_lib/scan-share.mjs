/**
 * CVL-607 (epic CVL-599 S7) — A SHARED RESULT LINK SAYS WHOSE AUDIT IT IS, AND ITS SCORE.
 *
 * /seo-audit?scan=<id> reaches /api/scan/page through staging/middleware.js (vercel.json's rewrites run after the
 * static files, so only the middleware can route a URL a static page also answers). For a FINISHED scan the page's
 * share tags (title, og:/twitter: title and description, og:image) name the site and its score; /api/scan/og draws
 * that card. Every number is the crawler's: the score is the head of its own overall display, a whole number 0–100,
 * and nothing is shown for a scan that is running, gone, or not scored.
 *
 * WORDS mirrors packages/db/src/owner-words.ts SCAN_SHARE (a staging function cannot import it;
 * staging/tests/scan-share.test.mjs pins the two equal).
 */

export const WORDS = {
  title: '{host}: SEO score {score} of 100',
  description: '{host} scored {score} on Convertlyft’s free SEO audit of its first {pages} pages. See every to-do and how to fix it.',
  descriptionOne: '{host} scored {score} on Convertlyft’s free SEO audit of its first page. See every to-do and how to fix it.',
  imageAlt: 'SEO score of {host}: {score} of 100',
  imageLine: 'Free SEO audit · first {pages} pages',
  imageLineOne: 'Free SEO audit · first page',
  imageLineBare: 'Free SEO audit',
  imageFoot: 'convertlyft.example/seo-audit',
  tabTitle: '{host} — {score}/100 · Free SEO audit',
  tabTitleSoFar: '{host} — {stage}, so far · Free SEO audit',
  tabTitleEnded: '{host} — {state} · Free SEO audit',
};

/** The scan id as the scan API takes it (staging/api/scan/stream.mjs); the middleware checks the same. */
export const SCAN_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** The longest host the card prints before it is cut with an ellipsis. */
export const HOST_MAX = 60;
/** The widest lowercase glyph of the card's face, in ems ('m', measured with resvg): the host's size is chosen so even
 *  a host of them fits the 1040 px between the margins (review of #1911: at 56 px only ~39 characters fit). */
export const WIDEST_EM = 0.87;
/** The host's font size on the card: 56 px, smaller for a host that would not fit. */
export const hostSize = (host) => Math.min(56, Math.floor(1040 / (host.length * WIDEST_EM)));

/** The site, as its host, from the crawler's start URL; null when there is none to read. */
function hostOf(startUrl) {
  try {
    const h = new URL(String(startUrl)).host.replace(/^www\./, '');
    return h ? (h.length > HOST_MAX ? `${h.slice(0, HOST_MAX - 1)}…` : h) : null;
  } catch { return null; }
}

/**
 * What a share says about one scan, from the crawler's own two answers (GET /api/crawl/status and /score): null unless
 * it finished, has a site, and its overall is scored with a whole-number head in 0–100.
 */
export function shareOf(status, score) {
  if (status?.run?.status !== 'done') return null;
  const host = hostOf(status.run.startUrl ?? status.run.url);
  const m = /^(\d{1,3})(?: — |$)/.exec(String(score?.overall?.display ?? ''));
  const n = m ? Number(m[1]) : NaN;
  if (!host || score?.overall?.state !== 'scored' || !Number.isInteger(n) || n < 0 || n > 100) return null;
  const pages = Number.isInteger(status.documents) && status.documents > 0 ? status.documents : null;
  return { host, score: n, pages };
}

const fill = (s, share) => s.replace(/\{host\}/g, share.host).replace(/\{score\}/g, String(share.score)).replace(/\{pages\}/g, String(share.pages));
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** The share's words, filled (the pages line only when the crawler counted them). */
export function shareWords(share) {
  const description = share.pages === null ? null : fill(share.pages === 1 ? WORDS.descriptionOne : WORDS.description, share);
  return { title: fill(WORDS.title, share), tabTitle: fill(WORDS.tabTitle, share), description, imageAlt: fill(WORDS.imageAlt, share) };
}

/**
 * The built page with this scan's share tags in place of the page's own: <title>, og:title, og:description,
 * twitter:title, twitter:description, og:image and twitter:image (the card at /api/scan/og), their alts and og:url. Each value is
 * escaped for an attribute. A tag the page does not have is left out, never invented.
 */
export function withShareTags(html, share, { origin, scanId }) {
  const w = shareWords(share);
  const id = encodeURIComponent(scanId);
  const set = (re, value) => { html = html.replace(re, (_m, open, close) => `${open}${attr(value)}${close}`); };
  // CVL-602: the tab names the site first; the share tags keep the share's title.
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${attr(w.tabTitle)}</title>`);
  set(/(<meta property="og:title" content=")[^"]*(")/, w.title);
  set(/(<meta name="twitter:title" content=")[^"]*(")/, w.title);
  if (w.description) {
    set(/(<meta property="og:description" content=")[^"]*(")/, w.description);
    set(/(<meta name="twitter:description" content=")[^"]*(")/, w.description);
  }
  set(/(<meta property="og:image" content=")[^"]*(")/, `${origin}/api/scan/og?scan=${id}`);
  set(/(<meta name="twitter:image" content=")[^"]*(")/, `${origin}/api/scan/og?scan=${id}`);
  set(/(<meta property="og:image:alt" content=")[^"]*(")/, w.imageAlt);
  set(/(<meta name="twitter:image:alt" content=")[^"]*(")/, w.imageAlt);
  set(/(<meta property="og:url" content=")[^"]*(")/, `${origin}/seo-audit?scan=${id}`);
  return html;
}

/** The 1200×630 card, as SVG for the renderer: the host, the score large, and the line under it. Text XML-escaped. */
export function ogSvg(share) {
  const band = share.score < 50 ? '#d1453b' : share.score < 80 ? '#c98a0b' : '#1f9d55';
  const line = share.pages === null ? WORDS.imageLineBare : (share.pages === 1 ? WORDS.imageLineOne : fill(WORDS.imageLine, share));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#ffffff"/>
<rect x="0" y="0" width="1200" height="12" fill="${band}"/>
<text x="80" y="150" font-family="Schibsted Grotesk" font-size="${hostSize(share.host)}" fill="#0f172a">${xml(share.host)}</text>
<text x="80" y="390" font-family="Schibsted Grotesk" font-size="220" fill="${band}">${share.score}</text>
<text x="${share.score === 100 ? 470 : share.score >= 10 ? 340 : 210}" y="390" font-family="Schibsted Grotesk" font-size="64" fill="#64748b">/ 100</text>
<text x="80" y="480" font-family="Schibsted Grotesk" font-size="40" fill="#334155">${xml(line)}</text>
<text x="80" y="570" font-family="Schibsted Grotesk" font-size="32" fill="#64748b">${xml(WORDS.imageFoot)}</text>
</svg>`;
}
