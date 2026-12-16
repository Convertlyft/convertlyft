import { actionHref } from './digest-action';
import { renderFinding } from './digest-email-copy';
import type { DigestFinding } from './digest';
import { W7_LIGHT, renderW7Email, type RenderedEmail, type W7Block } from './w7-email';

/**
 * The four one-off notices (DESIGN.md §10a).
 *
 *   one urgent finding — a severity threshold crossed. ONE finding, ONE link.
 *   site audit ready   — the crawl finished. The hook's payoff.
 *   credits low        — a balance threshold. State the refill date.
 *   invite             — an owner added somebody.
 *
 * All W7 LIGHT: these are one-off notices, and only the daily briefing is dark
 * (`w7-email.ts` records the owner decision that keeps it that way).
 */

/** Why a notification arrived. One sentence, and it names the workspace. */
function memberFooter(workspaceName: string): string {
  return `You get this because you are on the ${workspaceName} workspace in Convertlyft.`;
}

// --- one urgent finding ------------------------------------------------------

export interface UrgentFindingEmailInput {
  workspaceName: string;
  /** App origin, used to build the one deep link. */
  origin: string;
  finding: DigestFinding;
  /** `YYYY-MM-DD` — the day the finding belongs to, so the sentence dates itself. */
  date: string;
  unsubscribeUrl: string;
}

/**
 * A single finding, on its own, because it could not wait for the morning.
 *
 * NOT A DIGEST, and the difference is structural rather than editorial: one
 * finding, one link, no counts, no "and 4 others", nothing to scan. A reader who
 * gets this and sees a list has been handed the morning briefing early, which is
 * the failure this template exists to avoid.
 *
 * THE SENTENCE IS THE DIGEST'S SENTENCE. `renderFinding` is the same function
 * the briefing and the dashboard use; a second vocabulary is how one customer
 * ends up being told two different things about one fault.
 *
 * IT REFUSES A WIN. `renderFinding` can return tone `lift`, and a lift is never
 * urgent — the app says this plainly ("a finding is a thing that needs a person;
 * it is never a win"). Sending one as an interruption would teach people that an
 * out-of-band mail from us might be nothing, which is how the channel dies. The
 * caller's severity threshold must filter first; reaching here with a lift is a
 * bug, so it throws rather than quietly mailing a celebration.
 */
