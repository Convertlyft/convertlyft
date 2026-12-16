// Tell IndexNow (Bing, Yandex, Seznam, Naver, Yep — and through Bing, ChatGPT
// search, Copilot and DuckDuckGo) which convertlyft.example pages changed. CVL-381.
// Google does not read IndexNow; it stays on the sitemap and Search Console.
//
//   node scripts/indexnow-ping.mjs --before sitemap-before.xml   # changed URLs only
//   node scripts/indexnow-ping.mjs --all                         # every sitemap URL
//   add --dry-run to print what would be sent and send nothing
//
// `deploy-prod.yml` snapshots the live sitemap before `deploy to production`
// and runs this after the probes. A URL is sent when it is new or its
// <lastmod> moved; re-pinging unchanged pages is what IndexNow asks us not to do.
//
// FAILS SOFT: an IndexNow outage must never turn a good deploy red, so every
// path exits 0 and the answer's status code is printed for the run log.
// 200 ok · 202 accepted (key check pending) · 403 key not valid · 422 URL not
// on host · 429 too many requests.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HOST = 'convertlyft.example';
// Public by design: IndexNow proves ownership by fetching this file from the
// site, so the key is not a secret. The file lives in `Home Page/site/`.
export const KEY = '3d383edfc4b0d767443f3cdaa3b4f444';

/** Map of <loc> → <lastmod> ('' when absent) from sitemap XML. */
export function parseSitemap(xml) {
  const out = new Map();
  for (const [, body] of (xml || '').matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = body.match(/<loc>\s*([^<]+?)\s*<\/loc>/)?.[1];
    if (loc) out.set(loc, body.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/)?.[1] ?? '');
  }
  return out;
}

/** URLs in `after` that are new, or whose lastmod differs from `before`. */
export function changedUrls(beforeXml, afterXml) {
  const before = parseSitemap(beforeXml);
  return [...parseSitemap(afterXml)].filter(([loc, mod]) => before.get(loc) !== mod).map(([loc]) => loc);
}

async function main(argv) {
  const all = argv.includes('--all');
  const dry = argv.includes('--dry-run');
  const beforePath = argv[argv.indexOf('--before') + 1];
  if (!all && !argv.includes('--before')) {
    console.error('usage: node scripts/indexnow-ping.mjs (--before <sitemap.xml> | --all) [--dry-run]');
    return;
  }
  const res = await fetch(`https://${HOST}/sitemap.xml`);
  if (!res.ok) return console.log(`indexnow: sitemap answered ${res.status}; nothing sent`);
  const after = await res.text();
  // A missing snapshot (the pre-deploy fetch failed) reads as empty, so every URL is sent.
  const before = all ? '' : existsSync(beforePath) ? readFileSync(beforePath, 'utf8') : '';
  const urlList = changedUrls(before, after);
  if (!urlList.length) return console.log('indexnow: no new or changed URLs in the sitemap; nothing sent');
  console.log(`indexnow: ${urlList.length} URL(s)\n  ${urlList.join('\n  ')}`);
  if (dry) return console.log('indexnow: --dry-run, nothing sent');
  const ping = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
  });
  console.log(`indexnow: api.indexnow.org answered ${ping.status} ${(await ping.text()).slice(0, 200)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => console.log(`indexnow: failed soft — ${e.message}`));
}
