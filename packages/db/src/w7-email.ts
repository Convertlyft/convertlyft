/**
 * The W7 email shell — one skeleton, two palettes, one plain-text derivation,
 * shared by every template in DESIGN.md §10a.
 *
 * WHY A SHELL RATHER THAN TEN HAND-WRITTEN TEMPLATES. Phase 2 wrote the
 * verification mail's table skeleton by hand, which was right for one file and
 * would be wrong for ten: the same nested tables, the same colour literals and
 * the same escaping copied ten times is ten places for the palette to drift
 * and — worse — ten places for the plain-text alternative to stop matching the
 * HTML. Here the TEXT AND THE HTML COME FROM THE SAME BLOCK LIST, so they
 * cannot disagree about what a message says or the order it says it in.
 *
 * ---- Why the markup looks like 2004 -----------------------------------------
 *
 * Identical reasoning to `verify-email-template.ts`, restated because this is
 * now the file that enforces it for everybody:
 *
 * - Every rule is inlined on the element it applies to. There is no <style>
 *   block to be stripped and no class to fail to resolve.
 * - **NO CSS VARIABLE.** `var(--w7-ink)` renders as nothing in a mail client,
 *   which is why `.claude/rules/voice.md` requires literals here and variables
 *   in the product UI. That split is one of MECHANISM, not design.
 * - Nested tables, not flex or grid — Outlook's Word engine supports neither.
 * - No images: nothing depends on remote content being unblocked. The wordmark
 *   is live text, so it survives an image-blocking client at full contrast.
 *   (The digest's old inline-SVG lockup did not: Gmail strips <svg> outright,
 *   so the brand mark was already invisible for most of its readers.)
 * - No JavaScript and no `:hover`, because neither exists in mail.
 *
 * ---- TWO PALETTES, AND WHY THIS FAMILY HAS TWO ------------------------------
 *
 * An email has no tokens and no toggle, so each message must pick a scheme at
 * render time. This family picks differently for two classes, and BOTH sides
 * are owner decisions rather than taste:
 *
 * - **LIGHT (`W7_LIGHT`)** for every one-off notice — verification, welcome,
 *   the tag is sending, nothing has arrived, a single urgent finding, the audit,
 *   credits, an invite, a password reset. It is W7's own `:root` (dark is the
 *   opt-in `[data-theme="dark"]`), it is what the verification mail already
 *   delivered in Phase 2, and it is the same call the owner made for the
 *   lifecycle mails on 2026-08-23 (`scripts/mautic-journeys.ts:58-71`).
 *
 * - **DARK (`W7_EMAIL_DARK`)** — NO LONGER USED BY ANY TEMPLATE. The daily
 *   briefing moved to light on 2026-08-27 (owner: "all go to light"),
 *   superseding the 2026-08-14 call. It is kept, tested and measured because
 *   the amber trap below is the reason it exists, and a future dark surface
 *   must inherit that rather than re-derive it. It was pinned dark by
 *   an owner decision of 2026-08-14 recorded in
 *   `.archive/web/tests/78-digest-email-brand.test.ts`: *"Dark is the brand look
 *   everywhere a person sees it, and an inbox is such a place."* That decision
 *   has never been revoked, and re-skinning the briefing to W7 is a change of
 *   BRAND, not a licence to reverse a scheme the owner chose. So the briefing
 *   moves from the retired dark ramp onto W7's dark tokens and stays dark.
 *
 * ---- The amber, and the trap the brief warns about --------------------------
 *
 * `.claude/rules/voice.md` pins TWO ambers and scopes each. In email:
 *
 *   **light ground → `#7a5d06`** (`--w7-amber-ink`, the CVL-317 tier)
 *   **dark ground → `#e8a33d`** (the documented dark ramp)
 *   **never `#f4c025` / `hsl(45,90%,55%)`**, which is the product-UI dark value.
 *
 * That last clause is the live trap, and it is why `W7_EMAIL_DARK` is not just
 * a copy of `w7.css`'s `[data-theme="dark"]`: w7.css's dark `--w7-amber-ink`
 * IS `#f4c025`, so porting the dark tokens wholesale would inline exactly the
 * value email is forbidden to carry. Measured, all four cases:
 *
 *   #7a5d06 on #ffffff (light card)  = 6.18:1   ✓ lawful light
 *   #e8a33d on #ffffff (light card)  = 2.16:1   ✗ unreadable on paper
 *   #e8a33d on #1a2027 (dark card)   = 7.61:1   ✓ lawful dark
 *   #f4c025 on #1a2027 (dark card)   = 9.70:1   — legible, and still forbidden
 *
 * The last line matters: `#f4c025` is refused on GROUNDS OF LAW, not of
 * contrast. Every one of those numbers is recomputed by
 * `packages/db/tests/email-safety.test.ts` rather than trusted from this
 * comment. `--w7-amber-fill` `#f59e0b` is a large graphic fill only and appears
 * in no email at all.
 */
