// CVL-466: `Convertlyft-API-Version` on EVERY /api response, from ONE place.
//
// llms.txt promises it "on every /api response — including the 401 you get before you have a credential". That was
// true while `.archive/web/next.config.ts` served production: its `headers()` put the version on `/api/:path*`. It
// stopped being true when production moved to the `staging/` build (vercel.json + one Vercel function per file), and
// nothing replaced it. Measured on convertlyft.example 2026-10-23: no header on /api/reports/kpi (200 or 401),
// /api/stats/summary, /api/connect/channels or /api/workspaces/list; only the three documents, /api/skills and the MCP
// door set their own.
//
// WHY A vercel.json RULE, not code: production's /api is ~170 separate functions (85 hand-written wrappers, 83
// generated archived routes). A header rule is the one place every one of their answers passes through — 2xx, 3xx,
// every refusal, a 500 the archive router writes, an OPTIONS preflight — with nothing for a new route to forget.
//
// WHY STAMPED AT BUILD TIME, not committed: vercel.json takes no expressions, and a literal committed here would be a
// second copy of API_VERSION that every changelog entry had to remember. scripts/build-staging.mjs calls this with the
// newest changelog entry, the same read `.archive/web/lib/api-version.ts` makes, right before `vercel deploy` uploads
// staging/. The committed file never carries the rule (scripts/tests/cvl-466-api-version-every-response.test.ts).
//
// ONE VALUE, NEVER TWO: a header the FUNCTION sets wins over the vercel.json rule, which fills in only when the
// function sent none (measured 2026-10-24: POST /api/view-as/enter sets `referrer-policy: no-referrer`, vercel.json's
// /(.*) rule sets strict-origin-when-cross-origin, and the 405 carries no-referrer once). The routes that set the
// version themselves set API_VERSION, so the answer is one, equal value either way.
//
// Vercel's own NOT_FOUND page for an /api path no function serves gets the rule too (measured 2026-10-24: /api/foo/bar/baz
// 404 carries vercel.json's Referrer-Policy and X-Content-Type-Options).
//
// WHAT IT DOES NOT REACH: paths a caller reaches through a rewrite (/connect/*, /seo/*, /summary,
// mcp.convertlyft.example/mcp): a header `source` matches the path the caller asked for. The MCP door sets its own.

export const API_VERSION_HEADER = 'Convertlyft-API-Version';
export const API_VERSION_SOURCE = '/api/:path*';

const TOP_HEADERS = '\n  "headers": [\n';
const STAMPED_LINE = /^ {4}\{ "source": "\/api\/:path\*", "headers": \[\{ "key": "Convertlyft-API-Version", .*\n/m;

/**
 * vercel.json's text with the version rule as its first header rule. Idempotent: a rule an earlier build stamped is
 * replaced, never doubled. Textual, so the file's own layout is kept and the stamp is a one-line diff.
 * @param {string} text the vercel.json source
 * @param {string} version API_VERSION
 * @returns {string}
 */
export function stampApiVersion(text, version) {
  if (!/^\d{4}-\d{2}-\d{2}(\.\d+)?$/.test(version)) throw new Error(`api-version-header: not a version: ${version}`);
  const base = text.replace(STAMPED_LINE, '');
  const at = base.indexOf(TOP_HEADERS);
  if (at < 0) throw new Error('api-version-header: vercel.json has no top-level "headers" array');
  const rule = { source: API_VERSION_SOURCE, headers: [{ key: API_VERSION_HEADER, value: version }] };
  const line = `    { "source": "${rule.source}", "headers": [{ "key": "${API_VERSION_HEADER}", "value": "${version}" }] },\n`;
  const out = base.slice(0, at + TOP_HEADERS.length) + line + base.slice(at + TOP_HEADERS.length);
  const parsed = JSON.parse(out);
  if (JSON.stringify(parsed.headers?.[0]) !== JSON.stringify(rule)) {
    throw new Error('api-version-header: the stamped rule is not the first top-level header rule');
  }
  return out;
}
