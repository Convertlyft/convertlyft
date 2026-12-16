// Slice 2 (T3): the storefront tag ships as a theme app embed
// (extensions/convertlyft-embed). Its Liquid reads the workspace's public key
// from an app-data metafield written here at install. Whether the merchant has
// turned the embed on lives in the main theme's settings_data.json.

interface GraphqlClient {
  graphql(query: string, opts?: { variables?: Record<string, unknown> }): Promise<Response>;
}

/** The embed block's handle: extensions/convertlyft-embed/blocks/convertlyft.liquid. */
export const EMBED_HANDLE = "convertlyft";

async function gql<T>(admin: GraphqlClient, query: string, variables?: Record<string, unknown>): Promise<T> {
  const body = (await (await admin.graphql(query, variables ? { variables } : undefined)).json()) as {
    data?: T;
    errors?: { message: string }[];
  };
  if (!body.data) throw new Error(`Admin API: ${body.errors?.map((e) => e.message).join("; ")}`);
  return body.data;
}

export async function writePublicKey(admin: GraphqlClient, publicKey: string): Promise<void> {
  const { currentAppInstallation } = await gql<{ currentAppInstallation: { id: string } }>(
    admin,
    `#graphql
    query ConvertlyftInstallation { currentAppInstallation { id } }`,
  );
  const { metafieldsSet } = await gql<{ metafieldsSet: { userErrors: { message: string }[] } }>(
    admin,
    `#graphql
    mutation ConvertlyftKey($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { metafields { id } userErrors { message } }
    }`,
    {
      metafields: [
        {
          ownerId: currentAppInstallation.id,
          namespace: "convertlyft",
          key: "public_key",
          type: "single_line_text_field",
          value: publicKey,
        },
      ],
    },
  );
  if (metafieldsSet.userErrors.length) throw new Error(metafieldsSet.userErrors.map((e) => e.message).join("; "));
}

/** settings_data.json starts with a comment block; the JSON follows it. */
export function embedEnabled(settingsData: string): boolean {
  const json = settingsData.slice(settingsData.indexOf("{"));
  let current: unknown;
  try {
    current = (JSON.parse(json) as { current?: unknown }).current;
  } catch {
    return false;
  }
  if (!current || typeof current !== "object") return false;
  const blocks = (current as { blocks?: Record<string, { type?: string; disabled?: boolean }> }).blocks ?? {};
  return Object.values(blocks).some(
    (b) => typeof b.type === "string" && b.type.startsWith(`shopify://apps/convertlyft/blocks/${EMBED_HANDLE}/`) && b.disabled !== true,
  );
}

export type EmbedState = "on" | "off" | "unknown";

export async function readEmbedState(admin: GraphqlClient): Promise<EmbedState> {
  const { themes } = await gql<{
    themes: { nodes: { files: { nodes: { body: { content?: string } }[] } }[] };
  }>(
    admin,
    `#graphql
    query ConvertlyftEmbed {
      themes(first: 1, roles: [MAIN]) {
        nodes { files(filenames: ["config/settings_data.json"], first: 1) {
          nodes { body { ... on OnlineStoreThemeFileBodyText { content } } }
        } }
      }
    }`,
  );
  const content = themes.nodes[0]?.files.nodes[0]?.body.content;
  if (content === undefined) return "unknown";
  return embedEnabled(content) ? "on" : "off";
}

export function embedLink(shop: string, apiKey: string): string {
  return `https://${shop}/admin/themes/current/editor?context=apps&template=index&activateAppId=${apiKey}/${EMBED_HANDLE}`;
}
