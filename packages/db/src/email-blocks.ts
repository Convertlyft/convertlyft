import { W7_FONT_UI, W7_LIGHT } from './w7-email';

/**
 * CVL-388 S22: a headed list in the Monday report (top to-dos, errors), each item a sentence and,
 * when it has one, its link. Rendered above the findings by digest-email-render.ts; the content is
 * monday-blocks.ts's.
 */
export interface EmailBlock {
  heading: string;
  items: Array<{ text: string; note?: string | null; link?: { label: string; href: string } | null }>;
  more?: { label: string; href: string } | null;
}

const P = W7_LIGHT;
const LINK = `font-family:${W7_FONT_UI}; color:${P.link}; font-size:15px; line-height:1.6; font-weight:600;`;
const BODY = `font-family:${W7_FONT_UI}; font-size:17px; line-height:1.6; color:${P.ink};`;
const HEAD = `font-family:${W7_FONT_UI}; font-size:17px; line-height:1.5; font-weight:700; color:${P.ink};`;

const esc = (v: string): string =>
  v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const a = (l: { label: string; href: string }) => `<a href="${esc(l.href)}" style="${LINK}">${esc(l.label)}</a>`;

export function blockText(block: EmailBlock): string[] {
  const lines = [block.heading];
  for (const item of block.items) {
    lines.push(`- ${item.text}${item.note ? ` (${item.note})` : ''}`);
    if (item.link) lines.push(`  ${item.link.label}: ${item.link.href}`);
  }
  if (block.more) lines.push(`${block.more.label}: ${block.more.href}`);
  return lines;
}

export function blockHtml(block: EmailBlock): string {
  return (
    `<div style="${HEAD}">${esc(block.heading)}</div>` +
    block.items
      .map(
        (item) =>
          `<div style="${BODY} padding:8px 0 0 0;">${esc(item.text)}` +
          `${item.note ? ` <span style="color:${P.ink2};">· ${esc(item.note)}</span>` : ''}` +
          `${item.link ? `<br>${a(item.link)}` : ''}</div>`,
      )
      .join('') +
    (block.more ? `<div style="padding:10px 0 0 0;">${a(block.more)}</div>` : '')
  );
}
