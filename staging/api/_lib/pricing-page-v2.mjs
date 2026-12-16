import { FOOTER, HEAD_SCRIPTS, NAV, SPRITE, escapeHtml, fmt, head } from './pricing-page.mjs';

/**
 * /pricing under PRICING_V2 (pricing-v2-build-plan.md V1; owner decisions 2026-10-16, preview v4).
 * Free + one paid plan, Pro, by visits a month. Every number comes from `packages/db/src/pricing-v2.ts`
 * (passed in as `free`, `steps`, `talkTo`); staging/tests/pricing-page-v2.test.mjs pins the page to it.
 * The page works without script: the ladder table carries every step. /pricing-v2.js only moves the
 * hero card with the slider. V7 (2026-10-16): every label is the glossary's (PRICING, passed in as
 * `words` from pricing-v2.ts), the copy is preview v5's. Channels (V6) join when they ship.
 */

const short = (n) => `${n / 1_000}k`;
// The step as the page publishes it: never the internal creditsPerMonth.
const published = ({ creditsPerMonth, ...s }) => s;
// The words the page publishes: fix drafts are not offered right now (D27), so not even in the data block.
const publishedWords = ({ fixDrafts, ...w }) => w;
// D27 (owner 2026-10-17): label: value, in the glossary's words. Fix drafts are not offered right now: never shown.
const kwValue = (s, w) => `${fmt(s.keywordsTracked)} ${w.keywordsUnit} (${s.keywordsCadence === 'weekly' ? w.checkedWeekly : w.checkedDaily})`;
// CVL-787 VS4 (plan D2): "Every plan includes", a list in place of the grey "Also included" line. It keeps every item of
// that line and the opening line's, each linked to its page where there is one. Nothing new is claimed.
const INCLUDED = [
  ['Recordings', '/session-replay'],
  ['Heatmaps', '/heatmaps'],
  ['Funnels', '/funnel-analysis'],
  ['Error triage', '/product#p-errors'],
  ["Your site's SEO check", '/seo-audit'],
  ['SEO content briefs', '/seo-content-brief'],
  ['"What to do"', null],
  ['Unlimited websites to track', null],
  ['AI apps with a connector', '/developers#chat-apps'],
  ['The API', '/developers'],
];
const included = (w) => `
    <section class="includes v2-includes" aria-labelledby="v2-includes-h">
      <div class="wrap">
      <h2 id="v2-includes-h">${w.everyPlanIncludes}</h2>
      <ul>${INCLUDED.map(([label, href]) => `<li>${href ? `<a href="${href}">${escapeHtml(label)}</a>` : escapeHtml(label)}</li>`).join('')}</ul>
      <p class="v2-facts">Recordings on every plan &middot; ${w.everything} &middot; No card needed &middot; ${w.hostedEu}</p>
      </div>
    </section>`;

const promises = (w) => [
  [w.neverStops, 'Go over your visits and every visit is still counted and shown.'],
  [w.noSurprises, `Your price changes only when you press Upgrade, or when you turn on ${w.autoScale.toLowerCase()} with a limit you set.`],
  [w.everything, 'No feature is held back for a bigger plan. Only visits and monthly amounts grow.'],
  [w.leaveAnyTime, 'Cancel in a click and drop to Free. Close your account and we keep your data 12 months in case you come back, then delete it. Delete everything yourself, any time, in Settings.'],
];

/**
 * Owner-kept comparison (preview v5), with its source shown and dated (CVL-388 S33, Orchestrator
 * ruling 2026-10-18: "show them visibly as dated footnotes; a figure without a source gets cut").
 * D27: visits, never the banned "session". Re-check the source before changing the date:
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * no longer shows a price for that tier (Growth reads $49→$39), so the figure has no source today.
 * Our side is read from the ladder: the 25k step's price.
 */
