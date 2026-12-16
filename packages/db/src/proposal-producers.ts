/**
 * THE THREE THINGS THAT PROPOSE A FIX, and the one queue they all land in.
 *
 * Before this, each did something different with what it found: crawl findings
 * became a list nobody could act on, the repo scan opened draft PRs on its own,
 * and a content draft wrote a markdown file nothing read. Decision 12 makes
 * them one pipeline — finding → proposal → owner approval → applied → ledger —
 * and this module is the front door.
 *
 * EVERYTHING HERE DRAFTS. Nothing goes straight to the owner's inbox: that is
 * `sendForApproval`, and it is a decision somebody makes. A producer that
 * queued directly would be the agent deciding what deserves his attention,
 * which G2-Q31 puts the other way round.
 *
 * THE FIX IDENTITY IS THE LOAD-BEARING PART. Two proposals sharing it ARE the
 * same fix, and `draftProposal` holds one draft per identity — so the weekly
 * cycle running again over an unchanged site replaces last week's draft
 * instead of handing the owner a second copy of it. Every identity below is
 * built from what makes the fix the same fix and nothing else: never a
 * timestamp, never a run id, never a hash of prose a model wrote.
 */

import { draftProposal, type ProposalDriver } from './proposals';

/** One crawl finding, as the copy table and the contract leave it. */
export interface CrawlFindingInput {
  /** The finding id — the crawler's, once S7 lands. */
  id: string;
  /** The copy table's title. Owner-facing; never the id. */
  title: string;
  pageUrl: string;
  howToFix?: string | null;
}

/**
 * One draft per finding per page.
 *
 * NOT ONE PER FINDING TYPE. A theme-level fix is shown once in the room
 * (G1-Q5) and that is a rendering decision; the queue holds the actual unit of
 * work, and "fix the title on /pricing" and "fix the title on /about" are two
 * of them even when the cause is one template.
 */
/**
 * The identity of "this finding, on this page".
 *
 * Exported because the weekly cycle (S20) has to ask whether the owner has
 * already seen one BEFORE drafting it, and a second spelling of this string
 * anywhere would let the cycle and the owner's own press hold two cards for
 * one job with nothing linking them.
 */
export function crawlFixIdentity(pageUrl: string, findingId: string): string {
  return `crawl:${pageUrl}#${findingId}`;
}

export async function draftsFromCrawlFindings(
  db: ProposalDriver,
  workspaceId: string,
  findings: readonly CrawlFindingInput[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const finding of findings) {
    const { id } = await draftProposal(db, {
      workspaceId,
      fixIdentity: crawlFixIdentity(finding.pageUrl, finding.id),
      title: `${finding.title} — ${pathOf(finding.pageUrl)}`,
      detail: {
        source: 'crawl',
        finding_id: finding.id,
        page_url: finding.pageUrl,
        ...(finding.howToFix ? { how_to_fix: finding.howToFix } : {}),
      },
      baseline: null,
      revertPlan: null,
      draftedBy: 'agent',
    });
    ids.push(id);
  }
  return ids;
}

/** One repo-scan finding: a rule that fired on a file. */
export interface RepoScanFindingInput {
  ruleId: string;
  path: string;
  line?: number | null;
  /** Owner-facing. What is wrong, in words. */
  what: string;
}

/**
 * One draft per (rule, file).
 *
 * The line number is recorded but is NOT part of the identity: the same defect
 * moving down a file as it is edited is the same defect, and keying on the
 * line would hand the owner a new card every time somebody added an import.
 *
 * S18 CLOSED THE TRANSITIONAL STATE. The scan used to enqueue here AND open
 * its own pull requests, so one decision existed in two places and was
 * recorded in neither. `runRepoScan` no longer takes a client and cannot write
 * to a repository at all; approving one of these is what opens the draft PR.
 *
 * THE PATCH IS NOT STORED HERE, DELIBERATELY. It is recomputed at approval
 * from the repository as it stands, which is the same rule `openFixPr` states
 * for the `before` it diffs against: a week-old patch applied to a file
 * somebody has since edited is a patch against a file that no longer exists.
 */
