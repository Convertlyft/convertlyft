import type { LoaderFunctionArgs } from "react-router";
import { shopDataRequestExport } from "@convertlyft/db/shopify-install";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";

// A customers/data_request export, for the merchant to send on to the shopper
// (Shopify has no shopper channel). Only the shop's own, and only while kept:
// exports are purged 30 days after they were made.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const data = await shopDataRequestExport(await db(), session.shop, params.id ?? "");
  if (data === null) return new Response("Not found", { status: 404 });
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="convertlyft-data-request-${params.id}.json"`,
      "cache-control": "no-store",
    },
  });
};
