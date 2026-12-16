// The Convertlyft tag on convertlyft.example itself — "we become customer #1".
//
// [removed when published: a note that named a real site or a private business detail]
// since 2026-08-08. The pre-rebuild Next landing rendered the tag from
// CONVERTLYFT_DOGFOOD_PUBLIC_KEY (.archive/web/app/page.tsx:417); the Gen 2 static
// site never did, so ingest for that workspace went dark on 2026-08-24. The key is
// PUBLIC (pk_, same thing every customer pastes into their own HTML), so it lives
// here rather than in an env var the GitHub Actions build would not have anyway.
//
// `build-staging.mjs --prod` calls this on every top-level marketing page. Staging
// and previews are left untagged on purpose: their visits would land in the
// production workspace under this key (tracker's ignore-dev list stops at
// localhost), and the whole point of that workspace is honest numbers.
export const DOGFOOD_PUBLIC_KEY = 'pk_00000000000000000000000000000000';
// G3 (owner, 2026-10-13): the marketing pages carry the keyed line the Swaps room asks for —
// /k/<key>/tracker.js. Deferred since the review pack (owner, 2026-10-19: no render-blocking scripts):
// it still runs before DOMContentLoaded, and Try a change is not sold on the site (S30/S33).
export const DOGFOOD_TAG = keyedTagFor(DOGFOOD_PUBLIC_KEY);

// The app at /app/ reports to its own workspace, `Convertlyft App`
// [removed when published: a note that named a real site or a private business detail]
// where it errors, kept apart from the marketing numbers above. Same
// prod-only rule, for the same reason.
export const APP_PUBLIC_KEY = 'pk_21264839f87bc176344aa1344fb71643';
export const APP_TAG = tagFor(APP_PUBLIC_KEY);

// Google Ads (owner, 2026-10-23): the AW- tag rides along with our own tag on the marketing pages only,
// prod only for the same reason. Config lives in /gads.js; the marketing CSP in staging/vercel.json allows
// Google's hosts. CVL-796 (owner, 2026-11-04): /gads.js loads Google's 153 KiB library itself, once the page is
// idle or at the first interaction, instead of an async tag here that every page paid for at load.
export const GOOGLE_ADS_TAG = '<script src="/gads.js" defer></script>';

function keyedTagFor(key) {
  return `<script src="https://convertlyft.example/k/${key}/tracker.js" data-workspace-key="${key}" defer></script>`;
}
function tagFor(key) {
  return `<script src="https://convertlyft.example/tracker.js" data-workspace-key="${key}" defer></script>`;
}

/** Returns the page with the tag as the last thing in <head>. Idempotent:
 *  a page already carrying a data-workspace-key is returned unchanged.
 *  Throws on a page with no </head> — silently skipping one would hide the
 *  exact page the tag is missing from. */
export function injectDogfoodTag(html, key = DOGFOOD_PUBLIC_KEY) {
  if (html.includes('data-workspace-key=')) return html;
  const at = html.indexOf('</head>');
  if (at === -1) throw new Error('no </head> to inject the dogfood tag before');
  const tag = key === DOGFOOD_PUBLIC_KEY ? `${DOGFOOD_TAG}\n${GOOGLE_ADS_TAG}` : tagFor(key);
  return `${html.slice(0, at)}${tag}\n${html.slice(at)}`;
}
