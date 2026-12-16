// CVL-388 (owner, 2026-10-20, option A): a confirmed sign-up counts as a result on OUR OWN marketing site.
// When the emailed link's password is accepted (PasswordReset.jsx), one `signup_completed` goes to the
// marketing workspace (scripts/dogfood-tag.mjs DOGFOOD_PUBLIC_KEY), as the visitor its tag already knows:
// cvl_visitor and cvl_sid are domain-wide cookies, so the sign-up joins the visits that led to it.
//
// Not the tag itself: /app carries the App tag, and the tracker runs once per page (window.convertlyft),
// so a second tag would do nothing. One plain POST also means no recording or heatmap inside /app.
// Prod only, as the tags are: no App tag on the page (staging, local) = nothing is sent.
import { DOGFOOD_PUBLIC_KEY } from '../../../../../scripts/dogfood-tag.mjs';

export const SIGNUP_EVENT = 'signup_completed';

const cookieOf = (jar, name) => {
  const hit = jar.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : '';
};

/** Never throws, never rejects. keepalive: the page reloads right after.
 *  @param {{ doc?: Document, fetchImpl?: typeof fetch, now?: () => Date, uuid?: () => string }} [opts]
 *  @returns {Promise<boolean>} whether the event was handed to the browser */
export async function sendSignupCompleted({ doc = document, fetchImpl = fetch, now = () => new Date(), uuid = () => crypto.randomUUID() } = {}) {
  try {
    if (!doc.querySelector('script[data-workspace-key]')) return false;
    const jar = doc.cookie;
    const visitor = cookieOf(jar, 'cvl_visitor');
    if (!visitor) return false;
    // ponytail: the App tag on this page keeps cvl_sid fresh (<sid>.<last>.<minted>), so no idle check here.
    const sid = cookieOf(jar, 'cvl_sid').split('.')[0];
    await fetchImpl('/api/ingest', {
      method: 'POST',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_key: SIGNUP_EVENT,
        visitor_id: visitor,
        workspace_key: DOGFOOD_PUBLIC_KEY,
        occurred_at: now().toISOString(),
        properties: { ...(sid ? { session_id: sid } : {}), producer: 'cvl_app' },
        event_id: uuid(),
      }),
    });
    return true;
  } catch {
    return false; // the count is ours to lose, never the sign-up
  }
}

export const ADS_SIGNUP_PAGE = '/ads/signup';
export const ADS_PURCHASE_PAGE = '/ads/purchase';
export const ADS_SIGNUP_SENT = 'cvl-ads-signup-sent';

/** A Google Ads conversion, from a hidden frame of a marketing page (Home Page/site/ads/*.html), so Google's
 *  script never runs under the /app CSP (H2). Prod only, as the tags are. Resolves when Google has the hit or
 *  after `waitMs`, whichever is first: callers may navigate right after. Never rejects. */
function adsFrame(src, { doc = document, win = window, waitMs = 1500 } = {}) {
  return new Promise((done) => {
    try {
      if (!doc.querySelector('script[data-workspace-key]')) return done(false);
      const frame = doc.createElement('iframe');
      const finish = (sent) => { win.removeEventListener('message', onMessage); clearTimeout(timer); done(sent); };
      const onMessage = (e) => { if (e.source === frame.contentWindow && e.data === ADS_SIGNUP_SENT) finish(true); };
      const timer = setTimeout(() => finish(false), waitMs);
      win.addEventListener('message', onMessage);
      frame.hidden = true;
      frame.src = src;
      doc.body.appendChild(frame);
    } catch {
      done(false); // the conversion is ours to lose, never the sign-up or the purchase
    }
  });
}

/** The Sign-up conversion, when the emailed link is confirmed (PasswordReset.jsx). */
export const sendAdsSignup = (opts) => adsFrame(ADS_SIGNUP_PAGE, opts);

/** CVL-617 (owner 2026-10-30, "count once on first landing"): the mark the OAuth callback sets on the request that
 *  created a Google or GitHub account (staging/api/_lib/gate.mjs ADS_SIGNUP_COOKIE, same name). */
export const ADS_SIGNUP_COOKIE = '__Host-cvl_ads_signup';

/** That account's one Sign-up conversion, on its first signed-in landing. The mark is spent BEFORE the send, so a
 *  reload never sends again; another device or a later sign-in never had it. An email sign-up never carries it: its
 *  Sign-up went when its link was confirmed (PasswordReset.jsx). Never rejects.
 *  @returns {Promise<boolean>} whether a Sign-up was sent */
export function sendFirstLandingSignup({ doc = document, send = sendAdsSignup } = {}) {
  try {
    if (cookieOf(doc.cookie, ADS_SIGNUP_COOKIE) !== '1') return Promise.resolve(false);
    doc.cookie = `${ADS_SIGNUP_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure`; // the __Host- rules, as it was set
    return send({ doc });
  } catch {
    return Promise.resolve(false); // the count is ours to lose, never the landing
  }
}

/** The Purchase conversion, back from Stripe (BillingGrid.jsx), with what Stripe says was charged
 *  (GET /connect/billing/checkout-session). The session id is the transaction id: Google drops a repeat. */
export const sendAdsPurchase = ({ id, amount_total, currency }, opts) =>
  adsFrame(`${ADS_PURCHASE_PAGE}?${new URLSearchParams({ t: id, v: (amount_total / 100).toFixed(2), c: currency.toUpperCase() })}`, opts);
