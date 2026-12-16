/**
 * THE CONTENT LANE — copy for one crawled page, written over its own words
 * and checked against them before an owner sees it.
 *
 * WHAT IT IS FOR. The SEO content tab (Grow → SEO → SEO content) shows what a
 * page needs — its crawl findings — and hands the owner plug-and-play copy for
 * it: a title tag, a meta description, an H1, an outline, an FAQ, and one line
 * per finding saying what to change and why. Blocks are copied straight onto
 * the site, or pushed as a draft pull request.
 *
 * THE LAW IT INHERITS. This product never invents a number, and copy is where
 * a model most wants to. So the model reads ONLY the page's own words and
 * findings (`contentBrief`), is told it may not add a fact (`contentSpine`),
 * and is then checked (`groundDraft`): a block carrying a numeral the page
 * never said is dropped, a superlative the voice law forbids drops the block,
 * a title over the length Google shows is refused rather than cut. Every drop
 * is recorded with its reason and shown on the tab, so a shorter draft never
 * reads as a whole one.
 *
 * WHY NOT THE CITATION GATE. The gate replaces `{{id}}` references with
 * measured figures and refuses any other numeral. Copy for a page is not a
 * narration over readings: "ready the same day; bring 2 copies" is the page's
 * own sentence, and the only honest check is "did the page say it". That is
 * a grounding check against the page, which is what this file does.
 *
 * ONE MODEL CALL, on the `ask` run class, through the same `narrateAsk` the
 * chat uses. No SDK, no second vendor path. The cost lands on the draft row
 * and joins the same daily ceiling Ask spends against.
 */
import type { PgDriver } from './connections-store.ts';
import { narrateAsk } from './ask-narrate.ts';
import { groundDraft, sourceRefs, type SourceRefs } from './content-checks.ts';
import { readSiteContext, siteContextBrief } from './site-context.ts';
import { crawlPageContent, latestCrawl, type PageIssue } from '../../../packages/db/src/spider-crawl.ts';
import { draftsFromContentDraft } from '../../../packages/db/src/proposal-producers.ts';
import type { EnvMap } from './config.ts';
import { ledger, narrateAskWorstUsd, withPlatformHold } from './ask-ledger.ts';
import { spendBlockReason } from '../../../packages/db/src/operator-budget.ts';
import { asDbDriver } from './ask-tools.ts';
import { allowanceRefusalLine } from '../../../packages/db/src/allowances.ts';
import { recordVendorCall } from '../../web/vendor-calls.mjs';

export interface PageFacts {
  path: string;
  url: string;
  title: string | null;
  description: string | null;
  h1: string | null;
  headings: string[];
  text: string | null;
  words: number | null;
  issues: PageIssue[];
}

export interface DraftBlocks {
  title: string | null;
  /** THE TITLE, AND ITS ALTERNATES (S22). The review shows the owner a
   *  choice; everything downstream still reads `title`, so the first option
   *  IS the title and the rest ride beside it rather than replacing it. */
  titleOptions: string[];
  description: string | null;
  h1: string | null;
  outline: Array<{ level: number; text: string }>;
  faq: Array<{ q: string; a: string }>;
  needs: Array<{ finding: string; change: string }>;
}

export interface Dropped {
  block: 'title' | 'description' | 'h1' | 'outline' | 'faq' | 'needs';
  reason: string;
}

/** Google shows about this much of a title and a description on a desktop
 *  result. Over it, the tail is cut by Google — so a block over it is refused
 *  here, where somebody can rewrite it, rather than cut there. */
export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;

/** The words `.claude/rules/voice.md` forbids, plus the two a copy model
 *  reaches for first. Matched as words, case-insensitively. */
export const BANNED = ['revolutionary', 'ai-powered', 'game-changing', 'seamless', 'seamlessly', 'best', 'leading', '#1', 'guaranteed'];

