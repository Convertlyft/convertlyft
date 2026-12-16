/**
 * H7 (SPEED-SCALE-BUILD) — customer two-step sign-in.
 *
 * THE GATE. Changing the team or API tokens needs a session that passed the
 * second factor (`aal2` in the Supabase token) when the caller is the
 * workspace's owner or the platform owner (OWNER_EMAIL). Members may turn it on
 * but are not required to. Reads are never gated. Pure, so connect-server and
 * the archived routes decide alike.
 *
 * Billing is NOT gated — owner ruling Q34 (2026-10-14): "any billing action
 * should be the least friction possible". Checkout, packs, plan changes,
 * cancel/keep, the top-up ceiling and the Stripe portal pass on an aal1
 * session; signing in and holding the billing right is the whole check. Nor
 * is sign-in itself challenged (Q37): the code is asked only here.
 */
/**
 * EMPTY BY OWNER RULING, 2026-10-15: "remove 2FA from all front end customers,
 * causing issues for them". No customer had enrolled, so the gate blocked every
 * workspace owner from tokens, team changes and allowing an AI app (MCP
 * consent/device). Two-step sign-in stays an opt-in in Settings (enrol, verify,
 * recovery codes all still work); nothing in the customer app requires it. The
 * admin host keeps its own aal2 gate (staging/api/_lib/admin-guard.mjs).
 * Was: ['team', 'api_access'] (H7).
 */
export const MFA_GATED_REQUIREMENTS: readonly string[] = [];

export type MfaRefusal = 'mfa_required';

export const MFA_REFUSAL_SENTENCE = 'two-step sign-in required';

export function mfaGate(input: {
  aal: string | null | undefined;
  role: string;
  email: string;
  required: string;
  method: string;
  ownerEmail?: string | undefined;
}): MfaRefusal | null {
  const method = input.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (!MFA_GATED_REQUIREMENTS.includes(input.required)) return null;
  if (input.aal === 'aal2') return null;
  const platformOwner = !!input.ownerEmail && input.ownerEmail.trim().toLowerCase() === input.email.trim().toLowerCase();
  return input.role === 'owner' || platformOwner ? 'mfa_required' : null;
}
