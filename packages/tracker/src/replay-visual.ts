/**
 * Visual replay — stylesheet capture.
 *
 * This module is deliberately NOT a second node serializer: the masking rules
 * live in `replay.ts` alone, and splitting them is how a guarantee rots. What
 * lives here is the one thing that is not node serialization at all — reading
 * the page's stylesheets so the player can draw what the visitor saw.
 *
 * THE BOUNDS, owner-locked:
 *
 *  - SAME-ORIGIN sheets are serialized rule by rule (`cssRules` throws
 *    SecurityError on a cross-origin sheet, which is the browser itself
 *    enforcing the boundary — we catch it and count it, we do not work
 *    around it). Cross-origin CSS is never fetched, never proxied, and its
 *    bytes never enter a recording.
 *  - A blocked sheet still has a URL, and that URL is kept (`links`). The
 *    player emits it as a `<link rel="stylesheet">` inside the playback
 *    sandbox and lets the VIEWER's browser load it from the site, exactly as
 *    the visitor's browser did. This is how rrweb replays third-party CSS and
 *    it is why neither of us needs a proxy: reading a sheet's rules is
 *    same-origin-restricted, loading one has never been. The honest residue
 *    moves rather than disappearing — a sheet with no usable URL is still
 *    counted in `blocked`, and the player still names it on screen. What a
 *    linked sheet cannot promise is that it is the SAME CSS the visitor saw:
 *    it is whatever that URL serves at playback time, so a site that has
 *    redeployed since replays against today's stylesheet.
 *  - The capture is TEXT OF RULES, never bytes of fonts or images. `url(...)`
 *    references inside the rules stay references, made absolute against the
 *    sheet they came from (CVL-473) so the player never has to guess a base.
 *  - Nothing here runs unless the workspace opted into visual replay AND the
 *    tag carries `data-cvl-replay-visual="true"`. `replay.ts` calls this only
 *    on that path.
 */

export interface StyleCapture {
  /** Serialized rule text, one entry per readable sheet, order preserved. */
  css: string[];
  /** Sheets the browser refused to expose (cross-origin). Honest count. */
  blocked: number;
  /**
   * Absolute http(s) URLs of sheets whose rules were unreadable, plus any
   * `<link rel=stylesheet>` the CSSOM never populated. The player links these;
   * it never fetches them itself.
   */
  links: string[];
}

/** Only a URL the player can hand to a browser is worth keeping. */
const isLoadableHref = (href: unknown): href is string =>
  typeof href === 'string' && /^https?:\/\//.test(href);

/** `url(x)`, `url('x')`, `url("x")` — the reference without its quotes. */
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

/**
 * CVL-473: make every relative `url(...)` in rule text absolute against the
 * sheet it came from. `rule.cssText` keeps the reference as written, and the
 * rule text loses its sheet the moment it is joined into the recording, so a
 * Next.js font at `url(../media/x.woff2)` inside /_next/static/chunks/a.css
 * could only ever be guessed at playback (and was guessed wrong, against the
 * page URL). Absolute URLs, `data:` and `#fragment` (an SVG ref into the page
 * itself) are left alone; a base that is not http(s) changes nothing.
 */
export function absolutizeCssUrls(text: string, base: unknown): string {
  if (!isLoadableHref(base)) return text;
  return text.replace(CSS_URL_RE, (whole, _q: string, ref: string) => {
    const r = ref.trim();
    if (!r || r[0] === '#' || /^[a-z][a-z\d+.-]*:/i.test(r)) return whole;
    try {
      // Always quoted, with the characters that could end the string or the url() percent-encoded.
      const href = new URL(r, base).href.replace(/["'()\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      return `url("${href}")`;
    } catch {
      return whole;
    }
  });
}

/**
 * Serialize every stylesheet the page will let us read.
 *
 * `document.styleSheets` order is cascade order, so the array is replayed in
 * the same order and the cascade is preserved. Duplicate rule text (a sheet
 * `@import`ed twice, the same file linked from two pages of an SPA) is sent
 * once — the dedupe key is the serialized text itself, so identical content
 * collapses and different content never does.
 *
 * Inline `<style>` elements ARE `document.styleSheets` entries in a real
 * browser and are covered by the same walk. Where the CSSOM is not populated
 * for a style element at all (`sheet === null` — happy-dom, a detached node,
 * a parser-inserted tag that never applied), its text is captured directly,
 * because an inline style block is same-origin by construction.
 */
export function captureStyles(doc: Document = document): StyleCapture {
  const css: string[] = [];
  const seen = new Set<string>();
  const links: string[] = [];
  const linked = new Set<string>();
  let blocked = 0;

  const link = (href: unknown): void => {
    if (!isLoadableHref(href) || linked.has(href)) return;
    linked.add(href);
    links.push(href);
  };

  const push = (text: string): void => {
    const t = text.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      css.push(t);
    }
  };

  try {
    for (const sheet of Array.from(doc.styleSheets || [])) {
      try {
        const rules = sheet.cssRules;
        if (!rules) continue;
        let text = '';
        for (const rule of Array.from(rules)) text += `${rule.cssText}\n`;
        // A linked sheet's url()s are relative to the sheet; an inline <style>'s to the page.
        const href = (sheet as { href?: unknown }).href;
        push(absolutizeCssUrls(text, isLoadableHref(href) ? href : doc.baseURI));
      } catch {
        // SecurityError: a cross-origin sheet. We cannot read its rules and we
        // do not try to — but the URL is not a secret, and handing it to the
        // player turns "N sheets could not be read" into a page that is
        // actually styled. A sheet with no loadable URL stays pure residue.
        blocked++;
        link((sheet as { href?: unknown }).href);
      }
    }
  } catch {
    /* no styleSheets at all — the inline-style fallback below still runs */
  }

  try {
    for (const el of Array.from(doc.querySelectorAll('style'))) {
      if ((el as HTMLStyleElement).sheet) continue; // already walked above
      push(absolutizeCssUrls(el.textContent || '', doc.baseURI));
    }
  } catch {
    /* a page this unusual degrades to the sheets we did read */
  }

  // A `<link rel=stylesheet>` that is media-gated, still in flight, or was
  // never parsed into the CSSOM has no `sheet`, so the walk above cannot see
  // it at all. Its href is still what the page styles itself with.
  try {
    for (const el of Array.from(doc.querySelectorAll('link[rel~="stylesheet"]'))) {
      if ((el as HTMLLinkElement).sheet) continue;
      link((el as HTMLLinkElement).href);
    }
  } catch {
    /* same degradation as above */
  }

  return { css, blocked, links };
}
