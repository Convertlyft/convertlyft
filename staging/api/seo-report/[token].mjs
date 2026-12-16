/**
 * GET/POST /api/seo-report/<token> — once one crawl's SEO report, for somebody with no account (SEO-1 stories
 * 30–31), read by the `/r/<token>` page (`staging/vercel.json` → /app/report).
 *
 * CVL-388 S28: NO LINK OPENS WITHOUT SIGNING IN (owner grill Q26b). Every well-formed token now answers 410
 * `sign_in`, on our hosts and on an agency's, password or not; nothing is queried. The report page says so and
 * points at sign-in. The 0389 migration revoked every stored link, and nothing mints one any more
 * (apps/web/seo-share.mjs createShareRoutes answers 410).
 *
 * THE SHAPE IS STILL CHECKED FIRST, so `scripts/verify-deploy.mjs`'s probe of `/api/seo-report/x` reads 400 as
 * proof this function is deployed. Hand-written and committed: a rewrite or route whose target is a generated
 * file is silently dropped (`_lib/archive-router.mjs`, measured 2026-08-24).
 */

/** The column's CHECK (migration 0204); seo-share.mjs SHARE_TOKEN_RE. */
const TOKEN_RE = /^[A-Za-z0-9]{24}$/;

function tokenOf(req) {
  const bound = req.query?.token;
  if (typeof bound === 'string') return bound;
  const m = /^\/api\/seo-report\/([^/?#]*)/.exec(req.url ?? '');
  return m ? m[1] : '';
}

function refuse(res, status, error, extra = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  return res.end(JSON.stringify({ error, ...extra }));
}

// CVL-695: whether the page offers sign-in is this host's answer, made here. The page used to decide it from
// the host list in its own bundle, which put our domains in the agency's white-label page. The list's one owner
// is apps/web/report-host.mjs, vendored into staging/vendor/web by scripts/build-staging.mjs (as the middleware
// reads it); tests hand in the source itself.
let hostRule = null;
/** Test seam: the report-host module, or null to read the vendored one again. */
export function setHostRuleForTesting(rule) {
  hostRule = rule;
}
async function ownHost(req) {
  hostRule ??= await import('../../vendor/web/report-host.mjs');
  return hostRule.isOwnHost(req.headers?.host ?? '');
}

export default async function handler(req, res) {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, POST');
    return res.end();
  }
  if (!TOKEN_RE.test(tokenOf(req))) return refuse(res, 400, 'not_a_report_link');
  return refuse(res, 410, 'sign_in', { signIn: await ownHost(req) });
}
