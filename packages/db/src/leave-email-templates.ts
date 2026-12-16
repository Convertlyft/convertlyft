import { PRICING } from './owner-words';
import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';
import { zoneParts } from './workspace-timezone';

/**
 * Pricing v2 V8 (owner ruling 2026-10-16): the email sent the moment the owner presses "Delete
 * everything" — what goes, when, that the sites already stopped recording, and the way to cancel
 * inside the 72 hours. Sent by the connect server on the transactional lane, to the account's owner.
 * Every claim is one the code makes true: 0357 stops ingest at the press, the account-retention job
 * erases only after the 72 hours, and a paid Stripe plan was ended at the press with no refund.
 */
export function renderDeletionScheduledEmail(input: {
  workspaceName: string;
  /** "Oct 19, 2026, 18:05" — when the 72 hours end, on the site's clock (siteMinute). */
  deleteOn: string;
  graceHours: number;
  cancelUrl: string;
  /** A paid Stripe plan was ended at the press. */
  planEnded: boolean;
}): RenderedEmail {
  return renderW7Email({
    subject: `Your Convertlyft account will be deleted on ${input.deleteOn}`,
    palette: W7_LIGHT,
    preheader: `You can cancel until ${input.deleteOn}.`,
    blocks: [
      { kind: 'heading', text: 'Your account will be deleted' },
      {
        kind: 'lead',
        text:
          `You asked us to delete everything on the account that holds ${input.workspaceName}: every site on it, ` +
          'everything recorded for them, and your sign-in. Your sites stopped recording just now.',
      },
      { kind: 'fact', label: 'Deleted on', value: input.deleteOn },
      {
        kind: 'lead',
        text: `Changed your mind? You have ${input.graceHours} hours. Cancel the deletion in Settings and everything stays, and your sites record again.`,
      },
      { kind: 'button', label: 'Cancel the deletion', href: input.cancelUrl },
      ...(input.planEnded ? [{ kind: 'note' as const, text: `Your plan ended when you pressed delete. ${PRICING.noSurprises}: nothing more is charged.` }] : []),
      { kind: 'note', text: 'If you did not ask for this, sign in and cancel it straight away.' },
    ],
    footerNote: 'You get this because you own this Convertlyft account.',
    unsubscribeUrl: null,
  });
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Oct 19, 2026, 18:05" — on the site's clock, its report zone (TZ-1), no zone suffix. */
export function siteMinute(at: Date, zone: string): string {
  const p = zoneParts(at, zone);
  return `${MONTHS_SHORT[p.month - 1]} ${p.day}, ${p.year}, ${p.hhmm}`;
}
