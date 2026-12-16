import { getPublicFunnelPayload, type PublicFunnelPayload } from '../../lib/public-funnel';

/**
 * The dogfood gate, shared by the three brand-direction candidates.
 *
 * Lifted unchanged in SEMANTICS from apps/web/app/page.tsx:33-70 because the
 * gate is a correctness rule, not a design decision: every dogfood claim on a
 * page must stand or fall with the numbers behind it.
 *
 * Both halves are required. The public key proves something is actually
 * tracking us; the share URL proves the numbers are ours and visible. A share
 * token on its own could point at any workspace, including a demo one.
 *
 * WHAT CHANGES HERE versus the shipped landing: when the gate is closed the
 * incumbent page deletes the whole section silently, so a visitor never learns
 * the live demo exists. These candidates instead render an explicit "we cannot
 * show you this yet" state (`.cannot`), which is the posture the product itself
 * takes everywhere else — CLAUDE.md: "No connector → 'we cannot measure this
 * yet', never 'no effect'". Silence about a missing measurement is the one
 * honesty failure the rest of this codebase refuses to make.
 */
export const DOGFOOD_PUBLIC_KEY = process.env.CONVERTLYFT_DOGFOOD_PUBLIC_KEY;
export const DOGFOOD_PUBLIC_URL = process.env.CONVERTLYFT_DOGFOOD_PUBLIC_URL;
export const DOGFOOD_LIVE = Boolean(DOGFOOD_PUBLIC_KEY && DOGFOOD_PUBLIC_URL);

/** Live dogfood funnel; null when unconfigured or anything at all fails. */
export async function loadShowcase(): Promise<PublicFunnelPayload | null> {
  if (!DOGFOOD_LIVE || !DOGFOOD_PUBLIC_URL) return null;
  const token = DOGFOOD_PUBLIC_URL.split('/').filter(Boolean).pop();
  if (!token) return null;
  try {
    return await getPublicFunnelPayload(token);
  } catch {
    return null; // never let the showcase break the page
  }
}

/**
 * Shared rather than inlined: all three candidate pages must round a
 * conversion rate identically, or one live funnel would read differently
 * depending on which direction the owner happens to be looking at.
 */
export function pct(conversion: number | null): string | null {
  if (conversion === null) return null;
  return `${Math.round(conversion * 100)}%`;
}

export type { PublicFunnelPayload };