/**
 * WHICH BLOCKS THIS PAGE EARNS (S21), and which finding asked for each.
 *
 * The lane used to ask for an outline and an FAQ on every page. A page with
 * real copy and a short title needs its title fixed, not a new structure
 * imposed on it — asking for one every time is how a writing lane starts
 * rewriting pages nobody asked it to rewrite. So the outline and the FAQ are
 * earned: a Page brief the owner asked for, or a page the crawl called thin.
 *
 * EVERY BLOCK NAMES ITS FINDING, or names none. A block written with no
 * finding behind it is a rewrite nobody requested, and the row says so rather
 * than borrowing another block's reason.
 */
export interface BlockPlan {
  title: boolean;
  description: boolean;
  h1: boolean;
  outline: boolean;
  faq: boolean;
  /** block -> the finding id that asked for it, or null. */
  findingFor: Record<string, string | null>;
}

/** The findings that ask for a given block, by the crawler's own ids. */
const ASKS_FOR: Record<string, readonly string[]> = {
  title: ['missing-title', 'title-too-short', 'title-too-long', 'title-duplicate', 'duplicate-title'],
  description: ['missing-description', 'missing-meta-description', 'meta-description-too-long',
    'meta-description-too-short', 'duplicate-description'],
  h1: ['missing-h1', 'h1-duplicate', 'multiple-h1'],
};

const THIN = ['thin-content', 'low-content-rate'];

export function blockPlan(page: PageFacts, opts: { brief?: boolean } = {}): BlockPlan {
  const ids = new Set(page.issues.map((i) => i.id));
  const thin = THIN.some((id) => ids.has(id));
  const findingFor: Record<string, string | null> = {};
  for (const [block, asks] of Object.entries(ASKS_FOR)) {
    findingFor[block] = asks.find((id) => ids.has(id)) ?? null;
  }
  return {
    // The three defaults are always written: they are what a result page
    // shows, and a page missing one is missing it whether or not a check
    // fired on this crawl.
    title: true,
    description: true,
    h1: true,
    outline: Boolean(opts.brief) || thin,
    faq: Boolean(opts.brief) || thin,
    findingFor,
  };
}

/**
 * THE TARGET KEYWORD, and where it came from (S21).
 *
 * Search Console's top query first, because it is the one phrase we know
 * people actually typed to reach this page — `measured`. Then the
 * best-ranking tracked search, which is our own reading. Then NONE: a lane
 * that invents a target phrase writes copy aimed at a search nobody has
 * evidence for.
 *
 * The owner's own choice beats both, and the row says the choice was his.
 */
export interface KeywordTarget {
  keyword: string | null;
  /**
   * WHERE THE PHRASE CAME FROM, honestly labelled.
   *
   * `search-console-via-caller` and not `search-console`: the queries are
   * passed in by whoever called this route. Nothing here proves they came
   * from Google, so the label says who handed them over. It becomes
   * `search-console` the day this server reads them itself.
   */
  from: 'owner' | 'search-console-via-caller' | 'tracked' | 'none';
}

export function targetKeyword(input: {
  gscQueries?: Array<{ query?: string; clicks?: number }>;
  tracked?: Array<{ keyword?: string; status?: string; position?: number }>;
  chosen?: string | null;
}): KeywordTarget {
  const chosen = typeof input.chosen === 'string' ? input.chosen.trim() : '';
  if (chosen !== '') return { keyword: chosen, from: 'owner' };

  const top = [...(input.gscQueries ?? [])]
    .filter((row) => typeof row?.query === 'string' && row.query.trim() !== '')
    .sort((a, b) => Number(b?.clicks ?? 0) - Number(a?.clicks ?? 0))[0];
  if (top?.query) return { keyword: top.query.trim(), from: 'search-console-via-caller' };

  const best = [...(input.tracked ?? [])]
    .filter((row) => row?.status === 'ranked' && Number(row?.position) > 0 && row?.keyword)
    .sort((a, b) => Number(a.position) - Number(b.position))[0];
  if (best?.keyword) return { keyword: best.keyword, from: 'tracked' };

  return { keyword: null, from: 'none' };
}

