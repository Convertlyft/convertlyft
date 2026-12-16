/**
 * Shared bot/automation UA denylist — the ONE source of truth consumed by
 * BOTH the tracker bundle (client-side filter) and /api/ingest (server-side
 * S5 defense). Never fork this list; drift between the two filters produces
 * events that pass one side and die on the other. Pure module: no imports,
 * safe to bundle into the browser tracker.
 *
 * Covers webdriver-class automation plus the high-volume and JS-executing
 * agents; deliberately NOT the full posthog-js ~90-string list.
 *
 * Ad-review crawlers (backlog 72): they land with the ad's click id, so a miss
 * here counts as `paid`. AdsBot-Google(-Mobile), Facebot and adidxbot match
 * `bot`; Mediapartners-Google and Google-Safety are named explicitly
 * (developers.google.com/search/docs/crawling-indexing/google-special-case-crawlers);
 * facebookexternalhit and meta-externalads/-agent/-fetcher match below
 * (developers.facebook.com/docs/sharing/webmasters/web-crawlers); adidxbot per
 * bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0. Addresses:
 * adreview-ip.ts.
 */
export const UA_DENYLIST_RE =
  /bot|crawl|spider|scrape|headless|phantom|slurp|archiver|bingpreview|lighthouse|pagespeed|gtmetrix|pingdom|uptime|ahrefs|semrush|mj12|dotbot|petalbot|dataprovider|prerender|puppeteer|playwright|cypress|selenium|webdriver|chatgpt|gptbot|oai-searchbot|claudebot|anthropic|perplexity|ccbot|bytespider|amazonbot|applebot|yandex|baiduspider|duckduckbot|googleother|google-inspectiontool|apis-google|mediapartners-google|google-safety|feedfetcher|facebookexternal|meta-external|twitterbot|linkedinbot|slackbot|whatsapp|telegrambot|discordbot|vercel-screenshot|sitebulb|screaming ?frog|python-requests|axios|node-fetch|curl|wget|okhttp|go-http|java\//i;

export function isBotUserAgent(ua: string): boolean {
  return UA_DENYLIST_RE.test(ua);
}