const comparison = (steps) => {
  const s = steps.find((x) => x.visits === 25_000) ?? steps[1];
  return `For comparison, Lucky Orange’s Grow plan is $89 a month for 10,000 visits (<a href="https://apps.shopify.com/lucky-orange">its Shopify App Store listing</a>, checked 18 October 2026). Here, ${fmt(s.visits)} visits with recordings is $${fmt(s.priceUsdMonthly)}.`;
};

/** What happens when you grow (preview v5). */
const growth = (w) => [
  ['You go over your visits', 'Tracking never stops and nothing costs more: every visit is still counted. Recording pauses once you pass twice your plan’s visits and starts again on the 1st.'],
  [`${w.autoScale} (off unless you turn it on)`, 'We move you to the step that fits your visits, up to a monthly limit you choose, and email you before any change. Monthly billing only.'],
  [`You run out of ${w.pagePlans} or keywords`, `They refill on the 1st, or ${w.moveUp.toLowerCase()} for more. There is nothing extra to buy.`],
];

/** CVL-592: the words above the top step, filled from pricing-v2.ts (D34); only while extra_visits is on. */
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? values[k] : m));
const dollars = (n) => `$${Number.isInteger(n) ? fmt(n) : n.toFixed(2)}`;
/** Also /llms.txt's extra-visits sentence (scripts/build-llms.mjs), so the two say it in the same words. */
export function extraVisits(ev) {
  if (!ev) return null;
  const top = ev.steps.at(-1);
  const visits = 750_000; // owner 2026-10-30: the example month
  const values = {
    visits: fmt(visits), top: fmt(top.visits), price: dollars(top.priceUsdMonthly), extra: fmt(visits - top.visits),
    rate: `$${ev.rate}`, total: dollars(ev.bill(visits)),
  };
  return {
    faq: fill(ev.words.faqAbove, values), title: ev.words.howBilling, example: fill(ev.words.howBillingExample, values),
    yearly: fill(ev.words.yearlyNotice, values),
  };
}

const faqs = (steps, mail, w, ev = null) => [
  ['What counts as a visit?', 'One trip to your site. It ends after 30 minutes with nothing happening. Shopify calls these “sessions”. Bots don\'t count.'],
  ['Is every visit recorded?', 'Most of them. Visits are recorded on every plan, short ones too, up to a safety limit of 50,000 new recordings per site per day. Some visits arrive without one; the Recordings room shows how many of your last 1,000 have one. Reports and funnels count every visit. Recording pauses once you pass twice your plan’s visits and starts again on the 1st. A site can turn it down in Settings (Record every visit), and then only the visits that matter are recorded: an error, a rage or dead click, a form left, or a key page such as checkout or contact.'],
  [w.howDoIPay, w.billing], // CVL-787 VS4: the owner's billing answer, verbatim (3 Nov)
  ['Do I pay per site?', 'No. Add as many sites and people as you like. Their visits add up to one monthly number. Past twice your plan’s visits, recording pauses on all of them together until the 1st; visits keep counting.'],
  ['Is checking my own site extra?', `No. ${w.pagesScanned} is part of every step: ${short(steps[1].visits)} visits checks up to ${fmt(steps[1].pagesPerMonth)} pages, ${short(steps.at(-1).visits)} checks up to ${fmt(steps.at(-1).pagesPerMonth)}.`],
  ['Why pay when Microsoft Clarity is free?', 'Clarity shows recordings. Convertlyft also tells you what to change first, finds what’s broken, checks your site’s SEO and tracks your spot on Google.'],
  ['Can I delete my data?', 'Yes. Settings has a button that deletes your sites’ data for good. If you close your account and do nothing, we delete it after 12 months.'],
  [`What is an ${w.pagePlans.replace(/s$/, '')}?`, 'A ready-to-write outline for one page you want found on Google: the search it targets, what to cover, the questions people ask, and what the pages already ranking do. You or your writer turn it into the page. One that fails is free: it counts only once it is ready.'],
  ['Does checking my rankings now cost anything?', 'No. Check now is free, once a day for each search you track, and reads the top 10.'],
  ['If prices change, what happens to mine?', 'You keep your price, with 30 days\' notice before any rise. If a new plan gives you more for less, we move you to it.'],
  [`What if I get more than ${fmt(steps.at(-1).visits)} visits a month?`, ev ? ev.faq : `Email ${mail} and we size every amount to your traffic.`],
];