export function contentSpine(opts: { blocks?: BlockPlan; target?: KeywordTarget } = {}): string {
  const blocks = opts.blocks;
  const target = opts.target;
  return [
    'You write SEO copy for ONE page of a website you have never seen, from the page’s own words and',
    'the problems the crawl found on it — nothing else. You rephrase, tighten, order and structure; you',
    'NEVER add a fact. No price, count, date, claim or promise the page did not itself make. No',
    'superlatives: never "best", "leading", "seamless", "revolutionary", "game-changing", "AI-powered".',
    'Plain English. Say "people", not "users". A block that would need a fact the page does not',
    'carry is written WITHOUT that fact, never with an invented one.',
    '',
    'Reply in exactly this shape, and nothing else — no preamble, no markdown fences:',
    '',
    `TITLE: <the title tag — at most ${TITLE_MAX} characters, the primary phrase near the front>`,
    // THREE TO CHOOSE FROM, not one to take or leave. A title is the line an
    // owner is most likely to have an opinion about, and a single suggestion
    // makes the choice "yes or nothing".
    `TITLE 2: <a second title, same limit, a different angle on the same page>`,
    `TITLE 3: <a third>`,
    `DESCRIPTION: <the meta description — at most ${DESCRIPTION_MAX} characters, what the page offers and to whom>`,
    'H1: <one heading, containing the primary phrase>',
    // EARNED, NOT DEFAULT. A page with copy gets its title fixed; it does not
    // get a structure imposed on it because the lane always asks for one.
    ...(blocks && !blocks.outline ? [] : [
      'OUTLINE:',
      '- H2: <section heading>',
      '- H3: <sub-heading under it>',
      '- H2: <section heading>',
    ]),
    ...(blocks && !blocks.faq ? [] : [
      'FAQ:',
      'Q: <a question a person searching would ask>',
      'A: <the answer, in the page’s own facts, one or two sentences>',
    ]),
    'NEEDS:',
    '- <problem title, exactly as given> — <what to change and why, one sentence>',
    '',
    ...(blocks && !blocks.outline ? [] : ['Three to six outline lines.']),
    ...(blocks && !blocks.faq ? [] : ['Two to four FAQ pairs, each answerable from the page.']),
    'One NEEDS line per problem you were given, naming it exactly. If the page has no words at all,',
    'write TITLE, H1 and NEEDS only and leave the other blocks empty.',
    ...(target?.keyword
      ? ['', `The phrase this page is for: "${target.keyword}". Use it where it reads naturally and`,
        'nowhere it does not. Never repeat it to hit a count.']
      : ['', 'No target phrase is known for this page, so write for what the page is about and do not',
        'guess at one.']),
  ].join('\n');
}

export function contentBrief(page: PageFacts): string {
  const issues = page.issues.length
    ? page.issues.map((i) => `- ${i.title} [${i.severity}]${i.fix ? ` — ${i.fix}` : ''}`).join('\n')
    : '- (none raised)';
  return [
    `PAGE: ${page.url}`,
    `path: ${page.path}`,
    `title: ${page.title ?? '(none)'}`,
    `description: ${page.description ?? '(none)'}`,
    `h1: ${page.h1 ?? '(none)'}`,
    `headings: ${page.headings.length ? page.headings.join(' | ') : '(none)'}`,
    `words: ${page.words ?? '(not measured)'}`,
    '',
    'WHAT THE PAGE SAYS (its own text, the only facts you may use):',
    page.text ?? '(no text was read from this page)',
    '',
    'PROBLEMS THE CRAWL FOUND ON THIS PAGE:',
    issues,
  ].join('\n');
}

export type Parsed = { ok: true; blocks: DraftBlocks } | { ok: false; reason: string };

/** Read the six blocks out of the model's text. Tolerant of spacing; strict
 *  about shape — a reply with none of the markers is a refusal, not a draft. */
