import { W7_LIGHT, renderW7Email, type RenderedEmail, type W7Block } from './w7-email';

/**
 * The Mautic lifecycle drip, on the same W7 shell as every other Convertlyft
 * email (2026-10-10). Until then `scripts/mautic-journeys.ts` hand-built its own
 * white/green wrapper — a second design system no test looked at. Living here
 * puts the drip under `email-safety.test.ts` with the rest of the family.
 *
 * Mautic stores the HTML and does the sending; `scripts/mautic-journeys.ts
 * --update-html` pushes these bodies. The copy is unchanged from the version
 * the owner published on 2026-08-23.
 */

/** Mautic replaces this with the contact's own unsubscribe link at send time. */
export const MAUTIC_UNSUBSCRIBE_TOKEN = '{unsubscribe_url}';

const APP = 'https://convertlyft.example/app';
const MCP_URL = 'https://mcp.convertlyft.example/mcp';
const CLAUDE_GUIDE = 'https://convertlyft.example/developers#claude-ai';

export interface DripEmail {
  /** Mautic's email `name` — the key the script looks rows up by. */
  name: string;
  email: RenderedEmail;
}

function drip(subject: string, heading: string, preheader: string, blocks: W7Block[]): RenderedEmail {
  return renderW7Email({
    subject,
    palette: W7_LIGHT,
    preheader,
    blocks: [{ kind: 'heading', text: heading }, ...blocks],
    footerNote: 'You get this because you have a Convertlyft workspace.',
    unsubscribeUrl: MAUTIC_UNSUBSCRIBE_TOKEN,
  });
}

export const DRIP_EMAILS: DripEmail[] = [
  {
    name: 'CVL onboarding 1 — workspace is live',
    email: drip(
      'Your Convertlyft workspace is live',
      'Your workspace is live',
      'What happens now, and what it cannot do yet.',
      [
        { kind: 'lead', text: 'Here is what happens now, and what it cannot do yet.' },
        {
          kind: 'lead',
          text:
            'Once the tracking snippet is on your site, Convertlyft starts recording visits, ' +
            'errors and page speed. Nothing appears before the first visit arrives — an empty ' +
            'dashboard on day one means the snippet has not been hit yet, not that something broke.',
        },
        {
          kind: 'lead',
          text:
            'Turn on the daily email in Email updates and you get one in the morning about what changed on your ' +
            'site the day before. A day with nothing new sends nothing, so no email means a quiet day.',
        },
        {
          kind: 'note',
          text:
            'We can see what happens on your own pages. We cannot see anything that happens ' +
            'inside your checkout provider, your ad accounts or your inbox until you connect them.',
        },
        { kind: 'button', label: 'Open your dashboard', href: APP },
      ],
    ),
  },
  {
    // Owner request 2026-10-11. Sent one day after joining, from its own
    // campaign (scripts/mautic-journeys.ts), so the published day 0/3/7 drip is
    // not edited. The steps are the ones on /developers#claude-ai.
    name: 'CVL onboarding 1b — connect Claude',
    email: drip(
      'Connect Convertlyft to Claude in 30 seconds',
      'Connect Convertlyft to Claude',
      'Three steps in claude.ai, then ask Claude about your site.',
      [
        {
          kind: 'lead',
          text:
            'Add Convertlyft as a connector in Claude and you can ask about your site in plain ' +
            'words. Three steps in claude.ai:',
        },
        { kind: 'lead', text: '1. Open Customize → Connectors, press + Add, then Add custom connector.' },
        { kind: 'lead', text: '2. Name it Convertlyft, paste this address and press Continue:' },
        { kind: 'mono', text: MCP_URL },
        {
          kind: 'lead',
          text:
            '3. Press Add. When Claude first needs your data, your browser opens Convertlyft: ' +
            'sign in, pick the site, press Allow.',
        },
        {
          kind: 'image',
          src: 'https://convertlyft.example/assets/claude-connector-poster.jpg',
          alt: 'Watch the 15-second clip of these steps',
          href: CLAUDE_GUIDE,
          width: 534,
          height: 284,
        },
        {
          kind: 'note',
          text:
            'On the Free plan Claude allows one custom connector. Every app you connect is listed ' +
            'under AI apps in Convertlyft, where you can cut it off.',
        },
        { kind: 'button', label: 'See the steps', href: CLAUDE_GUIDE },
      ],
    ),
  },
  {
    name: 'CVL onboarding 2 — how to read the briefing',
    email: drip(
      'How to read your Monday report',
      'How the Monday report is built',
      'Every line compares one number against your own trailing normal.',
      [
        {
          kind: 'lead',
          text:
            'Every Monday at 07:30 in your site’s time zone, the Monday report says what to do first and ' +
            'what the week showed. Until your first one, Settings › Email updates keeps each day as it is read.',
        },
        {
          kind: 'lead',
          text:
            'Every line compares one number against its own trailing normal for your site — not ' +
            'against an industry average, and not against anyone else. That is why a quiet week ' +
            'produces short emails: there is nothing to compare against yet.',
        },
        {
          kind: 'lead',
          text:
            'Each to-do names one next step and links to the one screen that can answer it. ' +
            'If a line cannot tell you what to do about it, that is a bug in the line and we ' +
            'want to hear about it — reply to this email.',
        },
        { kind: 'button', label: 'Open your dashboard', href: APP },
      ],
    ),
  },
  {
    name: 'CVL onboarding 3 — what we cannot see yet',
    email: drip(
      'What Convertlyft cannot see yet',
      'What we can and cannot see',
      'The honest boundary of what your workspace can answer today.',
      [
        {
          kind: 'lead',
          text:
            'A week in, this is the honest boundary of what your workspace can answer — and the ' +
            'part you control.',
        },
        {
          kind: 'lead',
          text:
            'Right now we read your own pages: visits, the path people take through them, errors ' +
            'they hit, and how fast pages load on their real devices.',
        },
        {
          kind: 'lead',
          text:
            'We cannot tell you which ad brought someone, or what happened after they left for a ' +
            'payment provider, until those accounts are connected. Until then any answer about ' +
            'them would be a guess, so the product says it cannot measure it rather than ' +
            'estimating.',
        },
        { kind: 'button', label: 'Connect a channel', href: `${APP}/channels` },
      ],
    ),
  },
  {
    name: 'CVL re-engagement — site has gone quiet',
    email: drip(
      'We have not heard from your site in two weeks',
      'Your site has gone quiet',
      'No events for fourteen days — usually the snippet, not the traffic.',
      [
        {
          kind: 'lead',
          text:
            'Your workspace has recorded no events for fourteen days. That usually means the ' +
            'tracking snippet is no longer running, not that nobody visited.',
        },
        {
          kind: 'lead',
          text:
            'The common causes are a redeploy that dropped the snippet, a tag manager change, or ' +
            'a consent banner blocking it before it loads.',
        },
        {
          kind: 'note',
          text:
            'If you took the snippet off deliberately, you can ignore this — nothing is broken ' +
            'on our side and your stored history is untouched.',
        },
        { kind: 'button', label: 'Check your snippet', href: `${APP}/settings` },
      ],
    ),
  },
];
