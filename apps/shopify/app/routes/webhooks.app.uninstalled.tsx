import type { ActionFunctionArgs } from "react-router";
import { markShopUninstalled } from "@convertlyft/db/shopify-install";
import { verifiedWebhook } from "../webhook.server";
import { db } from "../db.server";
import { sessionStorage } from "../session-storage.server";

// T13: the tokens go, the shop is stamped and its workspace stops taking
// events. Data stays until shop/redact (48 h later). Shopify may deliver this
// more than once; every step is safe to repeat.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await verifiedWebhook(request, ["APP_UNINSTALLED"]);
  console.log(`Received ${topic} webhook for ${shop}`);

  await markShopUninstalled(await db(), shop);
  const sessions = await sessionStorage.findSessionsByShop(shop);
  if (sessions.length) await sessionStorage.deleteSessions(sessions.map((s) => s.id));

  return new Response();
};