import { withSite } from './site-label';

/** Ink and wash for one of the three things a colour is allowed to mean. */
export interface W7ToneColours {
  ink: string;
  wash: string;
}

/**
 * Everything a rendered email may paint with. There is no fourth colour and no
 * decorative use: green = win · amber = a leak or a human gate · red = broken
 * (`.claude/rules/voice.md`).
 */
export interface W7EmailPalette {
  name: 'light' | 'dark';
  paper: string;
  card: string;
  ink: string;
  /** muted ink */
  ink2: string;
  /** faint ink */
  ink3: string;
  /** the hairline: ink at 22%, pre-composited over the card */
  rule: string;
  /** the same hairline pre-composited over the paper */
  ruleOnPaper: string;
  /** the ink brush the one primary press is painted with, and its label */
  buttonBg: string;
  buttonInk: string;
  /** a secondary link — the win green, because a link is an offer, not a state */
  link: string;
  lift: W7ToneColours;
  leak: W7ToneColours;
  broken: W7ToneColours;
}

/**
 * Light — the live site's daylight tokens (`Home Page/site/site.css`), since
 * the warm W7 paper was archived with the 2026-08-30 homepage. Every value is
 * site.css's HSL converted to hex, except `rule*`,
 * which is the pre-composited `color-mix(in srgb, ink 22%, transparent)` —
 * color-mix does not exist in mail. The arithmetic is re-derived in the test.
 */
export const W7_LIGHT: W7EmailPalette = {
  name: 'light',
  paper: '#f5f6fa',
  card: '#ffffff',
  ink: '#121721',
  ink2: '#515867',
  ink3: '#6a7181',
  rule: '#cbccce',
  ruleOnPaper: '#c3c5ca',
  // site.css .btn.brand — the one blue press
  buttonBg: '#026bd4',
  buttonInk: '#ffffff',
  link: '#0257ac',
  lift: { ink: '#1f7a1f', wash: '#e5f5e5' },
  leak: { ink: '#7a5d06', wash: '#fef4d7' },
  broken: { ink: '#910808', wash: '#fce8e8' },
};

/**
 * W7 dark, AS EMAIL MAY CARRY IT.
 *
 * Grounds and inks are `w7.css`'s `[data-theme="dark"]` (paper #101419, card
 * #1a2027, ink #eae4d6, muted #c0b9a9, faint #a09a8b, green #55b374, red
 * #f2837c). The ONE deliberate divergence is amber: w7.css's dark
 * `--w7-amber-ink` is `#f4c025`, which DESIGN.md §10a and `.claude/rules/
 * voice.md` forbid in email, so the documented dark-ramp `#e8a33d` is inlined
 * instead. That is the whole of the difference, and it is recorded here so the
 * next reader does not "fix" it back.
 */
export const W7_EMAIL_DARK: W7EmailPalette = {
  name: 'dark',
  paper: '#101419',
  card: '#1a2027',
  ink: '#eae4d6',
  ink2: '#c0b9a9',
  ink3: '#a09a8b',
  rule: '#484b4e',
  ruleOnPaper: '#404243',
  // In the dark scheme the paper shows through as ink, so the ink brush is the
  // light value and its label is the ground.
  buttonBg: '#eae4d6',
  buttonInk: '#101419',
  link: '#55b374',
  lift: { ink: '#55b374', wash: '#1e2f25' },
  leak: { ink: '#e8a33d', wash: '#332b16' },
  broken: { ink: '#f2837c', wash: '#3a211f' },
};

export const W7_FONT_UI = "'Schibsted Grotesk', 'Segoe UI', Helvetica, Arial, sans-serif";
export const W7_FONT_MONO = "'JetBrains Mono', Consolas, 'Courier New', monospace";

