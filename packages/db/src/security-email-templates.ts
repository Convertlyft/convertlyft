import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

/**
 * SECURITY MAIL. Read this header before adding anything to this file.
 *
 * A message in here reaches somebody who is trying to get into their own
 * account. Three rules hold, and the file boundary is where they are enforced:
 *
 * 1. **NO UNSUBSCRIBE, in the body or as a header.** A person must not be able
 *    to switch off the mail that recovers their own account, and a mail client
 *    offering them a one-click way to do it is a support ticket at best and an
 *    unrecoverable account at worst. Every template here passes
 *    `unsubscribeUrl: null`, and they are sent through
 *    `transactional-email.ts`, which HAS NO UNSUBSCRIBE FIELD TO FORGET — the
 *    lane, not a code review, is what makes this true. (DESIGN.md §10a.)
 *
 * 2. **NO MARKETING CLAIM.** Not a feature, not a plan, not a reason to be
 *    excited. Somebody is resetting a password. §10a says this of the
 *    verification mail and the same restraint applies here for the same reason:
 *    a security path that also sells is a security path people stop trusting.
 *
 * 3. **NO SEVERITY COLOUR.** `.claude/rules/voice.md` lets a colour mean
 *    exactly one of three things — a win, a leak or a human gate, or something
 *    broken — and none of the three is true of "press this to choose a new
 *    password". So the one press is the ink brush, which carries no severity
 *    meaning, and there is no green, amber or red anywhere in the file. The
 *    `#e8a33d` / `hsl(45,90%,55%)` argument therefore never arises here.
 *
 * `verify-email-template.ts` is the other member of this class and predates the
 * shared shell; it is left exactly as Phase 2 shipped and proved it, because a
 * template with a confirmed real delivery behind it is not worth re-rendering
 * for tidiness. `email-safety.test.ts` runs the same laws over both.
 */

export const PASSWORD_RESET_SUBJECT = 'Choose a new password';

export interface PasswordResetEmailInput {
  /**
   * The full recovery link.
   *
   * NOTE FOR WHOEVER WIRES THIS. Today `POST /api/auth/reset` calls GoTrue's
   * `/recover`, and GOTRUE RENDERS AND SENDS ITS OWN TEMPLATE — this one is not
   * in that path. Reaching it means either replacing the template in the
   * Supabase project, or minting our own single-use token and sending through
   * `transactional-email.ts` the way signup does. Both are decisions with a
   * blast radius; neither is a render concern. Recorded in the Phase 8a report.
   */
  resetUrl: string;
}

export function renderPasswordResetEmail(input: PasswordResetEmailInput): RenderedEmail {
  return renderW7Email({
    subject: PASSWORD_RESET_SUBJECT,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: PASSWORD_RESET_SUBJECT },
      {
        kind: 'lead',
        text: 'Somebody asked to reset the password on this Convertlyft account. Press the button and pick a new one.',
      },
      { kind: 'button', label: 'Choose a new password', href: input.resetUrl },
      {
        kind: 'note',
        text: 'The link works once. If it has expired, ask for another from the sign-in page.',
      },
      {
        kind: 'note',
        text:
          'If this was not you, ignore this email. Your password does not change, nobody is ' +
          'signed in, and the link expires on its own.',
      },
      { kind: 'divider' },
      { kind: 'note', text: 'If the button does not work, copy this into your browser:' },
      { kind: 'mono', text: input.resetUrl },
    ],
    footerNote:
      'Convertlyft - you are receiving this because a password reset was asked for on this address.',
    // A SECURITY PATH. See rule 1 in the file header. This is the only value
    // this argument may ever take in this file.
    unsubscribeUrl: null,
  });
}

// --- password changed --------------------------------------------------------

export const PASSWORD_CHANGED_SUBJECT = 'Your Convertlyft password was changed';

/**
 * GoTrue sends this after a password change (2026-10-11, owner decision): the
 * notice that tells somebody their account was touched when they did not touch
 * it. `scripts/supabase-auth-email.ts` installs it with `{{ .Email }}` as the
 * address. A security path: no unsubscribe, and one press — get a new reset link.
 */
export function renderPasswordChangedEmail(input: { email: string; forgotUrl: string }): RenderedEmail {
  return renderW7Email({
    subject: PASSWORD_CHANGED_SUBJECT,
    palette: W7_LIGHT,
    preheader: 'If you did not change it, reset it now and nobody else can sign in with the old one.',
    blocks: [
      { kind: 'heading', text: 'Your password was changed' },
      { kind: 'lead', text: `The password on the Convertlyft account for ${input.email} was just changed.` },
      { kind: 'note', text: 'If you changed it, there is nothing else to do.' },
      {
        kind: 'note',
        text: 'If you did not, choose a new password now. The old one already stopped working, so whoever changed it is the only one who knows the current one.',
      },
      { kind: 'button', label: 'Reset my password', href: input.forgotUrl },
    ],
    footerNote: 'Convertlyft - you are receiving this because the password on this address was changed.',
    // A SECURITY PATH, like the reset above.
    unsubscribeUrl: null,
  });
}

// --- two-step sign-in reset by support ---------------------------------------

export const TWO_STEP_RESET_SUBJECT = 'Your two-step sign-in was reset';

/** "14 October 2026": the UTC calendar day of the reset. */
export function twoStepResetDay(at: Date): string {
  return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Owner ruling Q38 (2026-10-14): a platform admin reset this person's two-step
 * sign-in (authenticators and recovery codes removed) on the admin host. The
 * copy is the owner's two sentences and nothing else. A security path: no
 * unsubscribe.
 */
export function renderTwoStepResetEmail(input: { at: Date }): RenderedEmail {
  return renderW7Email({
    subject: TWO_STEP_RESET_SUBJECT,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: TWO_STEP_RESET_SUBJECT },
      {
        kind: 'lead',
        text: `Your two-step sign-in was reset by Convertlyft support on ${twoStepResetDay(input.at)}. Set it up again in Settings → Two-step sign-in.`,
      },
    ],
    footerNote: 'Convertlyft - you are receiving this because two-step sign-in on this address was reset.',
    // A SECURITY PATH. See rule 1 in the file header.
    unsubscribeUrl: null,
  });
}
