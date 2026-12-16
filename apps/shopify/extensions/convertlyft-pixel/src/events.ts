// Shopify standard events -> Convertlyft ingest rows, for the app web pixel.
// Ported from the pasted custom pixel (apps/connect-server/lib/shopify-pixel.ts),
// with the bare session id fix and the same deterministic event id, so a store
// that still has the pasted pixel sends the SAME event_id for a purchase and
// ingest's event_id dedupe keeps one.
//
// Checkout only: the storefront tag (theme app embed) already records pageviews
// and add-to-cart, so sending them here would count them twice. No email,
// phone or address ever leaves (protected customer data Level 1, D5).

export const EVENT_MAP: Record<string, string> = {
  checkout_started: "checkout_start",
  checkout_contact_info_submitted: "checkout_contact",
  checkout_address_info_submitted: "checkout_address",
  checkout_shipping_info_submitted: "checkout_shipping",
  payment_info_submitted: "payment_info",
  checkout_completed: "purchase",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Ingest needs a UUID event_id; event.id is one on current Shopify, else derive it stably. */
export function uuidFrom(id: string): string {
  if (UUID_RE.test(id)) return id.toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let hex = (h.toString(16) + id.replace(/[^0-9a-f]/gi, "")).replace(/-/g, "");
  hex = (hex + "00000000000000000000000000000000").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The tag writes cvl_sid as "<session id>.<last seen>.<started>"; the id is before the first dot. */
export function bareSessionId(cookie: string | null | undefined): string | null {
  const id = String(cookie ?? "").split(".")[0];
  return id || null;
}

interface PixelEvent {
  id: string;
  name: string;
  clientId: string;
  timestamp: string;
  context?: { document?: { location?: { pathname?: string } } };
  data?: {
    checkout?: {
      totalPrice?: { amount?: number | null; currencyCode?: string } | null;
      order?: { id?: string | null } | null;
      lineItems?: unknown[] | null;
    } | null;
  } | null;
}

export interface IngestBody {
  event_key: string;
  workspace_key: string;
  visitor_id: string;
  occurred_at: string;
  event_id: string;
  properties: Record<string, string | number | boolean>;
}

export function ingestBody(
  event: PixelEvent,
  workspaceKey: string,
  cookies: { visitor: string | null; sid: string | null },
): IngestBody | null {
  const eventKey = EVENT_MAP[event.name];
  if (!eventKey) return null;

  const properties: IngestBody["properties"] = { shopify_event: event.name, source: "shopify_app_pixel" };
  const path = event.context?.document?.location?.pathname;
  if (path) properties.path = path;
  const sid = bareSessionId(cookies.sid);
  if (sid) properties.session_id = sid;
  else properties.cvl_unstitched = true;

  const checkout = event.data?.checkout;
  if (checkout?.totalPrice?.amount != null) {
    properties.value = Number(checkout.totalPrice.amount);
    if (checkout.totalPrice.currencyCode) properties.currency = checkout.totalPrice.currencyCode;
  }
  if (checkout?.order?.id) properties.order_id = String(checkout.order.id);
  if (checkout?.lineItems) properties.line_item_count = checkout.lineItems.length;

  return {
    event_key: eventKey,
    workspace_key: workspaceKey,
    visitor_id: cookies.visitor || event.clientId,
    occurred_at: event.timestamp,
    event_id: uuidFrom(String(event.id)),
    properties,
  };
}