function allowances(s, w) {
  return [
    [w.pagesScanned, `${fmt(s.pagesPerMonth)} ${w.aMonth}`],
    [w.keywordsTracked, kwValue(s, w)],
    [w.pagePlans, `${fmt(s.pagePlans)} ${w.aMonth}`],
    [w.competitorsWatched, `${fmt(s.competitorsWatched)} (${w.checkedMonthly})`], // grill Q7: refreshed every 30 days
  ].map(([k, v]) => `<div><dt>${k}</dt><dd data-k="${escapeHtml(k)}">${v}</dd></div>`).join('');
}

function ladderRows(free, steps, pick, w) {
  const rows = [free, ...steps].map((s, i) => {
    const paid = s.priceUsdMonthly > 0;
    return `
          <tr${i === pick ? ' class="on"' : ''}><td>${fmt(s.visits)}</td><td>${paid ? `$${fmt(s.priceUsdMonthly)}` : 'Free'}</td><td>${paid ? `$${fmt(s.priceUsdYearly)}` : 'Free'}</td><td>${fmt(s.pagesPerMonth)} ${w.aMonth}</td><td>${kwValue(s, w)}</td><td>${fmt(s.pagePlans)} ${w.aMonth}</td><td>${fmt(s.competitorsWatched)} (${w.checkedMonthly})</td></tr>`;
  });
  return rows.join('');
}

// A12 (marketing research 2026-10-19): the v1 page's structured data came back. As v1 (pricing-page.mjs jsonLd): a
// SaaS price page, so the plans are an OfferCatalog on the Organization, never a bare Product (Search Console
// 2026-10-15), and no rating. CVL-466 (owner 2026-10-23): every step the ladder prints is its own monthly USD Offer.
// CVL-466 (owner-approved 2026-10-23): the homepage Organization's sameAs. Each marketing page inlines it, so
// apps/web/tests/site-claims-marketing.test.ts pins this copy to index.html's and to the CVL-419 list (site-same-as.ts).
const SAME_AS = [
  'https://wordpress.org/plugins/convertlyft/',
  'https://apps.shopify.com/convertlyft',
  'https://github.com/Convertlyft',
  'https://www.instagram.com/convertlyft/',
  'https://www.npmjs.com/package/convertlyft',
  'https://glama.ai/mcp/connectors/com.convertlyft/convertlyft',
  'https://www.crunchbase.com/organization/convertlyft',
  'https://www.producthunt.com/products/convertlyft',
  'https://www.saashub.com/convertlyft',
  'https://sourceforge.net/software/product/Convertlyft/',
  'https://www.reddit.com/user/Convertlyft/',
  'https://www.linkedin.com/company/convertlyft/',
  'https://www.g2.com/sellers/convertlyft',
];

function jsonLd(free, steps) {
  const url = 'https://convertlyft.example/pricing';
  const offer = (s, name, description, plan) => ({
    '@type': 'Offer', name, description, price: String(s.priceUsdMonthly), priceCurrency: 'USD', url,
    priceSpecification: { '@type': 'UnitPriceSpecification', price: String(s.priceUsdMonthly), priceCurrency: 'USD', unitCode: 'MON', billingDuration: 'P1M' },
    itemOffered: { '@type': 'Service', name: `Convertlyft ${plan}` },
  });
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebPage', '@id': `${url}#webpage`, url, name: 'Convertlyft pricing', isPartOf: { '@id': 'https://convertlyft.example/#website' }, about: { '@id': 'https://convertlyft.example/#org' } },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://convertlyft.example/' },
      { '@type': 'ListItem', position: 2, name: 'Pricing', item: url },
    ] },
    { '@type': 'Organization', '@id': 'https://convertlyft.example/#org', name: 'Convertlyft', url: 'https://convertlyft.example/', logo: 'https://convertlyft.example/assets/icon-512.png', sameAs: SAME_AS,
      hasOfferCatalog: { '@type': 'OfferCatalog', name: 'Convertlyft plans', itemListElement: [
        offer(free, 'Free', `Up to ${fmt(free.visits)} visits a month`, 'Free'),
        ...steps.map((s) => offer(s, `Pro, ${fmt(s.visits)} visits a month`, `${fmt(s.visits)} visits a month`, 'Pro')),
      ] } },
  ] }).replace(/</g, '\\u003c');
}

