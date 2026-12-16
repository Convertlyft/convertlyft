import { INGEST_ENDPOINT } from './snippet.ts';

/**
 * S6 — the Shopify custom pixel, served per workspace with the key filled in.
 *
 * WHY A SECOND PASTE EXISTS AT ALL. Shopify's checkout and thank-you pages do
 * not run the theme's code, so the install line (`snippet.ts`) is never loaded
 * on the page that knows the order. A custom pixel (Shopify admin → Settings →
 * Customer events) is the one place a store owner's own script runs there, in
 * a sandbox that offers `analytics.subscribe`, `browser.cookie.get` and
 * `browser.sendBeacon` and nothing else — no `document`, no `window`.
 *
 * PORTED FROM THE PIXEL THAT IS LIVE ON TWO STORES: the event map, the cookie
 * names, the deterministic UUID, the beacon, and the rule that nothing in here
 * may ever throw into somebody's checkout.
 *
 * ONE THING IS NOT PORTED, BECAUSE IT WAS WRONG. That pixel sent the whole
 * `cvl_sid` cookie as `session_id`, and the tag writes that cookie as
 * `<session id>.<last seen>.<started>` (packages/tracker/src/tracker.ts,
 * getSessionId). Measured on production 2026-09-20: of its 93 events carrying a
 * session, none carried a bare session id, so none joined the visit the tag
 * had opened — the one "stitched" purchase marked a separate three-event
 * session converted while the 33-event visit behind it stayed unconverted.
 * A session id the tag mints is a UUID and has no dot in it, so everything
 * before the first dot is the id in both the three-part and the older two-part
 * cookie.
 *
 * ITS FAILURES ARE NOT REPORTED, AND THAT IS A KNOWN GAP (alerting spine PR5,
 * 2026-10-16). `handle` swallows every error so a checkout never breaks, and
 * nothing hears it. There is no error path the pixel can reach: the platform
 * sink (`/api/internal/sink`) needs a secret that must never be pasted into a
 * store, and an `exception` event through ingest would land in the store
 * owner's own Errors room as their error. A lost purchase shows up only as a
 * missing `purchase` row. The Shopify app's server side is captured
 * (apps/shopify/app/errors.server.ts).
 */

const PUBLIC_KEY = /^pk_[0-9a-f]{32}$/;

/**
 * The complete script to paste into Shopify's pixel editor.
 *
 * THE KEY IS CHECKED BEFORE IT IS INTERPOLATED. It lands inside a JS string
 * literal that runs in a store's checkout, so anything that is not exactly a
 * public key is refused rather than escaped — and a secret key must never be
 * printed into something a person pastes into a third party's admin.
 */
export function shopifyPixel(publicKey: string): string {
  if (!PUBLIC_KEY.test(publicKey)) throw new Error('shopifyPixel: not a public key');
  return `// Convertlyft purchase pixel
// Shopify admin → Settings → Customer events → Add custom pixel
// Paste this ENTIRE script into the code box, then Save, then Connect.
var ENDPOINT = '${INGEST_ENDPOINT}';
var WORKSPACE_KEY = '${publicKey}'; // public write key, safe to embed

var EVENT_MAP = {
  product_added_to_cart: 'add_to_cart',
  checkout_started: 'checkout_start',
  payment_info_submitted: 'payment_info',
  checkout_completed: 'purchase'
};

var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Ingest requires a UUID event_id. event.id is one on current Shopify,
// but derive deterministically if that ever changes so retries still dedup.
function uuidFrom(id) {
  if (UUID_RE.test(id)) return id.toLowerCase();
  var h = 0x811c9dc5;
  for (var i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  var hex = (h.toString(16) + id.replace(/[^0-9a-f]/gi, '')).replace(/-/g, '');
  hex = (hex + '00000000000000000000000000000000').slice(0, 32);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-4' + hex.slice(13, 16) +
         '-a' + hex.slice(17, 20) + '-' + hex.slice(20, 32);
}

async function handle(event) {
  try {
    var eventKey = EVENT_MAP[event.name];
    if (!eventKey) return;

    var cvlVisitor = await browser.cookie.get('cvl_visitor');
    // The tag stores cvl_sid as "<session id>.<last seen>.<started>". Only the
    // part before the first dot is the id the visit's other events carry.
    var cvlSid = String((await browser.cookie.get('cvl_sid')) || '').split('.')[0];

    var checkout = (event.data && event.data.checkout) || null;
    var properties = {
      shopify_event: event.name,
      source: 'shopify_pixel'
    };
    try {
      var loc = event.context && event.context.document && event.context.document.location;
      if (loc && loc.pathname) properties.path = loc.pathname;
    } catch (e) { /* context redacted */ }
    if (cvlSid) {
      properties.session_id = cvlSid;
    } else {
      properties.cvl_unstitched = true;
    }
    if (checkout && checkout.totalPrice && checkout.totalPrice.amount != null) {
      properties.value = Number(checkout.totalPrice.amount);
      properties.currency = checkout.totalPrice.currencyCode;
    }
    if (checkout && checkout.order && checkout.order.id) {
      properties.order_id = String(checkout.order.id);
    }
    if (checkout && checkout.lineItems) {
      properties.line_item_count = checkout.lineItems.length;
    }
    if (event.name === 'product_added_to_cart') {
      var line = event.data && event.data.cartLine;
      if (line) {
        if (line.merchandise && line.merchandise.product && line.merchandise.product.title) {
          properties.product = String(line.merchandise.product.title).slice(0, 120);
        }
        if (line.cost && line.cost.totalAmount) {
          properties.value = Number(line.cost.totalAmount.amount);
          properties.currency = line.cost.totalAmount.currencyCode;
        }
        if (line.quantity != null) properties.quantity = line.quantity;
      }
    }

    await browser.sendBeacon(ENDPOINT, JSON.stringify({
      event_key: eventKey,
      workspace_key: WORKSPACE_KEY,
      visitor_id: cvlVisitor || event.clientId,
      occurred_at: event.timestamp,
      event_id: uuidFrom(String(event.id)),
      properties: properties
    }));
  } catch (e) {
    // tracking must never break checkout — swallow everything
  }
}

analytics.subscribe('product_added_to_cart', handle);
analytics.subscribe('checkout_started', handle);
analytics.subscribe('payment_info_submitted', handle);
analytics.subscribe('checkout_completed', handle);
`;
}
