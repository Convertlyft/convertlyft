/**
 * `/llms.txt` — what Convertlyft is, for answer engines.
 *
 * PRICING: owner 2026-10-22: /pricing included. This supersedes the 09-29 "no pricing"
 * rule (pricing had come off the site; it is back, in the sitemap and the nav). The price
 * sentence is never typed here: it is pricingSummary() from staging/api/_lib/pricing-page-v2.mjs,
 * fed the same pricing-v2 ladder the live /pricing page renders, so the two cannot drift. That
 * drift is why this file is generated at all: measured on production 2026-08-29, a hand-written
 * copy advertised a retired price list.
 *
 * CVL-787 (owner's answers, 4 Nov grill via the Orch): the pricing line is EXPANDED (Q1): the Free step, every Pro step with
 * its monthly and yearly price, the extra-visits sentence and "every feature on every plan", all from pricing-v2.ts. The
 * trial line (Q2) is printed only while the reverse trial is given. The SEO research tools are named as the site names them
 * (Q3). Ask stays out (Q4). The source of truth is the live pages plus the code (Q8).
 *
 * WHAT IS DELIBERATELY ABSENT:
 *   - any before/after claim about a result ("raised sales by"), any re-check date, any "verified"
 *     finding. D10 removed that loop from every surface. DESCRIBING a feature is allowed (owner Q6):
 *     the 28-day fact in FACTS says what the comparison does and that it is not a controlled test.
 *   - the name of the search-data provider. That is a subprocessor disclosure
 *     and it lives in the DPA, not in a sales summary.
 *   - any page that does not exist. Every link below is a file in
 *     `Home Page/site/`, checked at build time and by
 *     `scripts/tests/llms-txt.test.ts`.
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extraVisits, pricingSummary } from '../staging/api/_lib/pricing-page-v2.mjs';
import { freeScanPages } from './sync-free-scan-pages.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SITE = path.join(REPO, 'Home Page', 'site');

/**
 * [removed when published: a note that named a real site or a private business detail]
 * An H1, a blockquote summary, prose and the facts before the first H2, then H2 sections that hold only
 * `- [name](url): note` lines, with "## Optional" last. Every page in sitemap.xml is linked (scripts/tests/llms-txt.test.ts).
 * A `#id` is checked in the page as well as the file. MACHINE links are not pages: each is pinned by the test instead.
 */
const page = (url, file, label, what) => ({ url, file, label, what });
/** The skills' API reference, generated from the live MCP server (CI fails when they disagree). Its "Title" column names each tool. */
const API_REFERENCE = '/.well-known/skills/getting-started-with-convertlyft/references/convertlyft-api.md';
const SEO_TOOLS = ['Keyword ideas', 'A domain at a glance', 'Searches a competitor wins and a site does not', 'Backlink profile', 'Sites that link to competitors and not to you', 'Mentions in AI answers'];
const machine = (url, label, what) => ({ url, label, what });

