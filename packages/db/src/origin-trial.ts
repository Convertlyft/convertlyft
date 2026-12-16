/**
 * CVL-388 (owner 2026-10-19): a Chrome origin-trial token says when it expires, so nothing in this repo hard-codes the
 * trial's end. The token is base64 of: 1 version byte, a 64-byte signature, a 4-byte big-endian payload length at
 * offset 65, then the JSON payload at 69 ({ origin, feature, expiry (unix seconds), isThirdParty, … }).
 * Used by the WebMCP injector (stop injecting an expired token) and the ops alerter (renew 14 days before).
 * Plain enough for the browser and Node (atob + DataView). Never log the token itself.
 */
export interface TrialTokenPayload {
  feature: string | null;
  origin: string | null;
  expiry: Date;
}

/** The token's payload, or null when it is not a decodable origin-trial token. */
export function decodeTrialToken(token: string | null | undefined): TrialTokenPayload | null {
  if (!token) return null;
  try {
    const bin = atob(token.trim());
    if (bin.length < 69) return null;
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const len = new DataView(bytes.buffer).getUint32(65, false);
    if (len <= 0 || 69 + len > bytes.length) return null;
    const payload = JSON.parse(new TextDecoder().decode(bytes.subarray(69, 69 + len))) as Record<string, unknown>;
    const seconds = Number(payload.expiry);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return {
      feature: typeof payload.feature === 'string' ? payload.feature : null,
      origin: typeof payload.origin === 'string' ? payload.origin : null,
      expiry: new Date(seconds * 1000),
    };
  } catch {
    return null;
  }
}

/** Whole days from `now` until the token expires (negative once expired), or null when it cannot be read. */
export function trialDaysLeft(token: string | null | undefined, now: Date = new Date()): number | null {
  const p = decodeTrialToken(token);
  return p ? Math.floor((p.expiry.getTime() - now.getTime()) / 86_400_000) : null;
}