export function parseDraft(raw: string): Parsed {
  const lines = raw.replace(/\r/g, '').split('\n');
  const blocks: DraftBlocks = { title: null, titleOptions: [], description: null, h1: null, outline: [], faq: [], needs: [] };
  let section: 'outline' | 'faq' | 'needs' | null = null;
  let seen = 0;
  let pendingQ: string | null = null;
  const clean = (s: string) => s.trim().replace(/^["“]|["”]$/g, '').trim();
  for (const line of lines) {
    const t = line.trim();
    if (t === '') continue;
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^TITLE:\s*(.*)$/i))) { blocks.title = clean(m[1]!) || null; section = null; seen++; continue; }
    // `TITLE 2:` / `TITLE 3:` — the alternates, in the order written.
    if ((m = t.match(/^TITLE\s*[23]:\s*(.*)$/i))) {
      const option = clean(m[1]!);
      if (option) blocks.titleOptions.push(option);
      section = null; seen++; continue;
    }
    if ((m = t.match(/^DESCRIPTION:\s*(.*)$/i))) { blocks.description = clean(m[1]!) || null; section = null; seen++; continue; }
    if ((m = t.match(/^H1:\s*(.*)$/i))) { blocks.h1 = clean(m[1]!) || null; section = null; seen++; continue; }
    if (/^OUTLINE:\s*$/i.test(t)) { section = 'outline'; seen++; continue; }
    if (/^FAQ:\s*$/i.test(t)) { section = 'faq'; seen++; continue; }
    if (/^NEEDS:\s*$/i.test(t)) { section = 'needs'; seen++; continue; }
    if (section === 'outline' && (m = t.match(/^[-*]\s*H([23]):\s*(.+)$/i))) {
      blocks.outline.push({ level: Number(m[1]), text: clean(m[2]!) });
      continue;
    }
    if (section === 'faq') {
      if ((m = t.match(/^Q:\s*(.+)$/i))) { pendingQ = clean(m[1]!); continue; }
      if ((m = t.match(/^A:\s*(.+)$/i)) && pendingQ) { blocks.faq.push({ q: pendingQ, a: clean(m[1]!) }); pendingQ = null; continue; }
    }
    if (section === 'needs' && (m = t.match(/^[-*]\s*(.+?)\s+[—-]\s+(.+)$/))) {
      blocks.needs.push({ finding: clean(m[1]!), change: clean(m[2]!) });
      continue;
    }
  }
  if (seen === 0) return { ok: false, reason: 'the model did not answer in the block shape' };
  // THE TITLE IS OPTION ONE. Downstream reads `title`; the review reads the
  // list, and a list that did not contain the title would offer the owner
  // alternates to a line that is not on it.
  if (blocks.title) blocks.titleOptions.unshift(blocks.title);
  return { ok: true, blocks };
}


/** WebPage, and FAQPage when an FAQ survived — from the blocks and the page's
 *  url. Nothing here that is not already in the draft. */
export function jsonLdFor(blocks: DraftBlocks, page: PageFacts): Record<string, unknown> {
  const graph: Array<Record<string, unknown>> = [
    {
      '@type': 'WebPage',
      url: page.url,
      ...(blocks.title ? { name: blocks.title } : {}),
      ...(blocks.description ? { description: blocks.description } : {}),
      ...(page.h1 || blocks.h1 ? { headline: blocks.h1 ?? page.h1 } : {}),
    },
  ];
  // NEVER FAQPage (S21). Google stopped showing FAQ rich results for most
  // sites in 2023, so the markup buys nothing — and marking up an FAQ that is
  // only in a draft is structured data about a page that does not exist yet.
  // The FAQ still reaches the owner as copy to paste; it just makes no claim
  // to a search engine on its own.
  return { '@context': 'https://schema.org', '@graph': graph };
}

