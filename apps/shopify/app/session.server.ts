import { Session } from "@shopify/shopify-api";

type SessionParams = ConstructorParameters<typeof Session>[0];

/** A sealed session's payload back into a Session: JSON stores its dates as strings. */
export function sessionFrom(payload: Record<string, unknown>): Session {
  const params = { ...payload } as unknown as SessionParams;
  if (payload.expires) params.expires = new Date(payload.expires as string);
  if (payload.refreshTokenExpires) params.refreshTokenExpires = new Date(payload.refreshTokenExpires as string);
  return new Session(params);
}
