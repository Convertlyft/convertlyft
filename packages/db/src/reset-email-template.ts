import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

/**
 * CVL-704: "Reset your password", mailed by our own sender (Resend) instead of Supabase's, so a reset spends no
 * project-wide mail hour. The same rules as the verify mail (verify-email-template.ts): one button, no marketing claim
 * of any kind, no unsubscribe. It is a security path.
 *
 * THE WORDS ARE THE OWNER'S TO APPROVE (CVL-704 copy table, owner question Q11). Until then the mail is off behind the
 * `reset_mail_own_sender` runtime flag (default OFF). It names no expiry time: the link's life is the auth project's
 * setting, not a number this file knows.
 */

export type { RenderedEmail };

export const RESET_EMAIL_SUBJECT = 'Reset your Convertlyft password';

export interface ResetEmailInput {
  /** The one-time recovery link. It appears exactly twice: the button, and the copy-into-your-browser line. */
  resetUrl: string;
}

export function renderResetEmail(input: ResetEmailInput): RenderedEmail {
  return renderW7Email({
    subject: RESET_EMAIL_SUBJECT,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: RESET_EMAIL_SUBJECT },
      { kind: 'lead', text: 'Someone asked to reset the password of the Convertlyft account at this address. Press the button to choose a new one.' },
      { kind: 'button', label: 'Choose a new password', href: input.resetUrl },
      { kind: 'note', text: 'The link works once.' },
      { kind: 'note', text: 'If this was not you, ignore this email. Your password stays as it is.' },
      { kind: 'divider' },
      { kind: 'note', text: 'If the button does not work, copy this into your browser:' },
      { kind: 'mono', text: input.resetUrl },
    ],
    footerNote: 'Convertlyft - you are receiving this because a password reset was asked for this address at convertlyft.example.',
    // A SECURITY PATH: no unsubscribe, ever.
    unsubscribeUrl: null,
  });
}
