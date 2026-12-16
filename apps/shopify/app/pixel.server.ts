// Slice 4 (T5): the app web pixel (extensions/convertlyft-pixel) carries the
// checkout half of a visit. Install connects it with the workspace's public key;
// a reinstall updates the pixel the shop already has.

interface GraphqlClient {
  graphql(query: string, opts?: { variables?: Record<string, unknown> }): Promise<Response>;
}

type Mutation = { webPixel: { id: string } | null; userErrors: { message: string }[] };

/**
 * The shop's app pixel id, or null when it has none. Shopify answers the lookup with an error, not
 * null, when there is no pixel yet, and the library raises GraphQL errors as exceptions in production
 * (an { errors } body in tests): both mean "none". Any other error is real and is thrown.
 */
async function existingPixel(admin: GraphqlClient): Promise<string | null> {
  const none = (m: string) => /no web pixel was found/i.test(m);
  let body: { data?: { webPixel?: { id: string } | null } | null; errors?: { message: string }[] };
  try {
    body = (await (await admin.graphql(`#graphql
      query ConvertlyftPixel { webPixel { id } }`)).json()) as typeof body;
  } catch (e) {
    if (none((e as Error).message ?? '')) return null;
    throw e;
  }
  return body.data?.webPixel?.id ?? null;
}

export async function connectPixel(admin: GraphqlClient, publicKey: string): Promise<string> {
  const settings = JSON.stringify({ accountKey: publicKey });
  const id = await existingPixel(admin);

  const body = (await (
    await (id
      ? admin.graphql(
          `#graphql
          mutation ConvertlyftPixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
            webPixelUpdate(id: $id, webPixel: $webPixel) { webPixel { id } userErrors { message } }
          }`,
          { variables: { id, webPixel: { settings } } },
        )
      : admin.graphql(
          `#graphql
          mutation ConvertlyftPixelCreate($webPixel: WebPixelInput!) {
            webPixelCreate(webPixel: $webPixel) { webPixel { id } userErrors { message } }
          }`,
          { variables: { webPixel: { settings } } },
        ))
  ).json()) as { data?: { webPixelCreate?: Mutation; webPixelUpdate?: Mutation }; errors?: { message: string }[] };

  const result = body.data?.webPixelUpdate ?? body.data?.webPixelCreate;
  if (!result) throw new Error(`web pixel: ${body.errors?.map((e) => e.message).join("; ")}`);
  if (result.userErrors.length || !result.webPixel) throw new Error(result.userErrors.map((e) => e.message).join("; "));
  return result.webPixel.id;
}

/** For the app home: is the checkout pixel connected on this shop? */
export async function pixelConnected(admin: GraphqlClient): Promise<boolean> {
  return (await existingPixel(admin)) !== null;
}

/**
 * For the app home: connected, connecting it now if the shop has none (an install whose pixel step
 * failed heals on the next open), or null when Shopify could not be asked.
 */
export async function ensurePixel(admin: GraphqlClient, publicKey: string): Promise<boolean | null> {
  try {
    if (await pixelConnected(admin)) return true;
    await connectPixel(admin, publicKey);
    return true;
  } catch {
    return null;
  }
}
