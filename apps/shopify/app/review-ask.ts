// CVL-781: ask for an App Store review once, through Shopify's own modal, from the app home. The owner's gates (grill
// Q15, 7 Nov): a tracked visit and the theme embed on (here), installed at least 7 days and never asked before
// (packages/db shopify-install.ts claimReviewAsk, stored per shop). No incentive, no onboarding ask (Shopify review policy).

export interface ReviewState {
  embed: "on" | "off" | "unknown";
  firstEventAt: string | null | undefined;
}

/** True when the shop has real data: a tracked visit, with the theme embed on in its live theme. */
export function shouldAskForReview({ embed, firstEventAt }: ReviewState): boolean {
  return embed === "on" && !!firstEventAt && !Number.isNaN(Date.parse(firstEventAt));
}

/** The shop's one ask, claimed only when the app home may ask; a failed claim never asks. */
export async function claimIfEligible(state: ReviewState, claim: () => Promise<boolean>): Promise<boolean> {
  if (!shouldAskForReview(state)) return false;
  return claim().catch(() => false);
}

type ReviewsApi = { reviews?: { request?: () => Promise<unknown> } };

/** Calls App Bridge's review modal if present; never throws. */
export async function requestReview(): Promise<void> {
  const bridge = (globalThis as { shopify?: ReviewsApi }).shopify;
  try {
    await bridge?.reviews?.request?.();
  } catch {
    // The modal is best effort; a failed ask must not break the app home.
  }
}