/**
 * The brand mark (the arc and green tick of `Home Page/site/favicon.svg`) as the
 * site's 180px PNG — mail clients drop SVG. Shown at 28px, so it stays sharp on
 * a 3× screen. `alt=""` because the text wordmark sits beside it: an inbox that
 * blocks images still shows "convertlyft", and a screen reader does not say it twice.
 */
export const LOGO_URL = 'https://convertlyft.example/assets/apple-touch-icon.png';

/** green = win · amber = a leak or a human gate · red = broken. There is no fourth. */
export type W7Tone = 'lift' | 'leak' | 'broken';

export function toneColours(palette: W7EmailPalette, tone: W7Tone): W7ToneColours {
  return palette[tone];
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Escape for an HTML attribute or a text node. Applied to EVERY interpolated
 *  value, including our own URLs — they are built from tokens and an origin
 *  read out of the environment, so they are escaped rather than trusted. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The chrome: `<html>`, the paper ground, the 600px column, the live-text
 * wordmark, the card, and the footer line. Callers supply the `<tr>`s that go
 * inside the card, so a message with an unusual body (the daily briefing, whose
 * rows are its own) shares the skeleton without being forced through the block
 * model.
 */
export interface W7ShellInput {
  subject: string;
  palette: W7EmailPalette;
  /** `<tr>` rows for the inner table. Escaped by whoever built them. */
  innerRows: string;
  /** Why this message arrived. Plain text; escaped here. */
  footerNote: string;
  /** One-click unsubscribe, or `null` on a SECURITY path only. */
  unsubscribeUrl: string | null;
  unsubscribeLabel: string;
  /** The inbox preview line, shown beside the subject in the message list.
   *  Without it a client previews the first body text: the wordmark, then the
   *  heading, which repeats the subject. Plain text; escaped here. */
  preheader: string;
}

export function w7Shell(input: W7ShellInput): string {
  const p = input.palette;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${p.name}">
<meta name="supported-color-schemes" content="${p.name}">
<title>${escapeHtml(input.subject)}</title>
</head>
<body style="margin:0; padding:0; background-color:${p.paper}; color:${p.ink}; font-family:${W7_FONT_UI}; -webkit-text-size-adjust:100%;">
<div style="display:none; max-height:0; overflow:hidden; mso-hide:all; opacity:0;">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${p.paper}" style="background-color:${p.paper}; width:100%; border-collapse:collapse;">
<tr>
<td align="center" style="padding:32px 16px;">

<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="width:100%; max-width:600px; border-collapse:collapse;">
<tr>
<td style="padding:0 0 20px 0; font-family:${W7_FONT_UI}; font-size:20px; font-weight:700; letter-spacing:-0.02em; color:${p.ink};">
<img src="${LOGO_URL}" width="28" height="28" alt="" style="display:inline-block; width:28px; height:28px; border:0; vertical-align:middle; margin:0 8px 3px 0;">convertlyft
</td>
</tr>
<tr>
<td bgcolor="${p.card}" style="background-color:${p.card}; border:1px solid ${p.rule}; border-radius:6px; padding:40px 32px;">

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse;">
${input.innerRows}
</table>

</td>
</tr>
<tr>
<td style="padding:20px 4px 0 4px; font-family:${W7_FONT_UI}; font-size:13px; line-height:1.6; color:${p.ink2};">
${escapeHtml(input.footerNote)}${
    input.unsubscribeUrl
      ? ` <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${p.ink2};">${escapeHtml(input.unsubscribeLabel)}</a>.`
      : ''
  }
</td>
</tr>
</table>

</td>
</tr>
</table>
</body>
</html>`;
}

/**
 * One message, as an ordered list of blocks.
 *
 * The order here IS the reading order in both renderings, and it is the order a
 * client that strips every `style` and `bgcolor` attribute falls back to. That
 * worst case is what `email-safety.test.ts` checks.
 */
export type W7Block =
  /** The one thing this message is about. One per mail. */
  | { kind: 'heading'; text: string }
  /** Body copy at reading size. */
  | { kind: 'lead'; text: string }
  /** Secondary copy — the limit, the caveat, the "if this was not you". */
  | { kind: 'note'; text: string }
  /** The single press. At most one per mail; the law is one primary CTA. */
  | { kind: 'button'; label: string; href: string }
  /** A secondary link, rendered as a link and never as a button. */
  | { kind: 'link'; label: string; href: string }
  /** A key or a snippet. Wraps rather than scrolls — an inbox cannot scroll
   *  inside a block, and content past the edge is the defect, not the scrollbar. */
  | { kind: 'mono'; text: string }
  /** A finding: its sentence carrying its own tone, supporting lines printed
   *  under it rather than parked behind a disclosure an inbox does not have. */
  | { kind: 'finding'; tone: W7Tone; headline: string; detail: string[] }
  /** A labelled fact. Label and value always travel together. */
  | { kind: 'fact'; label: string; value: string }
  /** A linked picture — e.g. a video's poster, since an inbox cannot play
   *  video. Sized so a blocked image keeps its box; the alt text is what a
   *  client that blocks images shows instead. Plain text prints alt + link. */
  | { kind: 'image'; src: string; alt: string; href: string; width: number; height: number }
  | { kind: 'divider' };

export interface W7EmailInput {
  subject: string;
  palette?: W7EmailPalette;
  blocks: W7Block[];
  /** The line under the card saying why this arrived. Every mail has one; it is
   *  what makes an unexpected message explicable. */
  footerNote: string;
  /**
   * One-click unsubscribe (DESIGN.md §10a). `null` is reserved for a SECURITY
   * path — a verification or a password reset — where offering a person a way
   * to switch off the mail that recovers their own account is a support ticket
   * at best and a lost account at worst. Nothing else may pass `null`, and the
   * lanes enforce it: this renders the body link, and the `EmailProvider` that
   * carries notifications requires the same URL for its `List-Unsubscribe`
   * header, so a notification cannot be sent without one.
   */
  unsubscribeUrl: string | null;
  unsubscribeLabel?: string;
  /** Inbox preview line. Defaults to the first lead or note, which is what the
   *  message actually says — never the wordmark or the heading. */
  preheader?: string;
  /** The site this email is about (site-label.ts). Set, the subject starts with it and the first
   *  line says "About <site>" (owner 2026-10-20: an owner of several sites must see which). */
  site?: string;
}

/** Shared with the digest so one product does not offer two different words for
 *  the same switch. */
export const W7_UNSUBSCRIBE_LABEL = 'Stop sending me these emails';

function htmlBlock(block: W7Block, p: W7EmailPalette): string {
  const body = (size: string, colour: string, padding: string) =>
    `font-family:${W7_FONT_UI}; font-size:${size}; line-height:1.6; color:${colour}; padding:${padding};`;

  switch (block.kind) {
    case 'heading':
      return `<tr><td style="font-family:${W7_FONT_UI}; font-size:24px; line-height:1.25; font-weight:700; color:${p.ink}; padding:0 0 16px 0;">${escapeHtml(block.text)}</td></tr>`;
    case 'lead':
      return `<tr><td style="${body('17px', p.ink, '0 0 20px 0')}">${escapeHtml(block.text)}</td></tr>`;
    case 'note':
      return `<tr><td style="${body('15px', p.ink2, '0 0 16px 0')}">${escapeHtml(block.text)}</td></tr>`;
    case 'button':
      // A table around the anchor so the ink brush is a real background in
      // Outlook, where a padded inline-block anchor alone does not paint.
      return (
        `<tr><td style="padding:4px 0 24px 0;">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">` +
        `<tr><td bgcolor="${p.buttonBg}" style="background-color:${p.buttonBg}; border-radius:6px;">` +
        `<a href="${escapeHtml(block.href)}" style="display:inline-block; padding:14px 28px; font-family:${W7_FONT_UI}; font-size:16px; line-height:1.15; font-weight:700; color:${p.buttonInk}; text-decoration:none;">${escapeHtml(block.label)}</a>` +
        `</td></tr></table></td></tr>`
      );
    case 'link':
      return `<tr><td style="padding:0 0 16px 0;"><a href="${escapeHtml(block.href)}" style="font-family:${W7_FONT_UI}; font-size:16px; line-height:1.6; font-weight:600; color:${p.link};">${escapeHtml(block.label)}</a></td></tr>`;
    case 'mono':
      return `<tr><td style="padding:0 0 20px 0;"><div style="font-family:${W7_FONT_MONO}; font-size:13px; line-height:1.7; color:${p.ink}; background-color:${p.paper}; border:1px solid ${p.ruleOnPaper}; border-radius:4px; padding:14px 16px; word-break:break-all;">${escapeHtml(block.text)}</div></td></tr>`;
    case 'finding': {
      const tone = toneColours(p, block.tone);
      // A block body, not `=> \`<div…`: the glossary guard reads an arrow's `>` up to the next `<` as one run of words, and
      // that run took this template's opening quote, so it read the code after it as copy (CVL-371).
      const detail = block.detail
        .map((line) => {
          return `<div style="font-family:${W7_FONT_UI}; font-size:14.5px; line-height:1.6; color:${p.ink2}; padding:6px 0 0 0;">${escapeHtml(line)}</div>`;
        })
        .join('');
      return (
        `<tr><td style="padding:0 0 20px 0;">` +
        `<div style="background-color:${tone.wash}; border-left:4px solid ${tone.ink}; border-radius:4px; padding:16px 18px;">` +
        `<div style="font-family:${W7_FONT_UI}; font-size:17px; line-height:1.5; font-weight:600; color:${tone.ink};">${escapeHtml(block.headline)}</div>` +
        detail +
        `</div></td></tr>`
      );
    }
    case 'fact':
      return `<tr><td style="${body('16px', p.ink, '0 0 12px 0')}"><span style="color:${p.ink2};">${escapeHtml(block.label)}</span> <strong style="color:${p.ink}; font-weight:700;">${escapeHtml(block.value)}</strong></td></tr>`;
    case 'image':
      return (
        `<tr><td style="padding:0 0 24px 0;">` +
        `<a href="${escapeHtml(block.href)}" style="text-decoration:none;">` +
        `<img src="${escapeHtml(block.src)}" width="${block.width}" height="${block.height}" alt="${escapeHtml(block.alt)}" style="display:block; width:100%; max-width:${block.width}px; height:auto; border:1px solid ${p.rule}; border-radius:6px; font-family:${W7_FONT_UI}; font-size:14px; color:${p.ink2};">` +
        `</a></td></tr>`
      );
    case 'divider':
      return `<tr><td style="border-top:1px solid ${p.rule}; font-size:0; line-height:0; padding:0 0 20px 0;">&nbsp;</td></tr>`;
  }
}