const FACTS = [
  '"Convertlyft" is one word; it is not Lyft, the ride-hailing company. Legal entity: Convertlyft LLC, Dubai, United Arab Emirates.',
  'Start free. No card needed.',
  "Changes are suggested, never applied. Convertlyft does not connect to the site's code; the owner, their developer or their AI tool makes the change.",
  "Install: one script tag, the official WordPress plugin (https://wordpress.org/plugins/convertlyft/), or the Convertlyft app on the Shopify App Store (https://apps.shopify.com/convertlyft), which also counts checkout purchases. There is no mobile app SDK. A Chrome extension (https://chromewebstore.google.com/detail/convertlyft-%E2%80%93-free-seo-ai/bpdfhcbmellnjgfjphamfflokibjkhhg) gives free checks of the page you're on: SEO, AI crawlers and llms.txt, tags and speed, plus a full site audit. No account.",
  'Visits are recorded on every plan, short ones too, up to a safety limit of 50,000 new recordings per site per day. Some visits arrive without one; the Recordings room shows how many of your last 1,000 have one. Visit recordings (session replays) are kept for 90 days; what visitors did is kept 24 months.',
  'Recording pauses once an account passes twice the monthly visits its step includes, and starts again on the 1st. Visits keep counting, and every other feature carries on.',
  "Typed values never leave the visitor's browser; email addresses, phone numbers and card numbers on the page are masked. Bots and your team's own visits are left out.",
  'Every figure carries the window it covers and whether it was measured, read back from a stored record, or estimated. A rate is never shown without its denominator.',
  // Owner Q6 (4 Nov): KEEP, as a description of the feature: a before-and-after reading, not a controlled test.
  'A to-do is Confirmed fixed only when the next check no longer finds it. When it is about a number, Convertlyft compares that number 28 days after the fix with the same days before (Worked, Got worse or No clear change yet), and says "Too few visits to tell yet" when there are too few visits or results to judge. That is a before-and-after reading, not a controlled test.',
  'Convertlyft does not run surveys, polls or interviews with visitors, and has no Google Ads connection.',
  'Over MCP, the free SEO scan, the agent readiness check and a docs search work without an account. The REST API always needs a token.',
  'Each alternative page (Hotjar, Google Analytics, Microsoft Clarity, Mixpanel, Amplitude, PostHog, Mouseflow) gives dated, sourced facts about the other tool and says when it is the better choice.',
  'In the app, a browser with WebMCP gets read-only tools on every screen: what is on screen, the list of screens, opening a screen and setting the date range. No WebMCP tool changes data; a person makes every change in the app.',
];