export interface DraftRow {
  id: string;
  path: string;
  url: string;
  run_id: string | null;
  blocks: DraftBlocks;
  dropped: Dropped[];
  findings: PageIssue[];
  json_ld: Record<string, unknown> | null;
  /** Every written line with the page sentence it came from (S21). */
  source_refs: SourceRefs | null;
  /** The proposal this draft queued, or null when it withheld everything. */
  proposal_id: string | null;
  /** NULL when the provider did not tell us what the call cost. Never 0 for
   *  unknown: this column sums into the daily ceiling. */
  cost_usd: string | null;
  status: 'draft' | 'pushed' | 'withdrawn';
  pr_url: string | null;
  /** Who asked for it. 'owner' is the default the column carries, because
   *  every draft written before the agent existed was one somebody clicked. */
  drafter: 'owner' | 'agent';
  /** A decision, not a deletion. Null while the draft is still live. */
  dismissed_at: string | null;
  dismiss_reason: string | null;
  created_at: string;
}

// No `model`: which AI model wrote it is internal (owner ruling 2026-10-14); the column stays for the ledger.
const DRAFT_COLUMNS = `id, path, url, run_id, blocks, dropped, findings, json_ld, source_refs, proposal_id, cost_usd::text, status, pr_url,
  drafter, dismiss_reason,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
  to_char(dismissed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as dismissed_at`;

export async function listDrafts(db: PgDriver, ws: string): Promise<DraftRow[]> {
  // EVERY DRAFT, NEWEST FIRST (S23). This was capped at 50 with nothing
  // saying so, and the queue below it offered to write more — a site with a
  // page per product reaches 50 in a fortnight, and the drafts that fell off
  // the end were the oldest, which are exactly the ones still waiting for a
  // decision. The backstop is a runaway guard, not a product limit.
  return db.query<DraftRow>(
    `select ${DRAFT_COLUMNS} from content_drafts where workspace_id = $1 order by created_at desc limit 2000`,
    [ws],
  );
}

export async function readDraft(db: PgDriver, ws: string, id: string): Promise<DraftRow | null> {
  const rows = await db.query<DraftRow>(`select ${DRAFT_COLUMNS} from content_drafts where workspace_id = $1 and id = $2`, [ws, id]);
  return rows[0] ?? null;
}

export type DraftOutcome =
  | { ok: true; draft: DraftRow }
  | { ok: false; status: number; error: string };

/**
 * Read the page from the newest crawl, write the copy, check it, store it.
 * Refuses before any spend when the day is at its ceiling, when the site was
 * never crawled, or when the page was not in the crawl.
 */
