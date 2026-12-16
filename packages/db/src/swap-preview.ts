/**
 * SEEING A SWAP BEFORE ANYBODY ELSE DOES.
 *
 * THE CONSTRAINT THAT SHAPES THIS. A disabled swap is not in the compiled plan
 * — `compilePlan` skips it, so the tag never receives it, so there is nothing
 * on the page to preview. The obvious fix, baking disabled swaps into the plan
 * behind a flag, is the one that must not happen: the plan is bytes on every
 * page of the customer's site, and every visitor would carry drafts nobody has
 * approved.
 *
 * SO THE OWNER'S PREVIEW COSTS A REQUEST AND A VISITOR'S SWAP DOES NOT. That
 * asymmetry is the whole design (§6.6). The preview fetches one swap by token
 * and applies it after paint, so the owner sees a flicker; the moat —
 * "no round-trip before a swap decides" — is untouched for everybody else.
 *
 * WHY A SIGNED TOKEN RATHER THAN A SESSION. The preview is opened in a normal
 * browser on the CUSTOMER'S OWN DOMAIN, where our session cookie does not
 * exist and cannot be sent cross-site. A token carries its own authority,
 * scoped to one swap and expiring on its own — which is also what makes it
 * safe to paste into a message to a colleague: it shows one draft on one site
 * for a short while and grants nothing else.
 */

/** How long a preview link works. Long enough to look at it and show somebody;
 *  short enough that a link in an old chat is dead rather than dormant. */
export const PREVIEW_TTL_SECONDS = 60 * 60 * 2;

/**
 * THE SECRET is `CVL_SWAP_PREVIEW_SECRET`, else `CONNECT_STATE_SECRET` — the
 * rule device marks (`CVL_DEVICE_MARK_SECRET`) and brief links
 * (`CVL_BRIEF_LINK_SECRET`) follow, read per request. Production has no state
 * secret; null when neither is set, and then nothing is minted or read.
 */
export function previewSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.CVL_SWAP_PREVIEW_SECRET || env.CONNECT_STATE_SECRET || null;
}

export interface PreviewClaim {
  readonly workspaceId: string;
  readonly swapId: string;
  /** Unix seconds. */
  readonly expires: number;
}

/** URL-safe base64, no padding — this rides in a query string. */
function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * THE PURPOSE LABEL (security review of PR #400). The state secret also signs
 * the GitHub install state, so the message signed here is labelled — a preview
 * signature is then valid for nothing else, and nothing else for a preview. The
 * same reason `digest-unsubscribe.ts` signs `cvl.unsub.v1|` + payload.
 */
const PREVIEW_PURPOSE = 'cvl.swap-preview.v1|';

async function sign(payload: string, secret: string): Promise<string> {
  if (!secret) throw new Error('swap preview: no secret to sign with');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${PREVIEW_PURPOSE}${payload}`)));
}

/** `<workspace>.<swap>.<expiry>.<signature>` */
export async function mintPreviewToken(claim: PreviewClaim, secret: string): Promise<string> {
  const payload = `${claim.workspaceId}.${claim.swapId}.${claim.expires}`;
  return `${payload}.${await sign(payload, secret)}`;
}

/**
 * The claim a token carries, or null.
 *
 * NULL FOR EVERY FAILURE, and deliberately the same null: a caller that could
 * tell "bad signature" from "expired" from "malformed" would be an oracle for
 * probing them apart. The owner-facing message says "this preview link has
 * expired or is not valid" and means both.
 *
 * THE COMPARISON IS CONSTANT-TIME. A signature check that returns early on the
 * first wrong byte leaks the correct prefix to anybody willing to time it, and
 * a preview token is a bearer credential however small.
 */
export async function readPreviewToken(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<PreviewClaim | null> {
  // An empty secret verifies nothing — an HMAC under "" is one anybody can make
  // (the same refusal the retired error-brief link made, CVL-388 S28).
  if (!secret) return null;
  const parts = (token ?? '').split('.');
  if (parts.length !== 4) return null;
  const [workspaceId, swapId, expiresRaw, signature] = parts as [string, string, string, string];
  const expires = Number(expiresRaw);
  if (!Number.isFinite(expires) || expires <= nowSeconds) return null;
  const expected = await sign(`${workspaceId}.${swapId}.${expires}`, secret);
  if (expected.length !== signature.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (diff !== 0) return null;
  return { workspaceId, swapId, expires };
}