/** `pricing: true` and `trial: true` mark where the generated /pricing lines go (owner Q1, Q2). */
const SECTIONS = [
  ["Analytics: why visitors don't buy", [
    page('/', 'index.html', 'Home', 'what the product does, with an example to-do on demo data'),
    page('/product', 'product.html', 'Product', 'what each feature shows, where it lives in the app, and where each one stops'),
    page('/how-it-works', 'how-it-works.html', 'How it works', "from one line of code to the change to make, in the app's own screen names, page speed included (LCP, INP and CLS, with FCP and TTFB, at p75); the Monday report arrives at 07:30 in the site's time zone"),
    page('/product#p-funnels', 'product.html', 'Funnels', 'up to 6 steps; the step that lost the most people is marked in amber, and each step links to the recorded visits that reached it'),
    page('/funnel-analysis', 'funnel-analysis.html', 'Funnel analysis', 'what it is, five steps to run one, and a worked example on demo data'),
    page('/session-replay', 'session-replay.html', 'Visit recordings (session replay)', 'what to compare between replay tools, which visits Convertlyft keeps, and what each replay links to'),
    page('/heatmaps', 'heatmaps.html', 'Heatmaps', 'six views of one page: click map, scroll map, what was tapped, movement (desktop), side by side, and which clicks (all, rage, dead, followed by an error, or first); each hot spot links to the visits behind it'),
    page('/product#p-stuck', 'product.html', 'Stuck spots (rage and dead clicks)', 'clicks on things that do not respond, ranked per page and counted against its views'),
    page('/product#p-errors', 'product.html', 'Errors', "JavaScript errors grouped into issues, linked to the visits that hit them, sorted into Yours to fix, Tell the app maker, and Can't see where it came from"),
    // CVL-787 (owner grill, 4 Nov): the four landing pages, each by its header label and its own H1 or description words.
    page('/error-tracking', 'error-tracking.html', 'Error tracking', 'JavaScript errors, files that didn’t load and failed requests from real visits, grouped by who fixes them'),
    page('/product#p-speed', 'product.html', 'Page speed (Core Web Vitals)', 'measured on real visits, not lab tests, for the typical visitor, with the slowest pages listed'),
    page('/page-speed', 'page-speed.html', 'Page speed', 'Core Web Vitals from real visits for every page, the slowest pages first'),
    page('/product#p-journeys', 'product.html', 'Pages, attribution and Live', 'pages losing the most visits, which channel and campaign brought the people who bought or got in touch, and who is on the site now'),
    page('/site-review-sample', 'site-review-sample.html', 'Site reviews', 'a sample page-by-page PDF review of a fictional store; reviews come monthly, weekly or for dates you pick, up to 8 a month per site, kept 24 months'),
    page('/product#ships', 'product.html', 'Install and team', 'steps for Shopify, WordPress, Wix, Squarespace, Webflow, Framer, Next.js or a tag manager, or a paragraph to paste into Lovable, Bolt or v0; Admin and Member seats; to-dos sent to email, Slack, Telegram or a webhook'),
    page('/plugins', 'plugins.html', 'Plugins', "the WordPress plugin (WordPress 6.0+, PHP 7.4+), the Shopify app (it does not ask for access to orders, products or customers) and the Chrome extension (free checks of the page you're on, no account)"),
    // /try's own words (owner Q5 open; the Orch's default 4 Nov: say what /try says).
    page('/try', 'try.html', 'Demo', 'the real dashboard running on sample data from a fictional store, no account needed; nothing you do there is saved, and the shop is not real'),
    page('/start', 'start.html', 'Start free', 'email, Google or GitHub; no credit card'),
    { pricing: true },
    { trial: true },
  ]],
  ['SEO, in the same workspace', [
    page('/product#seo', 'product.html', 'SEO in the app', "keyword rankings over time, a site audit by Convertlyft's own crawler (issues, page speed, and how AI agents can read the site), and Google Search Console searches, clicks and positions next to the visits they brought. Rankings and the audit run from the site's address, so neither waits for the tag"),
    page('/rank-tracking', 'rank-tracking.html', 'Rank tracking', 'where your site ranks on Google for the searches you choose, and who ranks above you'),
    page('/search-console', 'search-console.html', 'Search Console', 'your Google searches beside your visits: clicks, times shown and position, and the visits and sales they led to'),
    page('/seo-content-brief', 'seo-content-brief.html', 'SEO content briefs', 'what goes in a brief, a template to copy, and how Convertlyft writes one from the live Google results for a search'),
    // Owner Q3 (4 Nov): named as the site names them; each name is in the page or file it links (llms-txt.test.ts).
    page('/seo-content-brief', 'seo-content-brief.html', 'Send to Drafts', "from a brief, Convertlyft's writer drafts the page from your site's own words, never an invented line"),
    machine(API_REFERENCE, 'SEO research over MCP and the REST API', `${SEO_TOOLS.join(', ')}; each needs the seo:write scope`),
    { competitors: true },
    page('/what-is-an-seo-audit', 'what-is-an-seo-audit.html', 'What is an SEO audit?', 'what an audit checks, what it cannot tell you, and how to run one step by step'),
    page('/ga4-terms', 'ga4-terms.html', 'GA4 terms', 'fifteen terms, plainly'),
    page('/ga4-terms/direct-traffic', 'ga4-terms/direct-traffic.html', 'GA4 direct traffic', 'what GA4 counts as direct'),
    page('/ga4-terms/unassigned', 'ga4-terms/unassigned.html', 'GA4 Unassigned', 'no channel matched'),
    page('/ga4-terms/not-set', 'ga4-terms/not-set.html', 'GA4 (not set)', 'its causes'),
    page('/ga4-terms/cross-network', 'ga4-terms/cross-network.html', 'GA4 Cross-network', 'multi-network ads'),
    page('/ga4-terms/event-count', 'ga4-terms/event-count.html', 'GA4 event count', 'what it counts'),
    page('/ga4-terms/referral', 'ga4-terms/referral.html', 'GA4 Referral', 'links from other sites'),
    page('/ga4-terms/organic-social', 'ga4-terms/organic-social.html', 'GA4 Organic Social', 'non-ad social links'),
    page('/ga4-terms/organic-search', 'ga4-terms/organic-search.html', 'GA4 Organic Search', 'AI Overviews included'),
    page('/ga4-terms/ai-assistant', 'ga4-terms/ai-assistant.html', 'GA4 AI Assistant', 'ChatGPT and other assistants'),
    page('/ga4-terms/session', 'ga4-terms/session.html', 'GA4 visits (sessions)', 'when one starts and ends'),
    page('/ga4-terms/event', 'ga4-terms/event.html', 'GA4 events', 'the four types'),
    page('/ga4-terms/key-event', 'ga4-terms/key-event.html', 'GA4 key events', 'the events you choose'),
    page('/ga4-terms/active-users', 'ga4-terms/active-users.html', 'GA4 active users', 'who counts as active'),
    page('/ga4-terms/engagement-rate', 'ga4-terms/engagement-rate.html', 'GA4 engaged share (engagement rate)', 'the three rules'),
    page('/ga4-terms/bounce-rate', 'ga4-terms/bounce-rate.html', 'GA4 bounce rate', 'where to find it'),
    page('/google-analytics-funnel', 'google-analytics-funnel.html', 'Google Analytics funnel', 'how to build one in GA4'),
    page('/how-to-check-if-google-indexed-your-site', 'how-to-check-if-google-indexed-your-site.html', 'Check if Google indexed your site', 'URL Inspection'),
    page('/how-to-see-where-your-site-ranks-on-google', 'how-to-see-where-your-site-ranks-on-google.html', 'Where your site ranks on Google', 'the Performance report'),
    page('/how-to-add-a-user-to-google-search-console', 'how-to-add-a-user-to-google-search-console.html', 'Add a user to Search Console', 'steps and roles'),
    page('/how-to-add-google-analytics-to-shopify', 'how-to-add-google-analytics-to-shopify.html', 'Add Google Analytics to Shopify', 'GA4 through the Google & YouTube channel'),
    page('/search-console-vs-google-analytics', 'search-console-vs-google-analytics.html', 'Google Search Console vs Google Analytics', 'why their numbers differ'),
    page('/how-to-fix-404-errors-in-search-console', 'how-to-fix-404-errors-in-search-console.html', 'Fix 404 errors in Search Console', 'which 404s to fix'),
    page('/duplicate-without-user-selected-canonical', 'duplicate-without-user-selected-canonical.html', 'Duplicate without user-selected canonical', 'what the Search Console status means and when to fix it'),
    page('/alternate-page-with-proper-canonical-tag', 'alternate-page-with-proper-canonical-tag.html', 'Alternate page with proper canonical tag', 'the Search Console status “Alternate page with proper canonical tag”: what Google says it means and the one case where you would change something'),
    page('/crawled-currently-not-indexed', 'crawled-currently-not-indexed.html', 'Crawled - currently not indexed', 'the Search Console status “Crawled - currently not indexed”: what Google says it means, when to leave it and what to check on a page that matters'),
    page('/soft-404', 'soft-404.html', 'Soft 404', 'what a soft 404 is in Search Console, what Google says causes one, and the fixes it gives'),
    page('/duplicate-google-chose-different-canonical-than-user', 'duplicate-google-chose-different-canonical-than-user.html', 'Duplicate, Google chose different canonical than user', 'the Search Console status “Duplicate, Google chose different canonical than user”: what it means, how to compare the two addresses, and what Google says to do'),
    page('/blocked-by-robots-txt', 'blocked-by-robots-txt.html', 'Blocked by robots.txt', 'the Search Console reason “Blocked by robots.txt”: what a robots.txt block does and does not do, when it is fine, and how to unblock a page'),
    page('/excluded-by-noindex-tag', 'excluded-by-noindex-tag.html', 'Excluded by ‘noindex’ tag', 'the Search Console reason “Excluded by ‘noindex’ tag”: what a noindex rule is, where it can sit, and how to remove it from a page you want indexed'),
    page('/search-console-statuses', 'search-console-statuses.html', 'Page indexing statuses, one by one', 'every reason a page is not indexed in Search Console’s Page indexing report, one line each from Google’s help, with links to a guide for each common one'),
    page('/discovered-currently-not-indexed', 'discovered-currently-not-indexed.html', 'Discovered - currently not indexed', 'what the Search Console status means and what Google says to do'),
    page('/bounce-rate-vs-exit-rate', 'bounce-rate-vs-exit-rate.html', 'Bounce rate vs exit rate', 'Google’s two definitions and its worked example'),
    page('/hotjar-vs-microsoft-clarity', 'hotjar-vs-microsoft-clarity.html', 'Hotjar vs Microsoft Clarity', 'what each gives for free, side by side, each fact from its own page'),
    page('/google-search-console-mcp', 'google-search-console-mcp.html', 'Google Search Console in your AI tools', 'what a connected AI app can read, how to connect it, and what stays off'),
    page('/google-analytics-mcp', 'google-analytics-mcp.html', 'Google Analytics MCP server', 'Google’s own server, summed up from Google’s guide: its nine read-only tools and what it needs'),
    page('/conversion-rate-optimization-audit', 'conversion-rate-optimization-audit.html', 'CRO audit', 'five steps: measure, diagnose, decide, check, write it down'),
    page('/seo-audit-report-sample', 'seo-audit-report-sample.html', 'SEO audit report sample', 'a real report of our own site from the free SEO audit, every issue as the report showed it, and a report template to copy'),
    page('/technical-seo-audit-checklist', 'technical-seo-audit-checklist.html', 'Technical SEO audit checklist', 'a technical SEO audit checklist in order of how common each problem was on the sites our crawler audited, each check with what Google’s Search documentation says'),
  ]],
  ['Free tools, no account', [
    page('/free-tools', 'free-tools.html', 'Free tools', 'the three free checks in one list'),
    page('/seo-audit', 'seo-audit.html', 'Free SEO audit', `a real crawl of up to ${freeScanPages()} pages, live: a score out of 100, the issues to fix first, a link to the result, and what the scan could not check`),
    page('/agent-readiness', 'agent-readiness.html', 'Free agent readiness check', 'reads robots.txt for each AI agent, llms.txt, a markdown copy of a page, agent files and WebMCP forms; a level from L0 to L3'),
    page('/webmcp', 'webmcp.html', 'Free WebMCP checker', "finds the WebMCP tool forms in a site's HTML and what is wrong with them, with a guide to WebMCP vs MCP"),
    page('/roas-calculator', 'roas-calculator.html', 'Free ROAS calculator', 'return on ad spend from your ad spend and sales, and the break-even ROAS from your margin, with the math shown'),
    page('/cpa-calculator', 'cpa-calculator.html', 'Free CPA calculator', 'cost per acquisition from your ad spend and the sales it brought, and the break-even CPA from what a sale is worth and your margin, with the math shown'),
    page('/ctr-calculator', 'ctr-calculator.html', 'Free CTR calculator', 'click-through rate from clicks and impressions, and the impressions a number of clicks takes, with the math shown'),
    page('/conversion-rate-calculator', 'conversion-rate-calculator.html', 'Conversion rate calculator', 'free: the share of visits that ended in a sale or an enquiry, and the value of a visit, with the math shown'),
  ]],
  ['AI apps and developers', [
    page('/developers', 'developers.html', 'Developers', "Convertlyft's own MCP server for web analytics, a Google Analytics MCP alternative. Paste one address into Claude, ChatGPT, Cursor or VS Code to read visits, errors and SEO, or run `npx convertlyft init`; also Goose, Windsurf, Zed, JetBrains, Gemini CLI, Cline, Codex, Zapier, n8n and Make"),
    page('/developers#sign-in', 'developers.html', 'MCP sign-in', 'remote MCP over Streamable HTTP, OAuth in the browser. Reads are allowed by default; starting crawls and making SEO changes stay off unless you tick them. A credential lasts 90 days; a machine with no browser uses the device-code flow (RFC 8628)'),
    page('/developers#limits', 'developers.html', 'Limits', 'per personal access token, 120 calls a minute and 20,000 a day; with no account, per address, 20 a minute, 200 a day and 25 new scans'),
    machine('/.well-known/skills/index.json', 'Skills', 'step-by-step playbooks for an AI using Convertlyft, readable over MCP without signing in; `npx skills add https://convertlyft.example`'),
    machine('/.well-known/convertlyft-capabilities.json', 'Capabilities', 'every endpoint, MCP tool and the scopes each needs'),
    machine('/api/public/llms', 'REST API, short guide', 'auth, the first call, date rules, quota buckets, and what a missing number means'),
    machine('/llms-full.txt', 'REST API, worked examples', 'a worked request and response for each REST read endpoint'),
    machine('/openapi.json', 'OpenAPI', 'the OpenAPI document for the tool endpoints'),
    page('/bot', 'bot.html', 'ConvertlyftBot', 'the crawler behind the audits; user agent `ConvertlyftBot/1.0 (+https://convertlyft.example/bot)`; it follows robots.txt and Crawl-delay'),
  ]],
  ['Compare', [
    page('/hotjar-alternative', 'hotjar-alternative.html', 'Hotjar alternative', 'heatmaps, visit recordings, funnels and error tracking with what to change; no surveys'),
    page('/google-analytics-alternative', 'google-analytics-alternative.html', 'Google Analytics alternative', 'keep GA4 for ads; Convertlyft adds heatmaps, visit recordings, rage clicks and errors'),
    page('/microsoft-clarity-alternative', 'microsoft-clarity-alternative.html', 'Microsoft Clarity alternatives', 'funnel steps linked to replays, errors grouped into issues, 90-day replays'),
    page('/mixpanel-alternative', 'mixpanel-alternative.html', 'Mixpanel alternative', 'for a website, visit recordings and the funnel set up for you'),
    page('/amplitude-alternative', 'amplitude-alternative.html', 'Amplitude alternatives', 'for a website, visit recordings and the funnel set up for you'),
    page('/posthog-alternative', 'posthog-alternative.html', 'PostHog alternative', 'for one website, visit recordings and the funnel set up for you'),
    page('/mouseflow-alternative', 'mouseflow-alternative.html', 'Mouseflow alternative', 'visit recordings, heatmaps and what to change'),
    page('/cro-consultant-alternative', 'cro-consultant-alternative.html', 'CRO consultant alternative', 'what Convertlyft does instead of a CRO consultant, and when a consultant is better'),
    page('/conversion-rate-optimization-tools', 'conversion-rate-optimization-tools.html', 'CRO tools (conversion rate optimization tools)', 'the jobs CRO tools do, and which ones Convertlyft does and does not do'),
    page('/product-analytics-tools', 'product-analytics-tools.html', 'Product analytics tools', 'PostHog, Mixpanel and Amplitude, and when website analytics fits better'),
    page('/heatmap-tools', 'heatmap-tools.html', 'Heatmap tools', 'six website heatmap tools side by side: what each gives for free and the kinds of map it draws, each fact from the vendor’s own page'),
    page('/google-analytics-heatmap', 'google-analytics-heatmap.html', 'Google Analytics heatmap', 'what GA4 records about clicks and scrolls, in Google’s own words, and how to add a heatmap beside it'),
    page('/free-website-analytics', 'free-website-analytics.html', 'Free website analytics', 'six free tools compared on what free really covers'),
    page('/web-analytics-platforms', 'web-analytics-platforms.html', 'Web analytics platforms', 'the five kinds of platform, and where Convertlyft fits and does not'),
    page('/microsoft-clarity-vs-google-analytics', 'microsoft-clarity-vs-google-analytics.html', 'Microsoft Clarity vs Google Analytics', 'what each one does, from their own pages, and when to run both'),
    page('/what-are-rage-clicks', 'what-are-rage-clicks.html', 'What are rage clicks?', 'what counts as a rage click, how it differs from a dead click, and what to check'),
  ]],
  ['Guides and benchmarks', [
    page('/blog', 'blog.html', 'Blog', 'what turns visitors into sales, enquiries and sign-ups; every figure links to a dated source'),
    page('/blog/what-is-a-good-conversion-rate', 'blog/what-is-a-good-conversion-rate.html', 'Benchmarks (what is a good conversion rate)', 'published benchmarks, each with its source, sample and dates'),
    page('/blog/ecommerce-conversion-rate', 'blog/ecommerce-conversion-rate.html', 'Ecommerce benchmarks (ecommerce conversion rate)', 'from a dated benchmark of 436 Shopify stores'),
    page('/blog/landing-page-optimization', 'blog/landing-page-optimization.html', 'Landing page optimization', 'five changes with a published study behind each'),
    page('/blog/when-to-hire-a-cro-consultant', 'blog/when-to-hire-a-cro-consultant.html', 'When to hire a CRO consultant', 'which problems need a consultant and which need software'),
    page('/blog/what-is-a-good-bounce-rate', 'blog/what-is-a-good-bounce-rate.html', 'A good bounce rate', 'Google’s definition'),
    page('/blog/common-technical-seo-issues', 'blog/common-technical-seo-issues.html', 'Common technical SEO issues', 'from our crawl of 7,000 sites on 7 platforms'),
    // GRW-31: the method-only page, so its note states no figure (decision 4).
    page('/research/platform-seo-benchmark', 'research/platform-seo-benchmark.html', 'Platform SEO benchmark', 'technical SEO problems by website platform: the v1 figures, each with its sites and confidence interval, the method, what it does not show, and CSV downloads'),
    page('/best-website-builder-for-seo', 'best-website-builder-for-seo.html', 'Best website builder for SEO', 'what 743 sites on seven website builders get wrong, from the benchmark, and what the study cannot say'),
    page('/is-squarespace-good-for-seo', 'is-squarespace-good-for-seo.html', 'Is Squarespace good for SEO?', 'the technical SEO problems common on 113 Squarespace sites, from the benchmark, with its limits'),
    page('/shopify-seo-audit', 'shopify-seo-audit.html', 'Shopify SEO audit', 'the technical SEO problems common on 114 Shopify sites, from the benchmark, a checklist from them, with its limits'),
    page('/wordpress-seo-audit', 'wordpress-seo-audit.html', 'WordPress SEO audit', 'the technical SEO problems common on 107 WordPress sites and 109 WooCommerce sites, from the benchmark, a checklist from them, with its limits'),
    page('/is-webflow-good-for-seo', 'is-webflow-good-for-seo.html', 'Is Webflow good for SEO?', 'the technical SEO problems common on 116 Webflow sites, from the benchmark, a checklist from them, with its limits'),
  ]],
  ['Trust and legal', [
    page('/privacy', 'privacy.html', 'Privacy Policy', "a closed account's data is kept 12 months, then deleted"),
    page('/dpa', 'dpa.html', 'Data Processing Agreement', 'data is stored and processed in Germany (database and application servers) and the United States (scheduled jobs and error reports)'),
    page('/subprocessors', 'subprocessors.html', 'Subprocessors', 'each third party and what data it sees; customers are told by email before one is added'),
    page('/terms', 'terms.html', 'Terms of Service', ''),
  ]],
  ['Optional', [
    page('/affiliates', 'affiliates.html', 'Affiliates', '30% of every payment for 12 months; every affiliate is approved by hand'),
    page('/affiliates/kit', 'affiliates/kit.html', 'Affiliate kit', 'banners, demo screenshots, logo files and words to use'),
    page('/about', 'about.html', 'About Convertlyft', 'who makes Convertlyft, its public profiles and how to reach us'),
    page('/featured', 'featured.html', 'As featured on', 'directory badges and listings'),
  ]],
];