export async function draftContent(
  deps: { env: EnvMap; store: PgDriver; fetchImpl: typeof fetch },
  input: {
    ws: string;
    path: string;
    /** A Page brief the owner asked for — it earns the outline and FAQ. */
    brief?: boolean;
    /** The owner's own target phrase, which beats both fallbacks. */
    targetKeyword?: string | null;
    /** Search Console's queries for this site, best first by clicks. */
    gscQueries?: Array<{ query?: string; clicks?: number }>;
    /** The tracked searches, for the second link in the chain. */
    tracked?: Array<{ keyword?: string; status?: string; position?: number }>;
  },
): Promise<DraftOutcome> {
  const key = deps.env.OPENROUTER_API_KEY;
  if (!key) return { ok: false, status: 503, error: 'No model key is configured on this deployment, so nothing can be written.' };
  // Pricing v2: a draft uses one of the month's fix drafts.
  const used = await allowanceRefusalLine(asDbDriver(deps.store), input.ws, 'fix_drafts');
  if (used) return { ok: false, status: 429, error: used };
  const spend = await ledger(deps.store, input.ws);
  if (spend.spent >= spend.cap) {
    return { ok: false, status: 429, error: `This site has reached its daily spending ceiling (${spend.cap}), so nothing was written.` };
  }
  const latest = await latestCrawl(asDbDriver(deps.store), input.ws);
  if (!latest) return { ok: false, status: 409, error: 'This site has never been crawled. Run a crawl on the Site crawl tab first.' };
  // A HALF-FINISHED CRAWL IS NOT A CRAWL TO WRITE AGAINST (S23). It holds
  // half the pages and none of the findings for the rest, so a draft over it
  // answers the problems that happened to be found first and is silent about
  // the ones the crawl had not reached. A failed crawl is worse: whatever it
  // stored is an accident of where it stopped.
  // `posted` is THIS TABLE's word for a crawl still in flight. The crawler's
  // own vocabulary ('running', 'interrupted', 'cancelled') is a different
  // one that the poll maps into these three before they are stored.
  if (latest.status === 'posted') {
    return {
      ok: false,
      status: 409,
      error: 'The crawl of this site is still running. Wait for it to finish — a draft written now would answer only the pages it has reached so far.',
    };
  }
  if (latest.status !== 'done') {
    return {
      ok: false,
      status: 409,
      error: 'The last crawl of this site did not finish, so there is no complete crawl to write against. Run it again from the Site crawl tab.',
    };
  }
  const site = await deps.store.query<{ site_url: string | null }>(`select site_url from workspaces where id = $1`, [input.ws]);
  let url = input.path;
  if (!/^https?:\/\//i.test(url)) {
    const origin = site[0]?.site_url ? new URL(site[0].site_url).origin : '';
    url = `${origin}${input.path.startsWith('/') ? input.path : `/${input.path}`}`;
  }
  let page;
  try {
    page = await crawlPageContent(deps.env, { workspaceId: input.ws, runId: latest.runId, url, fetchImpl: deps.fetchImpl });
  } catch (err) {
    return { ok: false, status: 404, error: `That page was not in the newest crawl: ${(err as Error).message}` };
  }
  const facts: PageFacts = {
    path: input.path,
    url: page.url,
    title: page.title,
    description: page.description,
    h1: page.h1,
    headings: page.headings.map((h) => h.text),
    text: page.text,
    words: page.wordCount,
    issues: page.issues,
  };

  // WHICH BLOCKS THIS PAGE EARNS, and the phrase it is written for.
  const plan = blockPlan(facts, { brief: input.brief === true });
  const target = targetKeyword({
    gscQueries: input.gscQueries ?? [],
    tracked: input.tracked ?? [],
    chosen: input.targetKeyword ?? null,
  });

  let raw = '';
  // CVL-712: the call's worst case is held on the platform day before it runs, and let go once its cost is recorded.
  const ask: Parameters<typeof narrateAsk>[0] = {
    key,
    fetchImpl: deps.fetchImpl,
    // 0265: the call is the charge, recorded whatever happens to the draft
    // below — a truncated or unparseable reply was still paid for.
    onVendorCall: (facts) => recordVendorCall(deps.store, { ...facts, workspaceId: input.ws, feature: 'content-draft' }),
    // ONE SPINE (S21). It used to carry three skill packs — seo,
    // content-agent and copywriting — appended to every call. They are a
    // second voice arguing with this one, and none of them knows the rule
    // that matters here: never add a fact the page did not say.
    spine: contentSpine({ blocks: plan, target }),
    // Wave 3: the owner's site context, as guidance and never as facts (site-context.ts).
    brief: contentBrief(facts) + siteContextBrief(await readSiteContext(deps.store, input.ws)),
    question: `Write the copy for ${facts.path}.`,
    history: [],
  };
  // CVL-712: the call's worst case is held on the platform day before it runs, and let go once its cost is recorded.
  const held = await withPlatformHold(deps.store, input.ws, narrateAskWorstUsd(ask), () => narrateAsk(ask, (text) => { raw += text; }));
  if ('blocked' in held) return { ok: false, status: 402, error: spendBlockReason(held.blocked) };
  const narration = held.value;
  // A TRUNCATED ANSWER IS NOT AN ANSWER (S21). `finish_reason: length` means
  // the model ran out of room: the blocks that arrived look complete — that
  // is what makes it dangerous — and the one being written when the budget
  // ran out is cut mid-sentence. A cut sentence is a different sentence, and
  // one nobody wrote. Nothing is stored and nothing is charged to the owner's
  // ledger for a draft he cannot use.
  if (narration.finishReason === 'length') {
    return {
      ok: false,
      status: 502,
      error: 'The model ran out of room before it finished the blocks, so the copy is cut off. Nothing was stored — try again.',
    };
  }
  const parsed = parseDraft(raw);
  if (!parsed.ok) return { ok: false, status: 502, error: `The model did not write the blocks: ${parsed.reason}.` };
  const { blocks, dropped } = groundDraft(parsed.blocks, facts);
  const jsonLd = jsonLdFor(blocks, facts);
  // EVERY SURVIVING LINE WITH THE PAGE SENTENCE IT CAME FROM, so the review
  // can put the two side by side. Stored rather than recomputed later: the
  // page's text changes, and a ref recomputed against a changed page points
  // at a sentence the line was not written from.
  const refs = sourceRefs(blocks, facts);
  const rows = await deps.store.query<{ id: string }>(
    `insert into content_drafts (workspace_id, path, url, run_id, blocks, dropped, findings, json_ld, source_refs, model, cost_usd)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11)
     returning id`,
    [
      input.ws, facts.path, facts.url, latest.runId,
      JSON.stringify(blocks), JSON.stringify(dropped), JSON.stringify(facts.issues), JSON.stringify(jsonLd),
      JSON.stringify(refs),
      // NULL, NOT 0, WHEN THE PROVIDER DID NOT TELL US (S21, migration 0174).
      // This column sums into the daily ceiling Ask spends against, so a false
      // zero here does not just misreport one row: it understates the day and
      // lets the ceiling be crossed without anyone seeing it. `coalesce(sum())`
      // in ask-store.ts already totals only what it knows.
      'ask', narration.costUsd ?? null,
    ],
  );
  const draft = await readDraft(deps.store, input.ws, rows[0]!.id);
  if (!draft) return { ok: false, status: 500, error: 'The draft was written and could not be read back.' };

  // S17 — THE DRAFT ALSO BECOMES A PROPOSAL, in the one queue.
  //
  // Before this, a content draft wrote a `content/<slug>.md` file that nothing
  // read (design audit), so there was no way for the owner to approve the copy
  // and no record that he had. It drafts rather than queues: what he actually
  // approves is the blocks he accepted in the review (S22), and sending it is
  // a decision he makes there.
  //
  // A FAILURE HERE DOES NOT LOSE THE DRAFT. The row is written and readable
  // either way; the queue is a second place it appears, not the place it
  // lives.
  try {
    const proposalId = await draftsFromContentDraft(deps.store, input.ws, {
      id: draft.id,
      path: draft.path,
      url: draft.url,
      blocks: draft.blocks,
      // WHICH FINDING ASKED FOR EACH BLOCK, from the crawler's own ids. The
      // queue used to guess it by reading the model's NEEDS prose for the
      // words "title" and "description"; the plan knows.
      findingFor: plan.findingFor,
    });
    // WHICH PROPOSAL THIS DRAFT QUEUED (S22, migration 0175). The review
    // sends that proposal, and matching them back up by fix identity would
    // have worked until the day a page was drafted twice.
    if (proposalId) {
      await deps.store.exec(`update content_drafts set proposal_id = $2 where id = $1`, [draft.id, proposalId]);
    }
  } catch (error) {
    console.error('[content-draft] could not queue the draft as a proposal',
      error instanceof Error ? error.message : String(error));
  }
  return { ok: true, draft };
}

// The checks live in `content-checks.ts` (the draft file crossed the
// 500-line house rule under S21). Re-exported here so every caller keeps
// importing the lane from one place.
export { groundDraft, sourceRefs, type SourceRef, type SourceRefs } from './content-checks.ts';
