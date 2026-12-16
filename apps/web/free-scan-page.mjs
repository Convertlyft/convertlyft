// CVL-602 R2 (owner 2026-10-30: "server-render it", then hydrate): /seo-audit?scan=<id> for a FINISHED free scan is
// the built seo-audit.html with the scan's report already in it. staging/api/scan/page.mjs serves it; this is what it
// puts in, and nothing else of the page changes:
//   - the report's HTML (free-scan-report-server.jsx) in the page's empty report slot;
//   - a data block, <script type="application/json" id="cvl-scan-report">: never executed, so script-src does not
//     apply, with every <, >, &, U+2028 and U+2029 escaped so no crawler string can close it;
//   - the hydration script, an external /seo-audit-report.js (script-src 'self'), deferred: the paint is the HTML's;
//   - <html data-scan-report="ssr">, which the page's own scripts read; the head script's text is untouched, so its
//     CSP hash in staging/vercel.json stays the same;
//   (The tab title and share tags are CVL-607's, from the owner's SCAN_SHARE words: staging/api/_lib/scan-share.mjs.)
// A page without the slot is never half-filled: injectReport answers null and the handler serves the static page.
export { FREE_SCAN_ID, PAGE_TIMEOUT_MS, readFinishedScan } from './free-scan-report.mjs';
export { renderFreeScanReport } from './src/free-tools/free-scan-report-server.jsx';

/** The empty slot seo-audit.html keeps for the report. */
export const REPORT_SLOT = '<div id="scanReport" hidden></div>';
export const REPORT_DATA_ID = 'cvl-scan-report';
export const HYDRATE_SRC = '/seo-audit-report.js';

const UNSAFE = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };
/** JSON that cannot end its <script> element or break a line in old parsers. */
export const safeJson = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => UNSAFE[c]);


/**
 * The built page with the finished scan's report in it, or null when the page has no slot (or no single <title>,
 * <html> or </body>) to put it in.
 * @param {string} html the built seo-audit.html
 * @param {{ report: { native1: object, target: string | null, scannedAt: string | null }, markup: string }} parts
 */
export function injectReport(html, { report, markup }) {
  const once = (s) => html.indexOf(s) !== -1 && html.indexOf(s) === html.lastIndexOf(s);
  if (!once(REPORT_SLOT) || !once('</body>') || !/<title>[^<]*<\/title>/.test(html) || !/<html[\s>]/.test(html)) return null;
  return html
    .replace(/<html(?=[\s>])/, '<html data-scan-report="ssr"')
        .replace(REPORT_SLOT, () => `<div id="scanReport">${markup}</div>`)
    .replace('</body>', () => `<script type="application/json" id="${REPORT_DATA_ID}">${safeJson(report)}</script>\n`
      + `<script src="${HYDRATE_SRC}" defer></script>\n</body>`);
}
