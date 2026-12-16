import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The public legal documents, and the one rule that decides whether a
 * document is allowed to be public at all.
 *
 * The markdown lives in `apps/web/legal` rather than at the repo root
 * DELIBERATELY: the Vercel project's Root Directory is `apps/web`, so a file
 * outside it is never uploaded and a page reading one would 500 in production
 * while passing locally.
 *
 * Read at BUILD time — every page that calls this is `force-static`, so the
 * file has to exist when `next build` runs and never at request time.
 */

export const LEGAL_DOCS = {
  privacy: { file: 'PRIVACY_POLICY.md', title: 'Privacy Policy' },
  terms: { file: 'TERMS_OF_SERVICE.md', title: 'Terms of Service' },
  dpa: { file: 'DATA_PROCESSING_AGREEMENT.md', title: 'Data Processing Agreement' },
  // Linked by BOTH the privacy policy and DPA §4.1. A subprocessor list a
  // legal document cites and that answers 404 is worse than not citing one.
  subprocessors: { file: 'SUBPROCESSORS.md', title: 'Subprocessors' },
} as const;

export type LegalSlug = keyof typeof LEGAL_DOCS;

/**
 * A document is a DRAFT while it still carries ANY bracketed placeholder, or
 * the counsel-review banner these files were written with.
 *
 * THE RULE IS "ANY BRACKET", NOT "ANY SHOUTING BRACKET". The first version of
 * this guard matched only ALL-CAPS tokens (`[LEGAL ENTITY NAME]`, `[DATE]`,
 * `[VENUE]`) and would have passed a document still reading "Convertlyft LLC,
 * [address]" or "[Alternative: binding individual arbitration under AAA
 * Commercial Rules]". Measured across the three files: 41 bracketed items, of
 * which only 6 were ALL-CAPS. A guard that catches 6 of 41 is worse than none,
 * because it reads as protection.
 *
 * Markdown links (`[text](url)`) are stripped before the test — they are the
 * one legitimate use of brackets in this prose, and these documents contain no
 * other. If a future edit needs literal square brackets in body text, it has
 * to escape them or this page stays down, which is the correct bias.
 *
 * WHY IT FAILS CLOSED. A published privacy policy naming no legal entity, or
 * quoting a retention period as "[90] days", is worse than no page: it is a
 * public commitment with holes in it, and it is the first thing a procurement
 * reviewer reads. Same rule the landing page already applies to the dogfood
 * section (`app/page.tsx` — both halves present or the claim disappears):
 * unfinished means absent, not half-rendered.
 */
const MARKDOWN_LINK = /\[[^\]]+\]\([^)]+\)/g;
const UNFILLED = /\[[^\]]*\]|DRAFT\s+—\s+for review/;

export function isPublishable(markdown: string): boolean {
  return !UNFILLED.test(markdown.replace(MARKDOWN_LINK, ''));
}

/** The document's markdown, or `null` while it is still a draft. */
export function readLegalDoc(slug: LegalSlug): string | null {
  const markdown = readFileSync(join(process.cwd(), 'legal', LEGAL_DOCS[slug].file), 'utf8');
  return isPublishable(markdown) ? markdown : null;
}
