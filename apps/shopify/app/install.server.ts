import type { ShopDetails, ShopOwners } from "@convertlyft/db/shopify-install";

// The install hook's two outside seams: the shop as the Admin API reports it,
// and the shop's Convertlyft owner from the main app's shop-user door.

interface GraphqlClient {
  graphql(query: string): Promise<Response>;
}

const SHOP_QUERY = `#graphql
  query ConvertlyftShop { shop { id name email myshopifyDomain primaryDomain { url } } }`;

export async function readShop(admin: GraphqlClient): Promise<ShopDetails> {
  const body = (await (await admin.graphql(SHOP_QUERY)).json()) as {
    data?: { shop: { id: string; name: string; email: string; myshopifyDomain: string; primaryDomain: { url: string } | null } };
    errors?: { message: string }[];
  };
  if (!body.data) throw new Error(`shop query failed: ${body.errors?.map((e) => e.message).join("; ")}`);
  const s = body.data.shop;
  return {
    shopDomain: s.myshopifyDomain,
    shopGid: s.id,
    name: s.name,
    email: s.email,
    primaryDomain: s.primaryDomain?.url ?? null,
  };
}

interface DoorEnv {
  /** The main app (convertlyft.example), which holds the GoTrue admin key; this app does not. */
  origin: string;
  /** CVL_SHOPIFY_INTERNAL_SECRET, set on both projects. */
  secret: string;
  fetch?: typeof fetch;
}

/** The shop's owner from the main app's shop-user door, which makes the D6 choice. */
export function shopOwnerDoor(env: DoorEnv): ShopOwners {
  const f = env.fetch ?? fetch;
  return {
    async ownerFor(shop) {
      if (!env.secret) throw new Error("CVL_SHOPIFY_INTERNAL_SECRET is not set");
      const res = await f(`${env.origin.replace(/\/$/, "")}/api/internal/shopify/shop-user`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ shop_gid: shop.shopGid, email: shop.email }),
      });
      if (!res.ok) throw new Error(`shop-user door refused: ${res.status}`);
      return ((await res.json()) as { user_id: string }).user_id;
    },
  };
}
