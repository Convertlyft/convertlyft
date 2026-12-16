import type { SessionStorage } from "@shopify/shopify-app-session-storage";
import {
  deleteShopSessions,
  loadShopSession,
  sessionsForShop,
  storeShopSession,
} from "@convertlyft/db/shopify-sessions";
import { db } from "./db.server";
import { sessionFrom } from "./session.server";

// Sessions live in Postgres, sealed (packages/db/src/shopify-sessions.ts), so the
// offline access and refresh tokens are never stored in the clear.
const key = () => process.env.SHOPIFY_TOKEN_KEY ?? "";

export const sessionStorage: SessionStorage = {
  async storeSession(session) {
    await storeShopSession(await db(), key(), session.id, session.shop, session.toObject() as Record<string, unknown>);
    return true;
  },
  async loadSession(id) {
    const payload = await loadShopSession(await db(), key(), id);
    return payload ? sessionFrom(payload) : undefined;
  },
  async deleteSession(id) {
    await deleteShopSessions(await db(), [id]);
    return true;
  },
  async deleteSessions(ids) {
    await deleteShopSessions(await db(), ids);
    return true;
  },
  async findSessionsByShop(shop) {
    const payloads = await sessionsForShop(await db(), key(), shop);
    return payloads.map(sessionFrom);
  },
};
