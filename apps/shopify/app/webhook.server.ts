import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A webhook checked by its HMAC alone, for the topics that need no token: app/uninstalled and the
 * compliance three. authenticate.webhook also loads the shop's offline token and refreshes it when
 * expired; after the app is removed that refresh is refused and it throws a bare 500, so those
 * webhooks were never handled (live 2026-10-17).
 *
 * - No app secret configured → 500, never a check against an empty key (anyone could sign that).
 * - A bad or missing HMAC → 401.
 * - A topic the route does not handle → 400.
 * - The HMAC covers the body only, so the shop header must match the shop the signed body names
 *   (myshopify_domain on app/uninstalled, shop_domain on the compliance three) → 401 otherwise.
 */
export async function verifiedWebhook(request: Request, topics: readonly string[]) {
  if (request.method !== "POST") throw new Response(null, { status: 405 });
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error("[webhook] SHOPIFY_API_SECRET is not set; refusing to verify");
    throw new Response(null, { status: 500 });
  }
  const raw = await request.text();
  const given = Buffer.from(request.headers.get("x-shopify-hmac-sha256") ?? "", "base64");
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Response(null, { status: 401 });

  // Same form authenticate.webhook hands back: "shop/redact" → "SHOP_REDACT".
  const topic = (request.headers.get("x-shopify-topic") ?? "").toUpperCase().replace(/\//g, "_");
  if (!topics.includes(topic)) throw new Response(null, { status: 400 });

  const payload = JSON.parse(raw) as { myshopify_domain?: unknown; shop_domain?: unknown };
  const shop = (request.headers.get("x-shopify-shop-domain") ?? "").toLowerCase();
  const signedShop = String(payload.myshopify_domain ?? payload.shop_domain ?? "").toLowerCase();
  if (!shop || shop !== signedShop) throw new Response(null, { status: 401 });

  return { shop, topic, webhookId: request.headers.get("x-shopify-webhook-id") ?? "", payload };
}
