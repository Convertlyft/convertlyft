import {
  W7_LIGHT,
  renderW7Email,
  type RenderedEmail,
  type W7Block,
} from './w7-email';
import { ROOMS } from './owner-words';

/**
 * The install lifecycle, in three messages (DESIGN.md §10a).
 *
 *   welcome + install  — after verification. Carry them into install with their key.
 *   the tag is sending — first event received. The heartbeat, as a moment.
 *   nothing has arrived — 24h after install, still silent. With the fix.
 *
 * ---- ONE VOCABULARY, NOT TWO -------------------------------------------------
 *
 * `SENDING` / `SENDING_DETAIL` / `NEVER` / `NEVER_DETAIL` are the OWNER-APPROVED
 * sentences the Install room already renders
 * (`apps/web-w7/lib/api/endpoints/install.ts:90-98`, themselves carried from the
 * MCP tool's wording). The dashboard and the inbox must not tell one person two
 * different stories about the same install, which is the same law
 * `digest-email-render.ts` states about findings.
 *
 * They are RESTATED here rather than imported because `packages/db` cannot
 * import from an app — the dependency runs the other way, and a mail template
 * that pulled a Next.js route module into the digest cron would be a far worse
 * defect than a duplicated string. The duplication is therefore closed by a
 * GATE instead: `packages/db/tests/install-email-copy-drift.test.ts` reads that
 * file off disk and fails if either copy of a sentence moves. A copy nobody
 * checks is how two vocabularies start.
 *
 * ---- Palette -----------------------------------------------------------------
 *
 * W7 LIGHT, like every one-off notice in this family and like the verification
 * mail that Phase 2 actually delivered. Only the daily briefing is dark, and
 * `w7-email.ts` records the owner decision that keeps it that way.
 */

/**
 * RE-EXPORTED, NOT RESTATED (2026-08-29). These four used to be typed here and
 * again in the dashboard, closed by a drift test — and they drifted anyway,
 * because the test was pointed at `apps/web-w7`, an app that was never
 * deployed. `install-copy.ts` is now the only place they exist; the callers of
 * this module keep importing them from here.
 */
import {
  INSTALL_NEVER,
  INSTALL_NEVER_DETAIL,
  INSTALL_SENDING,
  INSTALL_SENDING_DETAIL,
} from './install-copy';

// Re-exported as well as imported: this module's own callers and its tests have
// always taken these names from here, and a `export ... from` alone would not
// bind them for the two builders below.
export { INSTALL_NEVER, INSTALL_NEVER_DETAIL, INSTALL_SENDING, INSTALL_SENDING_DETAIL };

/** Why a notification arrived. One sentence, and it names the workspace. */
function memberFooter(workspaceName: string): string {
  return `You get this because you are on ${workspacePhrase(workspaceName)} in Convertlyft.`;
}

/** "the Emberline workspace", but never "the My workspace workspace": a name
 *  that already ends in "workspace" (the default every signup gets) is quoted. */
function workspacePhrase(workspaceName: string): string {
  return /workspace$/i.test(workspaceName.trim()) ? `“${workspaceName}”` : `the ${workspaceName} workspace`;
}

/**
 * The site, as a sentence fragment. `null` is a real state — a workspace can be
 * created before anybody records a site URL — and "your site" is the honest
 * thing to say then, never a placeholder or a guess.
 */
function siteWord(siteUrl: string | null): string {
  return siteUrl ?? 'your site';
}

// --- welcome + install -------------------------------------------------------

export const WELCOME_EMAIL_SUBJECT = 'Your workspace is ready';

export interface WelcomeEmailInput {
  workspaceName: string;
  /** Deep link to the setup wizard (#/setup): the site, the tag — four ways to add it — and the first visit. */
  setupUrl: string;
  /**
   * The workspace's PUBLIC key — the one that goes in `data-workspace-key` in
   * the customer's own page source, so it is public by construction and safe to
   * mail. The workspace's SECRET key (server-side events, shown once at
   * creation) must never reach a template; the parameter is named for the
   * public one so passing the wrong thing reads wrong at the call site.
   */
  publicKey: string;
  unsubscribeUrl: string;
}