/**
 * The one-sentence summary of the ladder: the page's meta description and the pricing line in
 * llms.txt (scripts/build-llms.mjs, owner 2026-10-22), so the two can never say different prices.
 */
export function pricingSummary({ free, steps }) {
  return `Free up to ${fmt(free.visits)} visits a month, then Pro from $${steps[0].priceUsdMonthly} a month. Every feature on every plan. Prices in USD.`;
}

/** CVL-568 (owner 2026-10-29): SEO reports, from the free scan to credits, in the order a site meets them. The words are
 *  owner-words SEO_REPORTS_BLOCK (pricing-v2.ts SEO_REPORTS_WORDS); every number is passed in (pricing-v2.ts
 *  SEO_REPORTS_PRICING and the Free step); none is typed here. The header's "SEO reports" lands here. */
export function seoReportsBlock(free, seo, w) {
  if (!seo || !w) return '';
  const fill = (t, pages = 0) => t.replace('{pages}', fmt(pages)).replace('{perPage}', fmt(seo.creditsPerPage))
    .replace('{usd}', fmt(seo.packUsd)).replace('{pack}', fmt(seo.packCredits)).replace('{crawl}', fmt(seo.crawlPages));
  const cards = [
    [w.freeScanTitle, `${fill(w.freeScanBody, seo.freeScanPages)} <a href="/seo-audit">${w.freeScanLink}</a>`],
    [w.accountTitle, `${fill(w.accountBody, free.pagesPerMonth)} <a href="/start">${w.accountLink}</a>`],
    [w.creditsTitle, fill(w.creditsBody)],
  ];
  return `
    <section class="wrap split seo-reports" id="seo-reports" aria-labelledby="v2-seo-reports">
      <h2 id="v2-seo-reports">${w.title}</h2>
      <div class="plain-rows">${cards.map(([b, p]) => `
        <div><p class="hd">${b}</p><p>${p}</p></div>`).join('')}
      </div>
    </section>`;
}

/** CVL-795: the dial's bar heights, rising evenly to the last step (5k = .14 ... 500k+ = 1). */
const tickHeight = (i, count) => Number((0.14 + ((1 - 0.14) * i) / count).toFixed(2));

/** The page. `free`/`steps`/`talkTo` are pricing-v2.ts's FREE_STEP, PRO_STEPS and TALK_TO_US. */
/** `names`: pricing-v2.ts PLAN_NAMES (the route passes it; ponytail: the default only serves tests that render the page directly).
 *  `trial` (CVL-787 VS4): owner-words TRIAL, or null. Its `pricing` line under the opening line, `chip` beside "Pro" and `home`
 *  above the Pro button (CVL-920, owner 15 Nov; it was under it). Earlier, `trial`: CVL-640's line under the opening line (Ipsion note, 2 Nov: the page opened on Free with no word of the trial), given only while the reverse trial is on (pricing.mjs). */
