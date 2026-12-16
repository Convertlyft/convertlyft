/**
 * The /pricing page's shared chrome: /product's head links, header and footer, and `head()`. The page itself is pricing-page-v2.mjs (CVL-448 (a): the price-book page with its credits
 * figures, its credits FAQ and the /pricing/credits help page are retired; staging/api/pricing.mjs serves
 * the v2 ladder whatever CVL_PRICING_V2 says). apps/web/tests/pricing-page-chrome.test.ts pins the header
 * and footer to /product's byte-for-byte, so drift fails CI.
 */

const SITE = 'https://convertlyft.example';

export function fmt(n) {
  return new Intl.NumberFormat('en-US').format(n);
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/* ---- the site chrome: /product's head links, header and footer, with Pricing as the current page ---- */

const HEAD_LINKS = `
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon-32.png" type="image/png" sizes="32x32">
<link rel="icon" href="/assets/favicon-16.png" type="image/png" sizes="16x16">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="manifest" href="/assets/site.webmanifest">`;

export const HEAD_SCRIPTS = `
<script src="/webmcp-trial.js" defer></script>
<script src="/site-webmcp.js" defer></script>
<script src="/signed-in.js" defer></script>
<script src="/nav-menu.js" defer></script>`;

/** CVL-795: the icons the header and footer use. A marketing page carries them at the top of its body. */
export const SPRITE = `<svg aria-hidden="true" height="0" style="position:absolute" width="0"><symbol id="chev" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6"></path></symbol><symbol id="menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"></path></symbol><symbol id="mark" viewBox="0 0 24 24"><path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="4"></path><path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" fill="none" stroke="#0B7A55" stroke-linecap="round" stroke-linejoin="round" stroke-width="3"></path></symbol></svg>`;

export const NAV = `
<header class="nav">
<a class="wordmark" href="/"><svg class="markicon" aria-hidden="true"><use href="#mark"></use></svg>convertlyft</a>
<details class="nav-toggle"><summary aria-label="Menu"><svg class="i24" aria-hidden="true"><use href="#menu"></use></svg></summary></details>
<nav class="nav-links" aria-label="Main">
<details class="drop" name="site-nav"><summary>Product <svg aria-hidden="true" class="i16"><use href="#chev"></use></svg></summary><div class="drop-panel">
<a href="/product">Product overview</a><a href="/how-it-works">How it works</a><a href="/session-replay">Visit recordings</a><a href="/heatmaps">Heatmaps</a><a href="/funnel-analysis">Funnel analysis</a><a href="/error-tracking">Error tracking</a><a href="/page-speed">Page speed</a><a href="/pricing#seo-reports">SEO reports</a><a href="/rank-tracking">Rank tracking</a><a href="/search-console">Search Console</a><a href="/seo-content-brief">SEO content briefs</a>
</div></details>
<a href="/seo-audit">Free SEO audit</a>
<details class="drop" name="site-nav"><summary>Free tools <svg aria-hidden="true" class="i16"><use href="#chev"></use></svg></summary><div class="drop-panel">
<a href="/agent-readiness">AI agent readiness check</a><a href="/webmcp">WebMCP checker</a><a href="/free-tools">All free SEO tools</a>
</div></details>
<a href="/plugins">Plugins</a>
<a href="/developers">Developers</a>
<details class="drop" name="site-nav"><summary>Resources <svg aria-hidden="true" class="i16"><use href="#chev"></use></svg></summary><div class="drop-panel">
<a href="/blog">Blog</a><a href="/conversion-rate-optimization-tools">CRO tools</a><a href="/what-is-an-seo-audit">What is an SEO audit?</a><a href="/web-analytics-platforms">Web analytics platforms</a><a href="/product-analytics-tools">Product analytics tools</a><a href="/free-website-analytics">Free website analytics</a><a href="/ga4-terms">GA4 terms</a><a href="/research/platform-seo-benchmark">Platform SEO benchmark</a>
</div></details>
<a href="/pricing" class="cur" aria-current="page">Pricing</a>
<a href="/try">Demo</a>
<form class="signin" action="/app" method="get"><button type="submit">Sign in</button></form>
<a class="btn brand small" href="/start">Start free</a>
</nav>
</header>`;

export const FOOTER = `
<footer class="foot wrap">
<div class="foot-cols">
<div><h2>Product</h2><a href="/product">Product</a><a href="/session-replay">Visit recordings</a><a href="/heatmaps">Heatmaps</a><a href="/funnel-analysis">Funnel analysis</a><a href="/error-tracking">Error tracking</a><a href="/page-speed">Page speed</a><a href="/rank-tracking">Rank tracking</a><a href="/search-console">Search Console</a><a href="/seo-content-brief">SEO content briefs</a><a href="/pricing#seo-reports">SEO reports</a><a href="/how-it-works">How it works</a><a href="/plugins">Plugins</a><a href="/pricing" class="cur" aria-current="page">Pricing</a><a href="/try">Demo</a><a href="/developers">Developers</a></div>
<div><h2>Free tools</h2><a href="/seo-audit">Free SEO audit</a><a href="/agent-readiness">AI agent readiness check</a><a href="/webmcp">WebMCP checker</a><a href="/roas-calculator">ROAS calculator</a><a href="/free-tools">All free SEO tools</a></div>
<div><h2>Compare</h2><a href="/hotjar-alternative">Hotjar alternative</a><a href="/google-analytics-alternative">Google Analytics alternative</a><a href="/microsoft-clarity-alternative">Microsoft Clarity alternative</a><a href="/mixpanel-alternative">Mixpanel alternative</a><a href="/posthog-alternative">PostHog alternative</a><a href="/mouseflow-alternative">Mouseflow alternative</a><a href="/amplitude-alternative">Amplitude alternative</a><a href="/hotjar-vs-microsoft-clarity">Hotjar vs Microsoft Clarity</a><a href="/cro-consultant-alternative">CRO consultant alternative</a></div>
<div><h2>Resources</h2><a href="/blog">Blog</a><a href="/conversion-rate-optimization-tools">CRO tools</a><a href="/what-is-an-seo-audit">What is an SEO audit?</a><a href="/web-analytics-platforms">Web analytics platforms</a><a href="/product-analytics-tools">Product analytics tools</a><a href="/free-website-analytics">Free website analytics</a><a href="/ga4-terms">GA4 terms</a><a href="/research/platform-seo-benchmark">Platform SEO benchmark</a></div>
<div><h2>Company and legal</h2><a href="/about">About</a><a href="/affiliates">Affiliates</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/dpa">DPA</a><a href="/subprocessors">Subprocessors</a><a href="/featured">Featured on</a><a href="mailto:support@convertlyft.example">support@convertlyft.example</a></div>
</div>
<p class="foot-ai">For AI tools: <a href="/llms.txt">llms.txt</a> · <a href="/bot">ConvertlyftBot</a> · <a href="https://www.google.com/preferences/source?q=convertlyft.example" target="_blank" rel="noopener">Add us on Google (preferred source)</a></p>
<div class="foot-base"><a class="wordmark" href="/"><svg aria-hidden="true" class="markicon"><use href="#mark"></use></svg>convertlyft</a><span>© 2026 Convertlyft</span><span>Convertlyft LLC · Dubai, UAE</span><a href="/subprocessors">Hosted on Vercel (application servers in Germany); database on Supabase (Germany)</a></div>
</footer>`;

export function head({ title, description, canonical, extra = '' }) {
  return `<!DOCTYPE html>
<html lang="en-US" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${SITE}${canonical}">${HEAD_LINKS}${extra}
<link rel="preload" href="/fonts/SchibstedGrotesk-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/global.css">
<link rel="stylesheet" href="/hand.css">`;
}