export function renderWelcomeEmail(input: WelcomeEmailInput): RenderedEmail {
  const blocks: W7Block[] = [
    { kind: 'heading', text: 'Your workspace is ready' },
    {
      kind: 'lead',
      text:
        'One small piece of code goes on your site, and Convertlyft starts reading what people ' +
        'do on it. Nothing else is needed, and nothing is measured until that code is live.',
    },
    { kind: 'button', label: 'Set up your site', href: input.setupUrl },
    {
      kind: 'note',
      text:
        'Setup has three ways to add it: paste the line yourself, send it to your developer, or copy ' +
        'an instruction for the AI tool that built your site.',
    },
    { kind: 'divider' },
    { kind: 'fact', label: 'Workspace', value: input.workspaceName },
    {
      kind: 'note',
      text:
        'This workspace key is the one that goes in the code. It is not a password — it sits in ' +
        'your page source where anyone can read it, and it cannot be used to sign in or to read ' +
        'your numbers.',
    },
    { kind: 'mono', text: input.publicKey },
  ];

  return renderW7Email({
    subject: WELCOME_EMAIL_SUBJECT,
    palette: W7_LIGHT,
    blocks,
    footerNote: memberFooter(input.workspaceName),
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

// --- the tag is sending ------------------------------------------------------

export const TAG_SENDING_EMAIL_SUBJECT = 'The tag is sending';

export interface TagSendingEmailInput {
  workspaceName: string;
  /** The site the events are coming from, or `null` if none is on record. */
  siteUrl: string | null;
  dashboardUrl: string;
  unsubscribeUrl: string;
}

export function renderTagSendingEmail(input: TagSendingEmailInput): RenderedEmail {
  const blocks: W7Block[] = [
    { kind: 'heading', text: 'The tag is sending' },
    {
      kind: 'lead',
      text: `The first visit has arrived from ${siteWord(input.siteUrl)}. The install is done.`,
    },
    {
      // green = win. A working install is one of the few things in this product
      // that genuinely is one.
      kind: 'finding',
      tone: 'lift',
      headline: INSTALL_SENDING,
      detail: [INSTALL_SENDING_DETAIL],
    },
    { kind: 'button', label: `Open ${ROOMS.home.menu}`, href: input.dashboardUrl },
    {
      kind: 'note',
      text:
        'Rooms fill up as visits come in, so an early report describes a small number of visits ' +
        'and says so. Nothing is hidden from you while it fills.',
    },
  ];

  return renderW7Email({
    subject: TAG_SENDING_EMAIL_SUBJECT,
    site: input.workspaceName,
    palette: W7_LIGHT,
    blocks,
    footerNote: memberFooter(input.workspaceName),
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

// --- nothing has arrived -----------------------------------------------------

export const NOTHING_ARRIVED_EMAIL_SUBJECT = 'Nothing has arrived from your site yet';
/** CVL-872 S4c (owner copy line 12): the same mail to a site that came from a free SEO audit. */
export const NOTHING_ARRIVED_AUDIT_EMAIL_SUBJECT = 'See who visits your site, too';

export interface NothingArrivedEmailInput {
  workspaceName: string;
  siteUrl: string | null;
  installUrl: string;
  /** `YYYY-MM-DD` — the day the workspace was set up. Named absolutely rather
   *  than as "yesterday", so a mail read late still dates itself correctly. */
  installedDate: string;
  unsubscribeUrl: string;
  /** CVL-872 S4c: the site came from a free SEO audit (it claimed a scan): its own words, no "Fix the install". */
  auditSignUp?: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "18 Aug" — the same hand-formatting `digest-email-copy.ts` uses, so one
 *  product prints one date format. */
function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

export function renderNothingArrivedEmail(input: NothingArrivedEmailInput): RenderedEmail {
  if (input.auditSignUp) {
    // CVL-872 S4c (owner copy line 12): never told to fix an install it never started; the audit is what it came for.
    return renderW7Email({
      subject: NOTHING_ARRIVED_AUDIT_EMAIL_SUBJECT,
      site: input.workspaceName,
      palette: W7_LIGHT,
      blocks: [
        { kind: 'heading', text: 'See your visitors too' },
        { kind: 'lead', text: 'Your SEO audit is in your account. Add the tag to your site and Convertlyft also shows who visits and where they leave.' },
        { kind: 'button', label: 'Add the tag', href: input.installUrl },
      ],
      footerNote: memberFooter(input.workspaceName),
      unsubscribeUrl: input.unsubscribeUrl,
    });
  }
  const blocks: W7Block[] = [
    { kind: 'heading', text: 'Nothing has arrived yet' },
    {
      // red = broken. It IS broken: a tag that never sent is not a quiet site,
      // and this is the whole point of the message.
      kind: 'finding',
      tone: 'broken',
      headline: INSTALL_NEVER,
      detail: [INSTALL_NEVER_DETAIL],
    },
    {
      kind: 'lead',
      text:
        `You set this workspace up on ${dayLabel(input.installedDate)}, and since then we have ` +
        `had nothing from ${siteWord(input.siteUrl)}. That almost always means the code ` +
        'never reached the published site.',
    },
    { kind: 'button', label: 'Fix the install', href: input.installUrl },
    {
      kind: 'note',
      text:
        'The one check you can do yourself: open your site, view the page source, and search it ' +
        'for data-workspace-key. If it is not there, the code is on a draft or a preview rather ' +
        'than on the page people actually land on.',
    },
    {
      kind: 'note',
      text:
        'If it is there and still nothing arrives, open Install — it names the specific failure ' +
        'and what to do about it, rather than guessing.',
    },
  ];

  return renderW7Email({
    subject: NOTHING_ARRIVED_EMAIL_SUBJECT,
    site: input.workspaceName,
    palette: W7_LIGHT,
    blocks,
    footerNote: memberFooter(input.workspaceName),
    unsubscribeUrl: input.unsubscribeUrl,
  });
}