export function renderPricingV2Page({ free, steps, talkTo, words: w, seo = null, seoWords = null, extra = null, trial = null, names = { free: 'Free', pro: 'Pro' } }) {
  const ev = extraVisits(extra);
  const all = [free, ...steps];
  const pick = 1; // CVL-920 (owner 15 Nov): the dial opens on the first Pro step, the visits a trial starts on. It was 2, the 25k step (preview v4).
  const s = all[pick];
  // V9: the v1 page's title names Scale; v2 has only Free and Pro. D27: no per-visit price.
  const title = 'Pricing: Free and Pro, everything included | Convertlyft';
  const description = pricingSummary({ free, steps });
  const og = `
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="https://convertlyft.example/pricing">
<meta property="og:image" content="https://convertlyft.example/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="https://convertlyft.example/og.png">`;
  const addr = escapeHtml(talkTo);
  return `${head({ title, description, canonical: '/pricing', extra: og })}
<script type="application/ld+json">${jsonLd(free, steps)}</script>${HEAD_SCRIPTS.replace('<script src="/webmcp-trial.js" defer>', '<script src="/webmcp-trial.js">')}
</head>
<body class="pricing" data-pricing="v2" data-page="/pricing" data-segment>${SPRITE}
<a class="skip" href="#main">Skip to main content</a>${NAV}
  <main id="main">
    <section class="wrap price-head pricing-hero">
      <h1>One price, everything included.</h1>
      <div>
        <p class="lede">Free up to ${fmt(free.visits)} visits a month. Recordings, heatmaps, funnels, errors, your site's SEO check and ${w.pagePlans} are on every plan. You only choose how many visits a month.</p>${trial ? `
        <p class="price-offer v2-trial">${escapeHtml(trial.pricing)}</p>` : ''}
      </div>
    </section>
    <section class="v2-dial" aria-label="Choose your visits">
      <div class="dial-pick">
        <label for="v2-step">How many visits a month does your site get?</label>
        <div class="v2-visits" id="v2-visits">${fmt(s.visits)} <small>visits a month</small></div>
        <div class="v2-ticks">${all.map((x, i) => `<button type="button" data-step="${i}" style="--n:${tickHeight(i, all.length)}"><i></i><span>${short(x.visits)}</span>${i === 0 ? `<em>${names.free}</em>` : ''}</button>`).join('')}<button type="button" data-step="${all.length}" style="--n:1"><i></i><span>${short(steps.at(-1).visits)}+</span></button></div>
        <input id="v2-step" type="range" min="0" max="${all.length}" step="1" value="${pick}" aria-label="Visits a month">
      </div>
      <div class="dial-plan">
        <div class="plan-top">
          <div class="v2-name" id="v2-name"><h2 id="v2-pro-h">${names.pro}</h2><span class="v2-tag">${w.recommended}</span>${trial ? `<span class="v2-tag trial">${escapeHtml(trial.chip)}</span>` : ''}</div>
          <div class="toggle" role="group" aria-label="Billing">
            <button type="button" id="v2-monthly" aria-pressed="true">Monthly</button>
            <button type="button" id="v2-yearly" aria-pressed="false">Yearly · 2 months free</button>
          </div>
        </div>
        <div class="v2-price" id="v2-price">$${fmt(s.priceUsdMonthly)} <small>/ month</small></div>
        <div class="v2-rate" id="v2-rate"></div>${trial ? `
        <p class="v2-trial" id="v2-trial">${escapeHtml(trial.home)}</p>` : ''}
        <div class="cta-row">
          <a class="btn brand" id="v2-cta" href="/start">Start free</a>
        </div>
        <a class="v2-free" id="v2-free" href="/start">or start on Free &rarr;</a>
        <dl class="v2-allow" id="v2-allow">${allowances(s, w)}</dl>
      </div>
    </section>
    <aside class="v2-freecard" aria-labelledby="v2-free-h">
      <div class="wrap free-row">
        <div class="free-name">
          <h2 id="v2-free-h">${names.free}</h2>
          <p>$${fmt(free.priceUsdMonthly)} &middot; up to ${fmt(free.visits)} visits a month</p>
          <p class="stat-line" id="v2-stat"><b data-stat="websites"></b> websites tracked or audited.<span data-stat-time></span></p>
          <a class="btn ghost" href="/start">Start free</a>
        </div>
        <div class="free-form">
          <div class="free-doors">
            <form method="post" action="/api/auth/google/start" style="display:contents"><button type="submit" class="btn brand"><svg class="pico" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z"/></svg>Continue with Google</button></form>
          </div>
          <details class="free-email">
            <summary>Continue with email</summary>
            <!-- CVL-446: a WebMCP tool on every page: /start's sign-up, as /start declares it (the trial script above loads
                 before it, not deferred). No toolautosubmit; it opens the sign-up and creates nothing. -->
            <form class="inputrow" action="/app/#/signup" method="get" toolname="start_free_account" tooltitle="Start a free Convertlyft account" tooldescription="Opens the free Convertlyft sign-up with this email address filled in. It does not create the account: the person presses the button, then confirms the email we send. No card needed.">
              <input inputmode="email" autocapitalize="none" aria-label="Email address" class="field" type="email" name="email" placeholder="you@company.com" autocomplete="email" required toolparamdescription="The email address to sign up with">
              <button type="submit" class="btn ghost">Continue</button>
            </form>
          </details>
        </div>
      </div>
    </aside>
${included(w)}
    <section class="wrap promises" aria-label="Promises">${promises(w).map(([b, p]) => `
      <div><p class="hd">${b}</p><p>${p}</p></div>`).join('')}
    </section>
    <section class="wrap ladder-sec" id="ladder">
      <h2>Every step at a glance</h2>
      <div class="v2-ladder" tabindex="0">
        <table>
          <thead><tr><th>Visits a month</th><th>Monthly</th><th>Yearly</th><th>${w.pagesScanned}</th><th>${w.keywordsTracked}</th><th>${w.pagePlans}</th><th>${w.competitorsWatched}</th></tr></thead>
          <tbody>${ladderRows(free, steps, pick, w)}
          <tr><td>${short(steps.at(-1).visits)}+</td><td colspan="6">${ev ? ev.faq : `${w.talkToUs}: email <a href="mailto:${addr}">${addr}</a> and we size every amount to your traffic.`}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="tax">Prices in USD. Taxes added where they apply.</p>
      <p class="tax">${comparison(steps)}</p>
    </section>
    <section class="band-paper grow" aria-labelledby="v2-grow">
      <div class="wrap split">
        <h2 id="v2-grow">What happens when you grow</h2>
        <div>
          <div class="plain-rows">${growth(w).map(([b, p]) => `
            <div><p class="hd">${b}</p><p>${p}</p></div>`).join('')}
          </div>${ev ? `
          <div class="sum">
            <h3 id="v2-billing">${ev.title}</h3>
            <p>${ev.example}</p>
          </div>` : ''}
        </div>
      </div>
    </section>
${seoReportsBlock(free, seo, seoWords)}
    <section class="faq wrap">
      <h2>Questions</h2>
      <div class="faq-list">${faqs(steps, `<a href="mailto:${addr}">${addr}</a>`, w, ev).map(([q, a]) => `
        <details class="faq"><summary>${q}</summary><p>${a}</p></details>`).join('')}
      </div>
    </section>
    <section class="close">
      <div class="wrap">
        ${trial ? `<h2>Start on ${names.pro}, free for 14 days</h2>
        <p>Your new account gets 10,000 visits a month, no card needed. After 14 days it moves to ${names.free}, up to ${fmt(free.visits)} visits a month with every feature, unless you choose ${names.pro}.</p>` : `<h2>${w.everything}</h2>
        <p>${names.free} up to ${fmt(free.visits)} visits a month.</p>`}
        <div class="cta-row"><a class="btn brand" href="/start">Start free</a></div>
      </div>
    </section>
  </main>${FOOTER}
<script src="/pricing-dial.js" defer></script>
<script src="/oauth-wait.js" defer></script>
${ev ? `<p id="v2-above" hidden data-yearly="${escapeHtml(ev.yearly)}">${escapeHtml(ev.faq)}</p>
` : ''}<script type="application/json" id="v2-ladder">${JSON.stringify({ steps: all.map(published), talkTo, words: publishedWords(w) })}</script>
<script src="/pricing-v2.js" defer></script>
</body>
</html>
`;
}
