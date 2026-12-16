// Google Ads tag config (AW-20380576739, account 000-000-0000). A file, not the inline snippet Google hands
// out, so the marketing CSP needs no new script hash. scripts/dogfood-tag.mjs injects it, prod only.
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', 'AW-20380576739');

// CVL-796 (owner, 2026-11-04): Google's library (153 KiB) loads once the page is idle, or at the first scroll, tap
// or key if that comes sooner, not with the page. Until it does, every gtag() call above and below waits in
// dataLayer and is sent when it arrives. /ads/signup (the primary conversion) and /ads/purchase keep their own tag,
// loaded with the page, so this never adds a second copy where one is already there.
(() => {
  let loaded = false;
  const load = () => {
    if (loaded || document.querySelector('script[src^="https://www.googletagmanager.com/gtag/js"]')) return;
    loaded = true;
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=AW-20380576739';
    document.head.appendChild(s);
  };
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'scroll']) addEventListener(type, load, { once: true, passive: true, capture: true });
  const whenIdle = () => (window.requestIdleCallback ? requestIdleCallback(load, { timeout: 3000 }) : setTimeout(load, 2000));
  if (document.readyState === 'complete') whenIdle(); else addEventListener('load', whenIdle, { once: true });
})();

// Secondary conversions (observed, not bid on). Sign-up, the primary one, fires from /ads/signup.
const GADS = {
  startFree: 'AW-20380576739/DdNheAUwYqswGJAFcuLB',
  seoAudit: 'AW-20380576739/cSBKgATtcEKYfvpTHWBV',
  contact: 'AW-20380576739/CRArgUpAmNEMWCPZpypY',
  pricingView: 'AW-20380576739/TxybBNwMMbAVGvKjvASy',
  demoOpened: 'AW-20380576739/GBLdCxntgTMDTcBKrBfH',
  auditCap: 'AW-20380576739/LFTAaCceSNBrjnNngHMk', // CVL-872 S4d: "Audit hit page limit" (7897287965)
};
const gadsConversion = (sendTo) => gtag('event', 'conversion', { send_to: sendTo, transport_type: 'beacon' });

if (location.pathname === '/pricing') gadsConversion(GADS.pricingView);
if (location.pathname === '/try') gadsConversion(GADS.demoOpened);
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  // CVL-872 S4d: a door that carries a free scan (/start?scan=<id>, the audit page's) is the same Start free.
  if (/^(https:\/\/convertlyft\.example)?\/start(\?scan=[^&#]*)?$/.test(href)) gadsConversion(GADS.startFree);
  else if (href === 'mailto:support@convertlyft.example') gadsConversion(GADS.contact);
}, true);
// CVL-872 S4d: the audit's cap wall says when it is shown (seo-audit-cap.js shown(), once a run); the label stays here.
document.addEventListener('cvl:audit-cap-shown', () => gadsConversion(GADS.auditCap), true);
// A form counts once per page load: a double-click or click-then-Enter submits it twice (review 1756 #2).
const counted = new WeakSet();
document.addEventListener('submit', (e) => {
  if (counted.has(e.target)) return;
  // CVL-580 blog: a post's inline and rail audit cards are the end box's form without the toolname (a page declares the
  // run_free_seo_audit tool once, in its end box). Those two placements, and only those, count as the same seoAudit.
  if (e.target.getAttribute('toolname') === 'run_free_seo_audit' || /^blog_(inline|rail)$/.test(e.target.getAttribute('data-placement') || '')) { counted.add(e.target); gadsConversion(GADS.seoAudit); }
  // CVL-580 (owner Q33): the /pricing Free card's one "Start free" is its email form now, not a link to /start;
  // it counts as the same startFree it counted before, so a layout change does not read as a drop in Ads.
  else if (location.pathname === '/pricing' && (e.target.getAttribute('toolname') === 'start_free_account' || e.target.closest('.free-doors'))) { counted.add(e.target); gadsConversion(GADS.startFree); }
}, true);
