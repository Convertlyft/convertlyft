import type { ActionFunctionArgs } from "react-router";
import { recordComplianceRequest, type ComplianceTopic } from "@convertlyft/db/shopify-install";
import { verifiedWebhook } from "../webhook.server";
import { db } from "../db.server";

// The three mandatory compliance webhooks (privacy-law-compliance). A bad HMAC
// is answered 401 by verifiedWebhook. Each request is queued and answered
// at once; the export or erase is done later by the processor that holds
// eraser rights (0337), inside Shopify's 30 days.
const TOPICS: Record<string, ComplianceTopic> = {
  CUSTOMERS_DATA_REQUEST: "customers/data_request",
  CUSTOMERS_REDACT: "customers/redact",
  SHOP_REDACT: "shop/redact",
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, webhookId } = await verifiedWebhook(request, Object.keys(TOPICS));
  const known = TOPICS[topic];
  if (!known) return new Response(null, { status: 400 });
  // A retry (same webhook id) or a shop we never installed queues nothing; both still get 200.
  await recordComplianceRequest(await db(), webhookId, shop, known, payload);
  return new Response();
};
