/**
 * CVL-461 S29 (PR 1620 review): whether the crawler's page reader may pre-mark a page, ONE gate for every door (Site
 * audit, the dashboard, the MCP and What to do): the crawler verified that page's judgement field, and the page's
 * language has a measured bar (D26). The rules are packages/db/src/insight/page-intent.ts pathLocale and
 * judgement-languages.ts, which a server module cannot import (TypeScript); scripts/tests/s29-reader-gate.test.ts
 * pins this copy to them.
 */
const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/i;
/** The languages the crawler keeps a `judgements.<lang>` field for (crawl-digest.ts JUDGED_LANGUAGES). */
const JUDGED_LANGUAGES = new Set(['ar', 'en', 'es']);
/** D26: the languages whose answers may act (judgement-languages.ts MEASURED_JUDGEMENT_LANGUAGES). */
const MEASURED_LANGUAGES = new Set(['en']);

function localeOf(url) {
  let path = String(url ?? '');
  try { if (/^https?:\/\//i.test(path)) path = new URL(path).pathname; } catch { /* keep it as given */ }
  const first = path.split(/[?#]/)[0].toLowerCase().split('/').filter(Boolean)[0];
  return first && LOCALE.test(first) ? first.slice(0, 2) : null;
}
const primary = (s) => (typeof s === 'string' && s.trim() ? s.trim().split(/[-_]/)[0].toLowerCase() : null);

/** `lang`: the page's declared language when known; `crawler`: the run's summary.crawler (its verifiedFields). */
export function readerMayAct(url, lang, crawler) {
  const locale = localeOf(url);
  const field = locale && JUDGED_LANGUAGES.has(locale) ? `judgements.${locale}` : 'judgements.en';
  const fields = Array.isArray(crawler?.verifiedFields) ? crawler.verifiedFields : [];
  return fields.includes(field) && MEASURED_LANGUAGES.has(primary(lang) ?? primary(locale) ?? 'en');
}
