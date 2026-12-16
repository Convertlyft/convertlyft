import { getEmailProvider } from './digest-email-provider';
import { unsubscribeUrl } from './digest-unsubscribe';
import { renderWelcomeEmail } from './install-email-templates';

/**
 * Delivery for the §10a NOTIFICATION templates — the ones that are not a
 * security path.
 *
 * ---- WHICH LANE, AND WHY IT IS THIS ONE --------------------------------------
 *
 * There are two providers and the split is by SECURITY CLASS, not by template
 * count:
 *
 *   `transactional-email.ts`   — verification, password reset. NO unsubscribe
 *                                field exists on the message, so a security
 *                                mail cannot grow one by accident.
 *   `digest-email-provider.ts` — everything else. `EmailMessage` REQUIRES
 *                                `unsubscribeUrl` and the provider sets
 *                                `List-Unsubscribe` / `List-Unsubscribe-Post:
 *                                One-Click` from it.
 *
 * DESIGN.md §10a asks for one-click unsubscribe on everything that is not a
 * security email, and routing the notifications through the provider that
 * cannot send without one makes that a TYPE ERROR rather than a review comment.
 * That is the separation the brief says to keep, used rather than merely
 * preserved.
 *
 * ---- WHAT THIS DOES NOT DO ---------------------------------------------------
 *
 * It does not preflight the unsubscribe route. `sendDigestEmails` does, and is
 * right to: it is a batch, so one probe protects hundreds of messages and costs
 * nothing per message. Here the send sits inside somebody's verification
 * request, and a network round trip on that path buys one message's worth of
 * assurance at the cost of latency on the most important click in the funnel.
 *
 * What it does instead is refuse on the failure the probe was really guarding
 * against: **a missing signing secret**. `signUnsubscribeToken` falls back to a
 * random per-process secret when `CONVERTLYFT_SESSION_SECRET` is unset, which
 * would mint a link that verifies nowhere — a dead unsubscribe in somebody's
 * inbox, and legally the worst kind of failure to have. Fail closed and say so.
 */

export type LifecycleSendResult =
  | { ok: true; id?: string }
  | { ok: false; error: string };

export interface WelcomeEmailSendInput {
  to: string;
  /** Origin of the app the links point at, e.g. `https://convertlyft.example`. */
  origin: string;
  workspaceId: string;
  /** The account that just proved it owns `to` — half of the unsubscribe token. */
  userId: string;
  workspaceName: string;
  /** The PUBLIC key that goes in `data-workspace-key`. Never the secret one. */
  publicKey: string;
}

/**
 * The mail that follows a verified address into install.
 *
 * IDEMPOTENT BY CONSTRUCTION, not by a ledger. Its trigger is
 * `consumeEmailVerification`, and a verification token is single-use — the row
 * is consumed inside one statement — so this can be called at most once per
 * address per issued link. That matters because none of the OTHER §10a
 * lifecycle triggers has that property: "the tag is sending" and "nothing has
 * arrived" both hang off a poll, so they need a persisted "we told them"
 * marker: `lifecycle_email_log` (0252), written by `lifecycle-email-sweep.ts`.
 */
export async function sendWelcomeEmail(
  input: WelcomeEmailSendInput,
): Promise<LifecycleSendResult> {
  const secret = process.env.CONVERTLYFT_SESSION_SECRET;
  if (!secret) {
    // Our failure, in our own words — the same rule the digest provider's
    // fallback follows. This string is what somebody reads when welcome mail
    // stops, and it must never suggest the address was at fault.
    return {
      ok: false,
      error:
        'we did not send the welcome email: CONVERTLYFT_SESSION_SECRET is not set here, so the ' +
        'unsubscribe link in it could not be signed',
    };
  }

  const url = unsubscribeUrl(input.origin, input.workspaceId, input.userId);
  const rendered = renderWelcomeEmail({
    workspaceName: input.workspaceName,
    // The dashboard is hash-routed: `/app/setup?ws=` is rewritten to
    // index.html and boots Home. Same form as the Stripe return URL in
    // apps/connect-server/lib/billing-routes.ts. The setup wizard, not Install:
    // a new workspace has no site address yet, and the wizard starts there.
    setupUrl: `${input.origin.replace(/\/$/, '')}/app/#/setup?ws=${encodeURIComponent(input.workspaceId)}`,
    publicKey: input.publicKey,
    unsubscribeUrl: url,
  });

  return getEmailProvider().send({
    to: input.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    unsubscribeUrl: url,
    log: { lane: 'welcome', workspaceId: input.workspaceId, userId: input.userId },
  });
}