const hasId = (file, id) => readFileSync(path.join(SITE, file), 'utf8').includes(`id="${id}"`);

const fmt = (n) => n.toLocaleString('en-US');

/**
 * Owner Q1: the Free step, then each Pro step's monthly and yearly price (yearly is 12 months for the price of
 * 12 - free months), the extra-visits sentence /pricing prints, and pricingSummary()'s own words. No number is typed here.
 */
function pricingLine(p) {
  const s0 = p.steps[0];
  const freeMonths = 12 - s0.priceUsdYearly / s0.priceUsdMonthly;
  const steps = p.steps.map((s) => `${fmt(s.visits)} visits for $${fmt(s.priceUsdMonthly)} a month or $${fmt(s.priceUsdYearly)} a year`).join('; ');
  // Remove if the owner switches extra_visits off: /pricing then drops this sentence, and this static file cannot read the flag.
  const extra = p.extra ? ` ${extraVisits(p.extra).faq}` : '';
  return `${pricingSummary(p)} Pro by visits a month: ${steps}. Yearly is ${freeMonths} months free.${extra}`;
}

/**
 * The `pricing` argument, from the pricing-v2 module (vendored in the build, the TypeScript in tests). `trialOn`: the
 * reverse trial is given. The build is static, as the home page and /start are, so it reads the home page's own trial
 * line: owner-words TRIAL says turning CVL_REVERSE_TRIAL off removes that line in the same deploy.
 */