function textBlock(block: W7Block): string[] {
  switch (block.kind) {
    case 'heading':
      return [block.text, '='.repeat(Math.min(block.text.length, 60)), ''];
    case 'lead':
    case 'note':
      return [block.text, ''];
    case 'button':
    case 'link':
      return [`${block.label}:`, block.href, ''];
    case 'mono':
      return [block.text, ''];
    case 'finding':
      return [block.headline, ...block.detail.map((line) => `  ${line}`), ''];
    case 'fact':
      return [`${block.label} ${block.value}`, ''];
    case 'image':
      return [`${block.alt}:`, block.href, ''];
    case 'divider':
      return ['---', ''];
  }
}

/** The first line of body copy that is not just the subject again. */
function firstSentence(blocks: W7Block[], subject: string): string | undefined {
  for (const b of blocks) {
    const text = b.kind === 'lead' || b.kind === 'note' ? b.text : b.kind === 'finding' ? b.headline : null;
    if (text && text !== subject) return text;
  }
  return undefined;
}

export function renderW7Email(given: W7EmailInput): RenderedEmail {
  const palette = given.palette ?? W7_LIGHT;
  const label = given.unsubscribeLabel ?? W7_UNSUBSCRIBE_LABEL;
  // The preview line is what the message says, worked out before the "About" line goes on top.
  const preheader = given.preheader ?? firstSentence(given.blocks, given.subject) ?? given.subject;
  const input: W7EmailInput = given.site
    ? { ...given, subject: withSite(given.site, given.subject), blocks: [{ kind: 'note', text: `About ${given.site}` }, ...given.blocks] }
    : given;

  return {
    subject: input.subject,
    html: w7Shell({
      subject: input.subject,
      palette,
      innerRows: input.blocks.map((b) => htmlBlock(b, palette)).join('\n'),
      footerNote: input.footerNote,
      unsubscribeUrl: input.unsubscribeUrl,
      unsubscribeLabel: label,
      preheader,
    }),
    text: [
      'convertlyft',
      '',
      ...input.blocks.flatMap(textBlock),
      input.footerNote,
      ...(input.unsubscribeUrl ? [`${label}: ${input.unsubscribeUrl}`] : []),
    ].join('\n'),
  };
}
