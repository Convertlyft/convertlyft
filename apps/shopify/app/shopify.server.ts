import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { installShop } from "@convertlyft/db/shopify-install";
import { db } from "./db.server";
import { readShop, shopOwnerDoor } from "./install.server";
import { sessionStorage } from "./session-storage.server";
import { connectPixel } from "./pixel.server";
import { writePublicKey } from "./theme.server";

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage,
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  hooks: {
    // First open on a shop (and every reinstall): the shop's workspace (D6).
    afterAuth: async ({ admin }) => {
      const owners = shopOwnerDoor({
        origin: process.env.CVL_MAIN_ORIGIN ?? "https://convertlyft.example",
        secret: process.env.CVL_SHOPIFY_INTERNAL_SECRET ?? "",
      });
      const installed = await installShop(await db(), owners, await readShop(admin));
      // The theme embed reads the key from this metafield (extensions/convertlyft-embed).
      await writePublicKey(admin, installed.publicKey);
      // The checkout half: the app pixel, keyed the same (extensions/convertlyft-pixel). A failure here
      // must not fail the install; the app home connects a missing pixel on its next open (ensurePixel).
      await connectPixel(admin, installed.publicKey).catch((e) => console.error("[pixel] connect at install failed:", (e as Error).message));
    },
  },
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
