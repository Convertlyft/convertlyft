// CVL-585 (affiliates redesign, Orch GO 2026-11-03): the parts of /affiliates that are computed, never typed.
//  - The earnings table: each monthly-billed Pro step (PRO_STEPS, pricing-v2.ts) x the commission rate (AFFILIATE_TERMS,
//    affiliates.ts), per month and over the commission months, worked in cents.
//  - Every Apply link: AFFILIATES_JOIN (affiliates.ts). Moving Join to the payout tool's portal is that one constant.
//  - Every term's words: each <span data-affiliate="<term>"> is filled from AFFILIATE_TERMS by termWords (CVL-586).
// build-staging.mjs renders the deployed page with it; the committed page is its output (site-affiliates-page.test.ts),
// so the file opens right locally. Re-render: AFFILIATES_WRITE=1 npx vite-node scripts/affiliates-page.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const usd = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const visits = (n) => n.toLocaleString('en-US');

/** One row per monthly-billed Pro step: what the customer pays a month, and the affiliate's share of it. */
export function earningsRows(steps, terms) {
  return steps.map((s) => {
    const priceCents = Math.round(s.priceUsdMonthly * 100);
    const monthCents = Math.round((priceCents * terms.commissionPercent) / 100);
    return { visits: s.visits, priceCents, monthCents, periodCents: monthCents * terms.commissionMonths };
  });
}

export function renderEarnings(steps, terms) {
  const rows = earningsRows(steps, terms)
    .map((r) => `        <tr><td><span data-earn="visits">${visits(r.visits)}</span> visits</td><td><span data-earn="price">${usd(r.priceCents)}</span></td><td><span data-earn="month">${usd(r.monthCents)}</span></td><td><span data-earn="period">${usd(r.periodCents)}</span></td></tr>`)
    .join('\n');
  return `<!-- affiliate-earnings -->
      <table class="aff-earn">
        <thead><tr><th scope="col">Pro plan, billed monthly</th><th scope="col">They pay a month</th><th scope="col">You earn a month</th><th scope="col">You earn over <span data-affiliate="commissionMonths">${terms.commissionMonths} months</span></th></tr></thead>
        <tbody>
${rows}
        </tbody>
      </table>
      <!-- /affiliate-earnings -->`;
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** How each AFFILIATE_TERMS term reads on the page, the words of its data-affiliate span (CVL-586: one place). */
export function termWords(terms) {
  return {
    commissionPercent: `${terms.commissionPercent}%`,
    commissionMonths: `${terms.commissionMonths} months`,
    clickWindowDays: `${terms.clickWindowDays} days`,
    holdDays: `${terms.holdDays} days`,
    paydayOfMonth: ordinal(terms.paydayOfMonth),
    minimumPayoutUsd: `$${terms.minimumPayoutUsd}`,
    rules: `${terms.rules}`,
    replyHours: `${terms.replyHours} hours`,
    payoutMethod: terms.payoutMethod,
    payoutCurrency: terms.payoutCurrency,
  };
}
/** The page with its computed parts filled in: the earnings table, every term's span and every Apply link. */
export function renderAffiliatesPage(html, { steps, terms, join }) {
  const block = /<!-- affiliate-earnings -->[\s\S]*?<!-- \/affiliate-earnings -->/;
  if (!block.test(html)) throw new Error('affiliates.html: no <!-- affiliate-earnings --> block');
  const words = termWords(terms);
  const span = /(<span data-affiliate="(\w+)">)[^<]*(<\/span>)/g;
  const out = html
    .replace(block, () => renderEarnings(steps, terms))
    .replace(span, (m, open, key, close) => {
      if (!(key in words)) throw new Error(`affiliates.html: data-affiliate="${key}" is not an AFFILIATE_TERMS term`);
      return `${open}${words[key]}${close}`;
    })
    .replace(/(<a [^>]*data-join[^>]*href=")[^"]*"/g, (_, a) => `${a}${join.replace(/&/g, '&amp;')}"`);
  // Review of #2404 (NIT): a span written any other way (an extra attribute, a nested tag) would keep its typed words.
  const all = out.split('data-affiliate=').length - 1;
  const filled = [...out.matchAll(span)].length;
  if (all !== filled) throw new Error(`affiliates.html: ${all - filled} data-affiliate span(s) not in the exact <span data-affiliate="term">words</span> form the renderer fills`);
  return out;
}

if (process.env.AFFILIATES_WRITE === '1') { // vite-node drops argv, so the write is asked for by name
  const { PRO_STEPS } = await import('../packages/db/src/pricing-v2.ts');
  const { AFFILIATE_TERMS, AFFILIATES_JOIN } = await import('../packages/db/src/affiliates.ts');
  const file = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../Home Page/site/affiliates.html');
  writeFileSync(file, renderAffiliatesPage(readFileSync(file, 'utf8'), { steps: PRO_STEPS, terms: AFFILIATE_TERMS, join: AFFILIATES_JOIN }));
  console.log('affiliates.html: earnings table and Apply links rendered');
}
