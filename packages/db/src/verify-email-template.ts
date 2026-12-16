import { VERIFICATION_TTL_MS } from './email-verification';
import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

/**
 * "Verify your email" — the first transactional template (DESIGN.md §10a).
 *
 * THE ONE THING IT MUST DO: get the button pressed. One button, nothing else
 * competing, and — §10a is explicit — **no marketing claim of any kind**. This
 * is a security path. There is no plan mentioned, no feature named, no reason
 * to be excited. Somebody typed an address and we are checking that they own
 * it.
 *
 * AND NO UNSUBSCRIBE. Not in the body and not as a header — see
 * `transactional-email.ts` for why the digest's provider could not be reused.
 *
 * ON THE SHARED SHELL since 2026-10-10. Phase 2 hand-wrote this one's tables
 * before `w7-email.ts` existed, and the copy had already drifted (its button
 * label was painted paper, the shell's is card). One skeleton for every
 * message: the markup rules, the palette and the reasons for both live in
 * `w7-email.ts`. There is NO severity colour here — the one press is the ink
 * brush, which carries no severity meaning.
 */

export type { RenderedEmail };

/** 24, from the TTL itself, so the sentence cannot drift from the behaviour. */
const VERIFY_LINK_HOURS = Math.round(VERIFICATION_TTL_MS / 3_600_000);

export const VERIFY_EMAIL_SUBJECT = 'Confirm your email address';

export interface VerifyEmailInput {
  /** The full one-time link. It appears exactly twice: the button, and the
   *  copy-into-your-browser line for clients that swallow the button. */
  verifyUrl: string;
}

export function renderVerifyEmail(input: VerifyEmailInput): RenderedEmail {
  return renderW7Email({
    subject: VERIFY_EMAIL_SUBJECT,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: VERIFY_EMAIL_SUBJECT },
      {
        kind: 'lead',
        text:
          'Someone entered this address to create a Convertlyft account. Press the button and we ' +
          'will set up your workspace.',
      },
      { kind: 'button', label: 'Confirm this address', href: input.verifyUrl },
      {
        kind: 'note',
        text: `The link works once, and for ${VERIFY_LINK_HOURS} hours. After that, ask for a new one from the sign-in page.`,
      },
      {
        kind: 'note',
        text:
          'If this was not you, ignore this email. The address stays unconfirmed, no workspace is ' +
          'created, and the link expires on its own.',
      },
      { kind: 'divider' },
      { kind: 'note', text: 'If the button does not work, copy this into your browser:' },
      { kind: 'mono', text: input.verifyUrl },
    ],
    footerNote:
      'Convertlyft - you are receiving this because this address was entered at convertlyft.example.',
    // A SECURITY PATH: no unsubscribe, ever.
    unsubscribeUrl: null,
  });
}
