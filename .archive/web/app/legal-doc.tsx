import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { LEGAL_DOCS, readLegalDoc, type LegalSlug } from '../lib/legal';
import './legal.css';

/**
 * The legal pages' renderer.
 *
 * NO MARKDOWN DEPENDENCY, deliberately. This app has six runtime dependencies
 * and these three documents use a closed subset of markdown — headings,
 * paragraphs, bullet lists, tables, blockquotes, rules, and inline
 * bold/italic/link. Verified against the files: no ordered lists, no nested
 * lists, no code spans, no raw HTML. Pulling remark/unified in for that would
 * add more transitive packages than the whole app currently has.
 *
 * It renders to REACT NODES, never to an HTML string, so there is no
 * `dangerouslySetInnerHTML` and no escaping question to get wrong — even
 * though the input is our own committed prose.
 */

const INLINE = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\)/g;

/** Bold, italic and links. A link target that is not http(s)/mailto renders as
 *  plain text — these documents contain no others, and `javascript:` should
 *  never become an anchor because someone pasted one into a policy. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={key++}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<em key={key++}>{m[2]}</em>);
    else if (/^(https?:|mailto:)/i.test(m[4]!)) {
      out.push(
        <a key={key++} href={m[4]}>
          {m[3]}
        </a>,
      );
    } else out.push(m[3]!);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const CELLS = (row: string): string[] =>
  row
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

function render(markdown: string): ReactNode[] {
  const lines = markdown.split('\n');
  const out: ReactNode[] = [];
  let key = 0;
  let i = 0;

  /** Consume every consecutive line matching `test`, returning them. */
  const take = (test: (l: string) => boolean): string[] => {
    const block: string[] = [];
    while (i < lines.length && test(lines[i]!)) block.push(lines[i++]!);
    return block;
  };

  while (i < lines.length) {
    const line = lines[i]!;

    if (!line.trim()) {
      i++;
      continue;
    }

    if (/^-{3,}\s*$/.test(line)) {
      out.push(<hr key={key++} />);
      i++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const Tag = `h${heading[1]!.length}` as 'h1' | 'h2' | 'h3' | 'h4';
      out.push(<Tag key={key++}>{inline(heading[2]!)}</Tag>);
      i++;
      continue;
    }

    if (line.startsWith('|')) {
      const rows = take((l) => l.startsWith('|')).filter((r) => !/^\|[\s|:-]+\|$/.test(r));
      const [head, ...body] = rows;
      out.push(
        <table key={key++}>
          <thead>
            <tr>
              {CELLS(head!).map((c, n) => (
                <th key={n}>{inline(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, n) => (
              <tr key={n}>
                {CELLS(r).map((c, m) => (
                  <td key={m}>{inline(c)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    if (line.startsWith('> ')) {
      const quote = take((l) => l.startsWith('> ')).map((l) => l.slice(2));
      out.push(<blockquote key={key++}>{inline(quote.join(' '))}</blockquote>);
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items = take((l) => /^[-*]\s+/.test(l)).map((l) => l.replace(/^[-*]\s+/, ''));
      out.push(
        <ul key={key++}>
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // A paragraph runs to the next blank line or block opener.
    const para = take((l) => Boolean(l.trim()) && !/^([-*]\s|>\s|#{1,4}\s|\|)/.test(l));
    out.push(<p key={key++}>{inline(para.join(' '))}</p>);
  }

  return out;
}

export function LegalDoc({ slug }: { slug: LegalSlug }) {
  const markdown = readLegalDoc(slug);
  // Still a draft: 404 rather than publish a policy that names no entity.
  if (markdown === null) notFound();
  return (
    <main className="cvl-legal">
      <article>{render(markdown)}</article>
    </main>
  );
}

export const LEGAL_TITLES = LEGAL_DOCS;
