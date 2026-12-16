// CVL-995: a search engine's own host (google.com, www.bing.com, duckduckgo.com …), never a page that ranks. One
// pattern for the brief's candidate cut (seo-flow-briefs.mjs) and the brief-quality alert (packages/db brief-quality.ts),
// which first named it (CVL-621). A page on a search company's other sites (support.google.com) is not one.
export const SEARCH_HOST = /^(?:www\.)?(?:google|bing|duckduckgo|yahoo|search\.yahoo|r\.search\.yahoo|yandex|baidu)\.[a-z.]{2,12}$/i;