export async function draftsFromRepoScan(
  db: ProposalDriver,
  workspaceId: string,
  findings: readonly RepoScanFindingInput[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const finding of findings) {
    const { id } = await draftProposal(db, {
      workspaceId,
      fixIdentity: `repo:${finding.path}#${finding.ruleId}`,
      title: `${finding.what} — ${finding.path}`,
      detail: {
        source: 'repo_scan',
        rule_id: finding.ruleId,
        path: finding.path,
        ...(typeof finding.line === 'number' ? { line: finding.line } : {}),
      },
      baseline: null,
      revertPlan: null,
      draftedBy: 'agent',
    });
    ids.push(id);
  }
  return ids;
}

/** A content draft, as `content_drafts` holds it. */
export interface ContentDraftInput {
  id: string;
  path: string;
  url: string;
  /** block -> the crawl finding that asked for it (S21). Absent on a draft
   *  written before the plan existed, which is what the prose match is for. */
  findingFor?: Record<string, string | null>;
  blocks: {
    title: string | null;
    description: string | null;
    h1: string | null;
    outline?: Array<{ level: number; text: string }>;
    faq?: Array<{ q: string; a: string }>;
    needs?: Array<{ finding: string; change: string }>;
  };
}

/**
 * The words that mean "this block", per block.
 *
 * An explicit set rather than a substring of the block's own key: "rewrite the
 * description under the title" contains `title`, and matching on that made the
 * description's finding claim the title block.
 */
const BLOCK_WORDS: Record<string, readonly string[]> = {
  title: ['title'],
  meta_description: ['meta description', 'description', 'meta'],
  h1: ['h1', 'heading'],
};

/**
 * Which finding a written block answers, from the draft's own `needs`.
 *
 * NULL WHEN NOTHING CLAIMS IT, and that is the whole contract. An earlier
 * version fell back to `needs[0]`, which attached an arbitrary finding to any
 * unmatched block — the review card would then tell the owner this line
 * answers a finding it has nothing to do with, which is worse than telling him
 * nothing.
 */
function findingFor(draft: ContentDraftInput, block: string): string | null {
  // THE CRAWL'S OWN ANSWER FIRST (S21). `blockPlan` already knows which
  // finding asked for this block, from the crawler's issue ids. The prose
  // match below is a guess over the MODEL'S words — it reads the NEEDS lines
  // looking for "title" or "description" — and a guess should never be
  // preferred to the fact when both are present.
  //
  // TWO VOCABULARIES MEET HERE. The draft spine's blocks are `title`,
  // `description`, `h1`; this queue's kinds are `title`, `meta_description`,
  // `h1`. Translating at the boundary keeps each side speaking its own
  // words — and the mismatch silently fell through to the prose guess until
  // a test asked which of the two had actually answered.
  const PLAN_KEY: Record<string, string> = { meta_description: 'description' };
  const planned = draft.findingFor?.[PLAN_KEY[block] ?? block];
  if (typeof planned === 'string' && planned !== '') return planned;

  const words = BLOCK_WORDS[block] ?? [];
  const hit = (draft.blocks.needs ?? []).find((n) => {
    const change = n.change.toLowerCase();
    return words.some((w) => change.includes(w));
  });
  return hit?.finding ?? null;
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return url;
  }
}

/**
 * One proposal per page, carrying one copy-ready block per written field.
 *
 * Returns null when the draft withheld everything. A proposal with no blocks
 * is a fix with nothing in it, and offering the owner an empty card to approve
 * is worse than saying nothing — the withheld lines and their reasons belong
 * in the review (S22), not in the queue.
 */
export async function draftsFromContentDraft(
  db: ProposalDriver,
  workspaceId: string,
  draft: ContentDraftInput,
): Promise<string | null> {
  const blocks: Array<{ kind: string; pageUrl: string; content: string; findingId: string | null }> = [];
  const add = (kind: string, content: string | null) => {
    if (content && content.trim() !== '') {
      blocks.push({ kind, pageUrl: draft.url, content, findingId: findingFor(draft, kind) });
    }
  };
  add('title', draft.blocks.title);
  add('meta_description', draft.blocks.description);
  add('h1', draft.blocks.h1);
  if (blocks.length === 0) return null;

  const { id } = await draftProposal(db, {
    workspaceId,
    // The PAGE, not the draft row: re-running "Write the fix" on one page
    // replaces the older suggestion rather than queueing a second one.
    fixIdentity: `content:${draft.url}`,
    title: `New copy for ${draft.path}`,
    detail: { source: 'content', draft_id: draft.id, page_url: draft.url, path: draft.path },
    baseline: null,
    revertPlan: null,
    draftedBy: 'owner',
    blocks,
  });
  return id;
}
