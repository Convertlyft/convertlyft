/**
 * BUNDLE B — the paragraph you hand to the tool that built your site.
 *
 * `docs/DESIGN.md` §14a calls this the highest value per point on the whole
 * board, for two points, and the reason is the persona: they built the site by
 * chatting with an AI tool, and **that tool is still open in another tab**.
 * Every other install path asks them to go and find a file. This one asks them
 * to paste a paragraph into a conversation they are already having.
 *
 * WHAT MAKES IT WORK RATHER THAN JUST EXIST, and every line below is one of
 * these:
 *   - It carries the real snippet, with the real key, already filled in. A
 *     prompt containing `YOUR_KEY_HERE` gets pasted with `YOUR_KEY_HERE` in it.
 *   - It names the file the agent should look for on THIS stack, because a
 *     coding agent given a place goes there and one given a description
 *     searches, and searching is where it invents a file.
 *   - It states the negative constraints. An agent asked to "add analytics"
 *     will cheerfully refactor the layout; this one is told, in words, that the
 *     only acceptable diff is the line.
 *   - It asks the agent to report the file and line back. That is the owner's
 *     receipt, and it is the thing they paste to us if it did not work.
 *   - It says what to do when there is no single head (owner, 2026-11-13). The
 *     first wording said "add exactly one line" and "do not create a head", and
 *     fresh AIs given it STOPPED on the two commonest shapes: a Next.js root
 *     layout (create-next-app writes none) and plain HTML pages with a head
 *     each. 1 of 6 runs complete; this wording 4 of 4 (lane log, 13 Nov 2026).
 *   - It asks how to publish. The tag counts only once the live site has it.
 *
 * WHAT IT NEVER SAYS. No claim about what Convertlyft will find, no promise
 * about rankings or conversion, and no instruction that touches price, stock,
 * legal text or checkout. It is an install instruction and nothing else.
 */

import { installSnippet, type FunnelTemplate } from './snippet.ts';

/** Where the line goes, per stack, in the words a coding agent acts on. */
const PLACEMENT: Readonly<Record<string, string>> = {
  nextjs:
    'Where it goes: this is a Next.js app. In the root layout, `app/layout.tsx`, the line goes inside `<head>`. If the root layout has no `<head>` element yet, add `<head>` and `</head>` directly inside `<html>`, before `<body>`, holding only this line; Next.js keeps its own title and description tags. On the Pages Router it goes inside `<Head>` in `pages/_document.tsx` instead.',
  react:
    'This is a React app. Put it in the single HTML shell the bundler serves — usually `index.html` or `public/index.html` — inside `<head>`.',
  shopify:
    'This is a Shopify theme. Put it in `layout/theme.liquid`, on the line immediately before `</head>`.',
  wordpress:
    'This is a WordPress site. Put it in the active theme’s `header.php`, immediately before `</head>` — or register it with `wp_enqueue_script` in `functions.php` if the theme is one you should not edit directly.',
  webflow: 'This is a Webflow site. It belongs in Site settings → Custom code → Head code.',
  wix: 'This is a Wix site. It belongs in Settings → Custom Code, loaded on all pages, in the Head.',
  squarespace:
    'This is a Squarespace site. It belongs in Pages → Custom Code → Code Injection (on version 7.0: Website Tools → Code Injection), in the Header box.',
  framer: 'This is a Framer site. It belongs in Project Settings → Custom Code → Add Script, placed in the `<head>`, on all pages.',
};

const UNKNOWN_PLACEMENT =
  'Where it goes: inside the `<head>` that every page shares — a layout, a template, a shell. If some pages have a `<head>` of their own (plain HTML files, or a page that does not use the shared layout), add the same line to each of those too, just before `</head>`.';

/** The one thing the agent may add. Next.js may also need the head the line sits in (PLACEMENT.nextjs says where). */
const ONLY_THE_LINE = 'The line is the only thing you add, once per `<head>`.';
const ONLY_THE_LINE_NEXTJS = 'The line is the only thing you add (and the `<head>` pair around it, only where I said so).';

export interface PromptInput {
  readonly publicKey: string;
  readonly template: FunnelTemplate | null;
  /** The detected stack id, when there is one. */
  readonly stackId: string | null;
  readonly siteUrl: string | null;
}

/**
 * One paragraph, ready to paste. Written in the FIRST PERSON of the site's
 * owner, because that is who is pasting it into their tool.
 */
export function aiBuilderPrompt(input: PromptInput): string {
  const placement =
    input.stackId !== null && PLACEMENT[input.stackId] !== undefined
      ? PLACEMENT[input.stackId]
      : UNKNOWN_PLACEMENT;
  const site = input.siteUrl === null || input.siteUrl === '' ? 'my site' : input.siteUrl;

  return [
    `Please add one analytics tag to ${site} so that it loads on every page, and change nothing else.`,
    '',
    'The exact line, unmodified — the key in it is mine and must be copied character for character:',
    '',
    installSnippet(input.publicKey, input.template),
    '',
    placement,
    '',
    'Rules for this change, all of them:',
    `- ${input.stackId === 'nextjs' ? ONLY_THE_LINE_NEXTJS : ONLY_THE_LINE} Do not remove, reorder or reformat any existing line.`,
    '- Do not change any page content, styling, routing, or checkout behaviour.',
    '- Do not install a package, add a dependency, or wrap it in a component.',
    '- Nothing conditional: it has to load on every page, once per page.',
    '- Do not add any other tracking, and do not remove any tracking that is already there.',
    '',
    'When you are done, tell me every file and line number where you put it, paste back the surrounding five lines of each so I can check it, and tell me what I have to do to publish the change, because the tag only counts once the live site carries it. If a page cannot get the line, tell me which one and why.',
  ].join('\n');
}
