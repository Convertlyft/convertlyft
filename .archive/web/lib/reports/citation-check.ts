import { type CrawlFetch, PAGE_MAX_BYTES } from '../site-crawl';

/**
 * CVL-98 / SEO S10 seam 3 — the verifier, built as a tool before it is ever an
 * LLM.
 *
 * Models hallucinate 3–13% of the citation URLs they emit, retrieval does not
 * fix it, and deep-research agents were measured worse rather than better. A
 * deterministic post-hoc check cut non-resolving URLs by 6–79× to under 1%. So
 * the first pass is arithmetic and HTTP, not judgement: fetch every URL,
 * assert it answers, and assert the quoted string literally appears on the
 * page it is attributed to.
 *
 * WHY THIS IS NOT A `tools/` SCRIPT. Every script in an operator's tools
 * directory is contractually deterministic — no clock, no network, no
 * environment — and this has to fetch. Splitting it the other way
 * (a script that trusts a fetched blob handed to it) would move the
 * trust boundary somewhere nobody tests. The fetching half lives here beside
 * site-crawl.ts, which already owns the one fetch shape this repo uses.
 *
 * THREE OUTCOMES, AND THE THIRD IS THE ONE THAT MATTERS.
 *
 *   `verified` — the page answers and the quote is on it.
 *
 *   `unresolved` / `quote_missing` — the page does not answer, or answers
 *   without the quote. Both block publication: a citation that does not
 *   support its claim is worse than no citation, because it looks checked.
 *
 *   `unreachable` — we could not read the address. This is NOT the same as a
 *   fabricated URL and is never reported as one. A site that times out, blocks
 *   our agent, or sits behind a login is a limit on us, not a defect in the
 *   draft. It blocks publication too, but it says why in different words, and
 *   it is the one class a human should look at rather than the drafter.
 *
 * ONLY UNSETTLED SPANS GO TO THE CRITIC. Everything this module settles
 * mechanically never reaches a model, which is the entire cost argument: the
 * LLM critic is a localiser for the residue, not a reviewer of the whole
 * draft.
 */

/** A claim in the draft and the source it hangs on. */
export interface Citation {
  /** Where the claim points. */
  url: string;
  /** The exact words the draft says appear there. Optional — see `for_critic`. */
  quote?: string;
  /** The span in the draft this belongs to, so a failure is localisable. */
  claimId: string;
}

export type CitationState = 'verified' | 'unresolved' | 'quote_missing' | 'unreachable';

export interface CitationVerdict {
  claimId: string;
  url: string;
  state: CitationState;
  /** The HTTP status, when there was one. */
  status?: number;
  /** Plain-language reason, written for the person who has to act on it. */
  reason: string;
}

export interface CitationReport {
  publication_blocked: boolean;
  checked: number;
  fetched: number;
  verdicts: CitationVerdict[];
  /** Citations no mechanical check can settle — the only ones a critic sees. */
  for_critic: Citation[];
  limits: string[];
}

export interface CitationDeps {
  fetch: CrawlFetch;
}

/** A page far larger than this is not a citation source we can check honestly. */
const MAX_BYTES = PAGE_MAX_BYTES;

/** Our own ceiling on a single run, so one draft cannot fetch a thousand hosts. */
export const MAX_CITATIONS = 100;

const BLOCKING: readonly CitationState[] = ['unresolved', 'quote_missing', 'unreachable'];

/**
 * Text as a reader sees it. Tags out, entities for the four that matter in,
 * whitespace collapsed, and the quote characters normalised — a draft that
 * types a straight apostrophe where the source rendered a curly one is quoting
 * correctly, and failing it would train writers to stop quoting.
 */
export function readableText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseQuote(quote: string): string {
  return readableText(quote).toLowerCase();
}

export async function checkCitations(
  citations: readonly Citation[],
  deps: CitationDeps,
): Promise<CitationReport> {
  const capped = citations.slice(0, MAX_CITATIONS);
  // One fetch per URL however many claims lean on it: a source cited five
  // times is one page, and hammering it five times is rude and slower.
  const pages = new Map<string, { status: number; text: string; error?: string }>();
  const verdicts: CitationVerdict[] = [];
  const forCritic: Citation[] = [];

  for (const citation of capped) {
    if (!pages.has(citation.url)) {
      try {
        const reply = await deps.fetch(citation.url, {});
        const body = reply.body.length > MAX_BYTES ? reply.body.slice(0, MAX_BYTES) : reply.body;
        pages.set(citation.url, { status: reply.status, text: readableText(body).toLowerCase() });
      } catch (error) {
        pages.set(citation.url, {
          status: 0,
          text: '',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const page = pages.get(citation.url)!;

    if (page.error) {
      verdicts.push({
        claimId: citation.claimId,
        url: citation.url,
        state: 'unreachable',
        reason:
          'we could not read this address (' +
          page.error +
          '). That is a limit on us, not proof the source is wrong — a person should open it',
      });
      continue;
    }
    if (page.status < 200 || page.status >= 300) {
      verdicts.push({
        claimId: citation.claimId,
        url: citation.url,
        state: 'unresolved',
        status: page.status,
        reason: `the address answered ${page.status}, so nothing on the other side supports this claim`,
      });
      continue;
    }
    if (citation.quote === undefined || citation.quote.trim() === '') {
      // Nothing to match. The page exists, and whether it says what the draft
      // claims is a judgement — which is exactly what the critic is for.
      forCritic.push(citation);
      verdicts.push({
        claimId: citation.claimId,
        url: citation.url,
        state: 'verified',
        status: page.status,
        reason:
          'the page answers, but no quote was given to check against it, so this is settled ' +
          'only as far as the address',
      });
      continue;
    }
    const quote = normaliseQuote(citation.quote);
    if (page.text.includes(quote)) {
      verdicts.push({
        claimId: citation.claimId,
        url: citation.url,
        state: 'verified',
        status: page.status,
        reason: 'the quoted words appear on the page',
      });
    } else {
      verdicts.push({
        claimId: citation.claimId,
        url: citation.url,
        state: 'quote_missing',
        status: page.status,
        reason:
          'the page answers but the quoted words are not on it. A citation that does not ' +
          'support its claim is worse than none, because it looks checked',
      });
    }
  }

  const blocked = verdicts.some((v) => BLOCKING.includes(v.state));
  const limits = [
    'Matching is literal, after tags are stripped and quote characters normalised. A source ' +
      'that says the same thing in different words reads as missing here, so a failure means ' +
      '"these exact words are not there", never "this claim is false".',
    'Only what could not be settled mechanically is passed to a critic. Everything above with ' +
      'a quote was decided by fetching and string matching, and never by a model.',
    'An address we could not read is reported as unreachable, never as fabricated. A site that ' +
      'times out, blocks our agent or sits behind a login is a limit on us.',
  ];
  if (citations.length > capped.length) {
    limits.push(
      `Only the first ${MAX_CITATIONS} citations were checked; ${citations.length - capped.length} ` +
        'went unchecked and are not represented above.',
    );
  }

  return {
    publication_blocked: blocked,
    checked: capped.length,
    fetched: pages.size,
    verdicts,
    for_critic: forCritic,
    limits,
  };
}
