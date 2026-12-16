/**
 * GET /s/<token> — once one shared Ask answer, for somebody who was not the owner.
 *
 * CVL-388 S28: NO LINK OPENS WITHOUT SIGNING IN (owner grill Q26b). The share link was the only unauthenticated
 * read of an answer; it now answers 410 to everyone, with one sentence and the way in. Nothing is queried: no
 * pool, no row, so an old link learns nothing about what it once named. The 0389 migration nulled every stored
 * `ask_turns.share_token`, and nothing mints one any more (ask-share.ts).
 *
 * THE SHAPE IS STILL CHECKED FIRST, so `scripts/verify-deploy.mjs`'s probe of `/s/x` reads 400 as proof the
 * rewrite fired (a dropped rewrite answers the static 404 page instead). This file stays hand-written and
 * committed: `staging/vercel.json` rewrites `/s/:token` here, and a rewrite whose destination is a generated file
 * is silently dropped (`_lib/archive-router.mjs`, measured 2026-08-24).
 */

/** The column's old CHECK, applied before anything else. */
const TOKEN_RE = /^[A-Za-z0-9]{12}$/;

const STYLE = `
  body{margin:0;font-family:var(--sans);color:var(--ink);background:var(--bg);line-height:1.55;-webkit-font-smoothing:antialiased}
  main{padding:40px 20px 64px}
  .prose{max-width:700px;margin:0 auto;font-size:16px}
  .prose a{display:block;width:fit-content;margin:20px 0 0;padding:10px 16px;background:var(--brand-500);color:#fff;text-decoration:none;border-radius:var(--r);font-weight:600}
`;

/** Shared links are switched off: the sentence, and the way in. */
export const GONE_HTML =
  '<!doctype html>\n<html lang="en" data-theme="light">\n<head>\n' +
  '<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
  '<meta name="robots" content="noindex,nofollow">\n' +
  '<title>Sign in to see this answer</title>\n' +
  '<link rel="stylesheet" href="/fonts.css">\n' +
  '<link rel="stylesheet" href="/site.css">\n' +
  `<style>${STYLE}</style>\n` +
  '</head>\n<body>\n<main><div class="prose">' +
  '<p>Links that open without signing in are switched off. Sign in to Convertlyft to see the answers on your site.</p>' +
  '<a href="/app">Sign in</a>' +
  '</div></main>\n</body>\n</html>\n';

/** The token: what the platform bound from the rewrite (`req.query`) first,
 *  else the last path segment of `/s/<token>` or `/api/s/<token>` —
 *  `_lib/archive-router.mjs#boundParams` says why that order. */
function tokenOf(req) {
  const bound = req.query?.token;
  if (typeof bound === 'string') return bound;
  const m = /^\/(?:api\/)?s\/([^/?#]*)/.exec(req.url ?? '');
  return m ? m[1] : '';
}

export default async function handler(req, res) {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET');
    return res.end();
  }
  if (!TOKEN_RE.test(tokenOf(req))) {
    res.statusCode = 400;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    return res.end('That is not a share link.\n');
  }
  res.statusCode = 410;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(GONE_HTML);
}