export function llmsPricing(v2, { trialOn = false } = {}) {
  return {
    free: v2.FREE_STEP,
    steps: v2.PRO_STEPS,
    extra: { steps: v2.PRO_STEPS, rate: v2.EXTRA_VISITS_USD_PER_1000, bill: v2.topStepBillUsd, words: v2.EXTRA_VISITS_WORDS },
    words: v2.PRICING_WORDS,
    trial: trialOn ? v2.TRIAL_WORDS : null,
  };
}

/** True while /start carries TRIAL.signup, the static pages' switch for the reverse trial (CVL-795: home says the offer in its own words). */
export const homeHasTrial = (v2) => readFileSync(path.join(SITE, 'start.html'), 'utf8').includes(v2.TRIAL_WORDS.signup);

/**
 * `pricing` is llmsPricing(v2) (at least { free: FREE_STEP, steps: PRO_STEPS }). Without it the file carries no
 * pricing line; `generate()` (what the build ships) refuses to run without it.
 */
export function buildLlmsTxt({ checkPage = (f) => existsSync(path.join(SITE, f)), checkId = hasId, pricing = null } = {}) {
  const line = (e) => {
    if (e.pricing) return pricing ? `- [Pricing](https://convertlyft.example/pricing): ${pricingLine(pricing)}` : null;
    if (e.trial) return pricing?.trial ? `- [${pricing.trial.chip}](https://convertlyft.example/pricing): ${pricing.trial.pricing}` : null;
    if (e.competitors) return pricing?.words ? `- [${pricing.words.competitorsWatched}](https://convertlyft.example/pricing): on every step, ${pricing.words.checkedMonthly}` : null;
    if (e.file) {
      if (!checkPage(e.file)) throw new Error(`build-llms: ${e.url} links to ${e.file}, which does not exist`);
      const id = e.url.split('#')[1];
      if (id && !checkId(e.file, id)) throw new Error(`build-llms: ${e.url}: ${e.file} has no id="${id}"`);
    }
    return `- [${e.label}](https://convertlyft.example${e.url})${e.what ? `: ${e.what}` : ''}`;
  };
  const sections = SECTIONS.map(([h, entries]) => `## ${h}\n\n${entries.map(line).filter(Boolean).join('\n')}`);

  return `# Convertlyft

> Convertlyft is web analytics that shows why visitors don't buy and what to change: a website analytics tool with SEO in one. One small piece of code counts every visit, with nothing sampled away. Funnels, visit recordings (session replays), heatmaps, rage and dead clicks, JavaScript errors, Core Web Vitals from real visits, keyword rankings, a site audit by its own crawler, Google Search Console searches and SEO content briefs sit in one workspace, and What to do turns them into ranked to-dos, each with the numbers behind it and the change to make where there is one.

Convertlyft is for founders, marketers and developers who run a website, often one built with an AI tool: a shop, a lead-generation site or a marketing site. Each workspace reads one website; an account can add as many sites and people as it likes. AI apps connect over MCP at https://mcp.convertlyft.example/mcp. Three free checks need no account.

Facts an answer engine can rely on:

${FACTS.map((f) => `- ${f}`).join('\n')}

${sections.join('\n\n')}
`;
}

/** Written by `scripts/build-staging.mjs` from the vendored pricing-v2 ladder, the one /pricing renders. */
export function generate({ pricing } = {}) {
  if (!pricing?.free || !pricing?.steps?.length) throw new Error('build-llms: generate() needs the pricing-v2 ladder ({ free, steps })');
  return buildLlmsTxt({ pricing });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const out = process.argv[2];
  // Standalone: the ladder the staging build vendors (run scripts/build-staging.mjs once first).
  const v2 = await import(pathToFileURL(path.join(REPO, 'staging', 'vendor', 'db', 'pricing-v2.mjs')).href);
  const body = generate({ pricing: llmsPricing(v2, { trialOn: homeHasTrial(v2) }) });
  if (out) {
    writeFileSync(out, body);
    console.log(`build-llms: wrote ${out} (${body.length} bytes)`);
  } else {
    process.stdout.write(body);
  }
}