export function renderUrgentFindingEmail(input: UrgentFindingEmailInput): RenderedEmail {
  const rendered = renderFinding(input.finding, input.date);
  if (rendered.tone === 'lift') {
    throw new Error(
      'urgent email: a lift is never urgent — filter on severity before calling this',
    );
  }

  const blocks: W7Block[] = [
    { kind: 'heading', text: 'One thing worth looking at now' },
    {
      kind: 'finding',
      tone: rendered.tone,
      headline: rendered.headline,
      detail: rendered.detail,
    },
    { kind: 'lead', text: `What to do next: ${rendered.next_step}` },
  ];

  if (rendered.action) {
    blocks.push({
      kind: 'button',
      label: rendered.action.label,
      href: actionHref(input.origin, rendered.action),
    });
  }

  blocks.push({
    kind: 'note',
    text:
      'This arrived on its own rather than waiting for the morning email, because it crossed ' +
      'the level you asked to hear about straight away. Everything else still comes at 07:00.',
  });

  return renderW7Email({
    // The finding's own sentence is the subject. A generic "you have a new
    // finding" would make the reader open the mail to learn what every other
    // product would have told them in the subject line.
    subject: rendered.headline,
    palette: W7_LIGHT,
    blocks,
    footerNote: memberFooter(input.workspaceName),
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

// --- site audit ready --------------------------------------------------------

export const AUDIT_READY_EMAIL_SUBJECT = 'Your site audit is ready';

export interface AuditReadyEmailInput {
  workspaceName: string;
  siteUrl: string | null;
  /** Deep link to the SEO room's audit tab. */
  auditUrl: string;
  /** `summary.crawl_status.pages_crawled`. */
  pagesCrawled: number;
  /**
   * `summary.page_metrics.onpage_score`, whole. `null` is a real state — the
   * crawl can finish without one — and MISSING IS NOT ZERO: a score of 0 would
   * be a claim that the site failed every check, which is a very different
   * sentence from "the crawl did not produce a score".
   */
  onpageScore: number | null;
  /** CVL-872 S4c: the Install room, while nothing has arrived from the site: the mail's next step. Absent or null: none. */
  installUrl?: string | null;
  unsubscribeUrl: string;
}

export function renderAuditReadyEmail(input: AuditReadyEmailInput): RenderedEmail {
  const site = input.siteUrl ?? 'your site';
  const blocks: W7Block[] = [
    { kind: 'heading', text: 'Your site audit is ready' },
    {
      kind: 'lead',
      text: `We finished reading ${site}. Every page it read is listed, with what is wrong on each one.`,
    },
    {
      kind: 'fact',
      label: 'Pages read',
      value: input.pagesCrawled.toLocaleString('en-US'),
    },
  ];

  if (input.onpageScore === null) {
    blocks.push({
      kind: 'note',
      text:
        'The crawl finished without an overall score, so there is no single number to give you. ' +
        'What is wrong on each page is all there.',
    });
  } else {
    blocks.push({
      kind: 'fact',
      label: 'On-page score',
      value: `${input.onpageScore} out of 100`,
    });
    blocks.push({
      kind: 'note',
      text:
        'The score is a whole number on purpose. A crawl of this size cannot tell one decimal ' +
        'place from another, and printing one would claim a precision it does not have.',
    });
  }

  blocks.push({ kind: 'button', label: 'Open the audit', href: input.auditUrl });
  // CVL-872 S4c (owner copy line 10): the next step while the tag is not on the site. A link, not a second button:
  // one press per mail (w7-email.ts).
  if (input.installUrl) {
    blocks.push({ kind: 'note', text: 'Next: add the tag to your site, and Convertlyft shows who visits and where they leave.' });
    blocks.push({ kind: 'link', label: 'Add the tag', href: input.installUrl });
  }

  return renderW7Email({
    subject: AUDIT_READY_EMAIL_SUBJECT,
    site: input.workspaceName, // CVL-872 S4c: a sweep mail now, and every subject starts with the site (owner 2026-10-20)
    palette: W7_LIGHT,
    blocks,
    footerNote: memberFooter(input.workspaceName),
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

// --- invite ------------------------------------------------------------------

export interface InviteEmailInput {
  workspaceName: string;
  /** Whoever pressed the button. Their address, so the reader can place it. */
  invitedByEmail: string;
  /** The address the invite is bound to — the only one that can accept it. */
  inviteeEmail: string;
  /** What they join as (TEAM-INVITES Q9). */
  role: 'admin' | 'member';
  /** The expiry, already formatted for a person ("22 September 2026"). */
  expiresOn: string;
  /** The invite link, resolved against the dashboard's origin. */
  inviteUrl: string;
  /**
   * `null` in every case today, and that is not an oversight.
   *
   * The one-click unsubscribe this product has is
   * `signUnsubscribeToken(workspaceId, userId)`, and an INVITED ADDRESS HAS NO
   * `userId` — the account does not exist until the invite is claimed. There is
   * therefore no token to sign and no list to leave. DESIGN.md §10a's rule is
   * "one-click unsubscribe where it is not a security email"; the honest
   * reading where no list exists is to say so, which the footer does, rather
   * than to mint a link that unsubscribes nobody from nothing.
   */
  unsubscribeUrl: string | null;
}

export interface RemovedEmailInput {
  workspaceName: string;
  removedByEmail: string;
}

/**
 * Somebody's seat on a workspace was removed (TEAM-INVITES Q22).
 *
 * No unsubscribe, for the invite's reason turned around: they are no longer on
 * the workspace, so there is no list here for them to leave, and the footer
 * says this is a one-off rather than minting a link that leaves nothing.
 */
export function renderRemovedEmail(input: RemovedEmailInput): RenderedEmail {
  const blocks: W7Block[] = [
    { kind: 'heading', text: `You no longer have access to ${input.workspaceName}` },
    {
      kind: 'lead',
      text: `${input.removedByEmail} removed you from ${input.workspaceName} on Convertlyft. You can no longer open it.`,
    },
    { kind: 'note', text: 'Your own account and any workspaces of your own are unchanged.' },
    {
      kind: 'note',
      text: `If you think this was a mistake, ask ${input.removedByEmail} to invite you again.`,
    },
  ];
  return renderW7Email({
    subject: `You no longer have access to ${input.workspaceName} on Convertlyft`,
    palette: W7_LIGHT,
    blocks,
    footerNote: 'This is a one-off notice about your access. We will not write to you about this workspace again.',
    unsubscribeUrl: null,
  });
}

export interface OwnerTeamNoticeInput {
  workspaceName: string;
  adminEmail: string;
  action: 'invited' | 'removed';
  personEmail: string;
  teamUrl: string;
}

/**
 * The Owner is told when an Admin changes who is on the team (TEAM-INVITES Q22).
 *
 * ONE FACT AND WHERE TO ACT ON IT. The Owner is the person answerable for who
 * can see and change their workspace, so an access change they did not make is
 * worth a mail; everything else about the team is on the Team card already.
 * No unsubscribe: this is a security notice about the owner's own workspace.
 */
export function renderOwnerTeamNoticeEmail(input: OwnerTeamNoticeInput): RenderedEmail {
  const fact =
    input.action === 'invited'
      ? `${input.adminEmail} invited ${input.personEmail} to ${input.workspaceName}`
      : `${input.adminEmail} removed ${input.personEmail} from ${input.workspaceName}`;
  const blocks: W7Block[] = [
    { kind: 'heading', text: 'A change to your team' },
    { kind: 'lead', text: `${fact}.` },
    { kind: 'button', label: 'Open the team', href: input.teamUrl },
  ];
  return renderW7Email({
    subject: fact,
    palette: W7_LIGHT,
    blocks,
    footerNote: `You own ${input.workspaceName}, so you hear about access changes an admin makes.`,
    unsubscribeUrl: null,
  });
}

/**
 * Somebody was invited to a workspace (TEAM-INVITES Q7, Q33).
 *
 * SENT, NOT HANDED OVER. The owner decided (2026-09-15) that the invite goes by
 * email as well as by copied link. The token then reaches the mailbox it was
 * written for, and the claim still needs that address as well as the token, so
 * a forwarded mail grants nothing to whoever it was forwarded to.
 *
 * WHAT THIS MAIL MAY PROMISE is the role, and no more: a Member's rights are
 * whatever the owner ticked, which can change before they accept, so the mail
 * says what the role IS rather than listing rights it cannot keep true.
 */
export function renderInviteEmail(input: InviteEmailInput): RenderedEmail {
  const roleSentence =
    input.role === 'admin'
      ? "You'll join as an Admin, who runs the workspace day to day and can invite people."
      : "You'll join as a Member. You can see everything, and do what the owner has given you the right to do.";
  const blocks: W7Block[] = [
    { kind: 'heading', text: `You're invited to ${input.workspaceName}` },
    {
      kind: 'lead',
      text:
        `${input.invitedByEmail} invited you to the ${input.workspaceName} workspace in ` +
        'Convertlyft, which reads what people do on a website and says what is worth fixing.',
    },
    { kind: 'note', text: roleSentence },
    { kind: 'button', label: 'Accept invite', href: input.inviteUrl },
    {
      kind: 'note',
      text: `This invite works only for ${input.inviteeEmail} and expires on ${input.expiresOn}.`,
    },
    {
      kind: 'note',
      text: "If you weren't expecting this, ignore it. Nothing happens unless you accept.",
    },
  ];

  return renderW7Email({
    subject: `${input.invitedByEmail} invited you to ${input.workspaceName} on Convertlyft`,
    palette: W7_LIGHT,
    blocks,
    // Not `memberFooter`: they are not on the workspace yet, and saying they are
    // would be the first thing this product told them, and false.
    footerNote:
      input.unsubscribeUrl === null
        ? 'This is a one-off invitation. We will not write to this address again unless you accept it.'
        : `You were invited to ${input.workspaceName} on Convertlyft.`,
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

/** CVL-388 S28-b: a writer invited, with sign-in, to one content brief (brief-access.ts). Sent only behind CVL_WRITER_INVITE_MAIL. */
export interface BriefInviteEmailInput {
  workspaceName: string;
  invitedByEmail: string;
  inviteeEmail: string;
  /** The search the brief is for. */
  keyword: string;
  expiresOn: string;
  inviteUrl: string;
}

export function renderBriefInviteEmail(input: BriefInviteEmailInput): RenderedEmail {
  const blocks: W7Block[] = [
    { kind: 'heading', text: `A content brief to write: "${input.keyword}"` },
    {
      kind: 'lead',
      text:
        `${input.invitedByEmail} invited you to read one SEO content brief for ${input.workspaceName} in Convertlyft: ` +
        `what to write for the search "${input.keyword}".`,
    },
    { kind: 'note', text: 'You sign in to open it. You see this brief only, nothing else of the site.' },
    { kind: 'button', label: 'Open the brief', href: input.inviteUrl },
    { kind: 'note', text: `This invite works only for ${input.inviteeEmail} and expires on ${input.expiresOn}.` },
    { kind: 'note', text: "If you weren't expecting this, ignore it. Nothing happens unless you accept." },
  ];
  return renderW7Email({
    subject: `${input.invitedByEmail} invited you to write for ${input.workspaceName}`,
    palette: W7_LIGHT,
    blocks,
    footerNote: 'This is a one-off invitation. We will not write to this address again unless you accept it.',
    unsubscribeUrl: null,
  });
}
