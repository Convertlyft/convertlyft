/**
 * The tools that answer questions about SEARCH — what the vendor's index and
 * our own stored pulls say about this site's standing.
 *
 * EVERY ONE OF THESE IS A FREE READ. They serve rows earlier paid pulls
 * already landed (`seo_rank_intents`, `seo_backlink_snapshots`, …) — the same
 * blobs the SEO dashboard reads, by the same SQL (`apps/web/seo-sql.mjs`), so
 * the chat, the API, MCP and the dashboard can never disagree about a figure.
 * Nothing here can reach the provider: the money boundary stays where
 * `seo-money-boundary.test.ts` pins it, in the owner-gated action files.
 *
 * `evidence: 'indexed'` throughout — these are readings from our records of a
 * vendor's index, not counts of this site's own events. The one exception is
 * the audit blob's `pixel` join, which carries measured session rows; the blob
 * labels its halves and the tool keeps the word for the whole.
 */
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { LAYOUT_ITEMS_FLAG } from '../../../web/seo-layout-items.mjs';
import { SHARED_ORDER_FLAG } from '../../../../packages/db/src/fix-first-order';
import { STAKE_FLAG, STAKE_GSC_SQL, withStake } from '../../../web/seo-stake.mjs';
import {
  SEO_AI_SQL,
  SEO_AUDIT_SQL,
  SEO_BACKLINKS_SQL,
  SEO_COMPETITORS_SQL,
  SEO_KEYWORDS_SQL,
  SEO_RANK_SQL,
} from '../../../web/seo-sql.mjs';
import type { CompetitorTier } from '../../../../packages/db/src/seo-competitors';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { roomRows } from './seo-room';
import { auditView, expectedOf, withoutScanFacts } from './seo-audit-view';
import { decodeCursor, encodeCursor, fitPage, slice } from './paging';
import { RESPONSE_TOKEN_CEILING, estimateTokens, selectFields } from '../response-budget';
import { aiRetryState } from '../../../web/seo-ai-retry.mjs';
import { mentionKind } from '../../../web/ai-live-read.mjs';
import { keywordGscThrough, searchConsoleAge } from './gsc-age';
import { poolOf } from './seo-research';
import { pageMarks } from '../../../web/seo-audit-issue-types.mjs';
import { LOW_SPAM_MAX, gapHidden, gapRows, type LinkGapRow } from '../../../web/seo-link-gap-shown.mjs';
import { USED_RIVALS_SQL } from '../../../web/seo-link-gap-rivals.mjs';
import { marketOf } from '../../../web/seo-room-reads.mjs';
import {
  ROOM_PAGE, competitorsBlob, estimates, keywordEstimates, keywordsBlob, markOneDayJumps, roomPage, tidyCompetitorRow, tidyKeywordRow, withMarket,
} from './seo-shape';

/** The one `blob` row a seo-sql query answers with, or an empty object — an
 *  unconfigured surface is an empty reading, not an error. */
async function blob(ctx: ToolContext, sql: string): Promise<Record<string, unknown>> {
  const rows = await ctx.db.query<{ blob?: Record<string, unknown> }>(sql, [ctx.workspaceId]);
  const first = rows[0] ?? {};
  return (first.blob ?? (Object.values(first)[0] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
}

/**
 * A KEYWORD'S STANDING AND A RIVAL'S TIER, AS WORDS A SENTENCE CAN HOLD.
 *
 * Both are stored tokens, Ask cites both, and a citation is quoted VERBATIM —
 * so the sheet handed a narration `not_seen` to use as a noun, which is the
 * same defect as the bare "no" measured on staging (`TAG_WORDS` in core.ts).
 * The token stays on the row for every caller that branches on it.
 *
 * THE HONESTY MODEL SURVIVES THE TRANSLATION, and that is the whole reason
 * these phrases are worded here rather than left to a narration:
 *
 *   `not_seen` is an OBSERVATION — the site was absent from the depth that was
 *   paid for. It is never "not ranking", which is a claim about the whole index
 *   from a reading of one page of it. The phrase says which depth was looked at.
 *
 *   `missing` is OUR failure — a refused task, a SERP that did not parse, a
 *   reply from the wrong market (`seo-rank-intent-writes.ts` keeps the two
 *   apart on purpose). It is said as ours, not as a fact about the site.
 *
 * `pending` and `posted` are real members of `RANK_INTENT_STATUSES` and are
 * deliberately UNWORDED: `SEO_RANK_SQL` serves only the three below, so a check
 * still in flight never reaches this reader, and a phrase for a state we cannot
 * observe would be a state we invented.
 */
export const RANK_WORDS: Record<string, string> = {
  ranked: 'ranked',
  not_seen: 'not seen in the results we checked',
  // CVL-538: written for several causes (the provider refused or never answered within a day, our spend ceiling, a
  // locale or parse mismatch), so it names none of them.
  missing: 'not measured: this check returned no reading, which says nothing about where the site ranks',
};

/** Who chose this rival, said plainly. `suggested` is the vendor's Labs data
 *  offering a domain; `primary` and `secondary` only ever arrive through
 *  `promoteCompetitor`, which exists to be driven by the owner — nothing in the
 *  loop may promote its own suggestion (packages/db/src/seo-competitors.ts). */
export const TIER_WORDS: Record<CompetitorTier, string> = {
  suggested: 'suggested by the keyword data',
  primary: 'a main rival you chose',
  secondary: 'a second-tier rival you chose',
};

/**
 * Add a reader's own phrase beside a stored token, row by row.
 *
 * A token the table does not know adds NOTHING, so the citation is dropped
 * rather than guessed at — the same safe failure the boolean fix chose. This is
 * translation, not composition: no row gains a fact, and nothing is combined,
 * compared or derived.
 */
const worded = (
  value: unknown,
  from: string,
  to: string,
  words: Record<string, string>,
): unknown => {
  if (!Array.isArray(value)) return value;
  return value.map((row) => {
    if (row === null || typeof row !== 'object') return row;
    const stored = (row as Record<string, unknown>)[from];
    const phrase = typeof stored === 'string' ? words[stored] : undefined;
    return phrase === undefined ? row : { ...(row as Record<string, unknown>), [to]: phrase };
  });
};

/**
 * ONE FACTORY, TWO ARGUMENTS. It used to take six — name, title, description,
 * mirrors, sql and keepFields — and five of those were metadata. They live in
 * `packages/tools` now (docs/DESIGN.md §10d.3), so what is left is the pair
 * that is genuinely this file's: which tool, and which query answers it.
 */
type Obj = Record<string, unknown>;

const seoTool = (
  name: string,
  sql: string,
  /** Adds this reader's own words beside the tokens its blob carries, and
   *  pages its lists (backlog 7). The rest serve the blob as the SQL built it. */
  words?: (read: Obj, args: Obj, extra: Obj | null) => Obj,
  /** SEO room rebuild: the room's own rows for this reading, beside the stored blob,
   *  shaped for the door (backlog 7, 17, 108). */
  room?: (ctx: ToolContext, args: Obj) => Promise<Obj>,
): McpTool => ({
  ...spec(name),
  async run(ctx, raw) {
    const args = withMarket(raw ?? {});
    const read = await blob(ctx, sql);
    const extra = room ? await room(ctx, args) : null;
    return { evidence: 'indexed', ...(words ? words(read, args, extra) : read), ...(extra ?? {}) };
  },
});

/** Has a Search Console pull ever reached this site's keywords? Until it has, its figures are null, never 0 (backlog 61).
 *  Read off the keyword map the chain merges it into: the Ask pool reads only what 0211 grants. */
async function gscPulled(ctx: ToolContext): Promise<boolean> {
  const rows = await ctx.db.query<{ pulled: boolean }>(
    `select exists (select 1 from seo_keyword_page_map where workspace_id = $1 and 'gsc' = any(sources)) as pulled`, [ctx.workspaceId]);
  return rows[0]?.pulled === true;
}

/** Backlog 64: twelve months of the provider's volume per row, on request. */
async function trendOf(ctx: ToolContext, market: unknown, keywords: string[]): Promise<Map<string, unknown>> {
  if (keywords.length === 0) return new Map();
  const rows = await ctx.db.query<{ keyword: string; monthly: unknown }>(
    'select keyword, monthly from seo_keyword_enrichment where workspace_id = $1 and location_code = $2 and keyword = any($3::text[])',
    [ctx.workspaceId, Number(market) || 0, keywords],
  );
  return new Map(rows.map((r) => [r.keyword, Array.isArray(r.monthly) ? r.monthly.slice(-12) : []]));
}

/**
 * CVL-538: a check sent and not read back yet says how long ago it started; past 30 minutes, that the search-data
 * provider has not answered and the 5-minute job reads it again. Null when the row is not checking.
 */
export function checkingNote(since: unknown, now = Date.now()): string | null {
  const t = typeof since === 'string' ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(t)) return null;
  const min = Math.max(0, Math.floor((now - t) / 60_000));
  return min >= 30
    ? `Still checking: started ${min} min ago. The search-data provider has not answered yet; it is read again every 5 minutes.`
    : `Still checking: started ${min} min ago.`;
}

/** The entries of a list that are about the searches in `rows`: a stored reading keeps its own spelling, rows are lower case. */
const ofSearches = (rows: Obj[]) => {
  const on = new Set(rows.map((r) => String(r.keyword).toLowerCase()));
  return (list: unknown) => (Array.isArray(list) ? (list as Obj[]).filter((x) => on.has(String(x?.keyword).toLowerCase())) : list);
};

const rankPage = seoTool('cvl_seo_rank', SEO_RANK_SQL, (read, _args, extra) => {
  // CVL-894: positions and history are the searches on this page of rows, each still under its own market and device.
  // [removed when published: a note that named a real site or a private business detail]
  const paged = ofSearches((extra?.rows ?? []) as Obj[]);
  const history = paged(read.history);
  return {
    ...read,
    positions: worded(paged(read.positions), 'status', 'standing', RANK_WORDS),
    // CVL-399 #10c: a position seen on one check only (missed before and after) is marked unconfirmed.
    ...(Array.isArray(history)
      ? { history: (history as Obj[]).map((h) => (h && Array.isArray(h.points) ? { ...h, points: markOneDayJumps(h.points) } : h)) }
      : {}),
  };
}, async (ctx, args) => {
  // guard: the door refuses an unknown argument's name, not its value; a third device would read the primary one under another name.
  if (args.device != null && args.device !== 'desktop' && args.device !== 'mobile') {
    throw new ToolFailure('device is desktop or mobile.', { code: 'invalid_argument', field: 'device' });
  }
  const room = await roomRows.rank(ctx, args);
  const page = roomPage(room, args);
  const rows = (page.rows as Obj[]).map((r) => { const note = checkingNote(r.checkingSince); return note ? { ...r, checking_note: note } : r; });
  // Backlog 66: nothing tracked is a state with a way out, not an empty table.
  const nothing = rows.length === 0 && decodeCursorIsStart(args)
    ? {
      nothing_tracked: true,
      note: 'No search is tracked in this market yet, so there is no position to show. Track searches with cvl_seo_track_keywords; the first check follows the market’s schedule.',
      suggested_next: { tool: 'cvl_seo_track_keywords', args_prefilled: { keywords: [] }, why: 'Choose the searches to track.' },
    }
    : {};
  const meta = (room.meta as Obj | undefined) ?? {};
  // CVL-388 S25 (R-S25-B02): the check depth, and the searches worth tracking next.
  // CVL-904: positions hold every market's readings; `market` says which one this answer (and its rows) is about.
  const market = meta.languageCode == null ? null : { locationCode: meta.locationCode, languageCode: meta.languageCode, name: meta.marketName ?? null };
  return { ...page, rows, market, device: meta.device ?? null, depth: meta.depth ?? null, suggest_to_track: room.suggestToTrack ?? [],
    search_console_window: room.searchConsoleWindow ?? null,
    // CVL-399 item 14: the window's end and how old it is.
    search_console_age: searchConsoleAge((room.searchConsoleWindow as Obj | undefined)?.to), ...nothing };
});

const decodeCursorIsStart = (args: Obj) => args.cursor === undefined || args.cursor === null || args.cursor === '';

/**
 * What a door adds to the answer after the tool returns it and before it counts it: the next hints, the skill to read
 * first, the receipt id and the note about outside text. About 370 tokens on production (13 Nov 2026); room for 1,000.
 */
export const DOOR_ADDS_TOKENS = 1_000;

/**
 * CVL-900: THE PAGE IS AS LONG AS FITS. Each search brings its row, a reading per device and up to 90 days of history,
 * so the default 50 was over the answer ceiling on any site a few weeks in, and the default call was refused. A page
 * that would be over is cut at its end and says so: truncated, and next_cursor continues where the cut stopped, as a
 * page cut by `limit` always has. Counted as the door counts (its own function, on the keys the caller asked for).
 */
export const seoRank: McpTool = {
  ...rankPage,
  async run(ctx, raw) {
    const out = (await rankPage.run(ctx, raw)) as Obj;
    const rows = Array.isArray(out.rows) ? (out.rows as Obj[]) : [];
    const cut = (n: number): Obj => {
      if (n >= rows.length) return out;
      const kept = ofSearches(rows.slice(0, n));
      const next = encodeCursor(decodeCursor(raw?.cursor) + n);
      return { ...out, rows: rows.slice(0, n), positions: kept(out.positions), history: kept(out.history), truncated: true, next_cursor: next, next };
    };
    const asked = (answer: Obj): unknown => { const s = selectFields(answer, raw?.fields, rankPage.keepFields); return s.ok ? s.value : answer; };
    return cut(fitPage(rows.length, (n) => estimateTokens(asked(cut(n))), RESPONSE_TOKEN_CEILING - DOOR_ADDS_TOKENS));
  },
};

export const seoKeywords = seoTool('cvl_seo_keywords', SEO_KEYWORDS_SQL, (read, args) => {
  const out = keywordsBlob(read, args);
  // Backlog 64: no pull is not the same as no keywords; say where the rows came from.
  const pulls = Array.isArray(read.pulls) ? read.pulls : [];
  return pulls.length === 0
    ? { ...out, pulls_note: 'No keyword research pull is stored for this site, so pulls and latest are empty. The rows come from the crawl, Search Console and the SEO chain.' }
    : out;
}, async (ctx, args) => {
  const room = await roomRows.keywords(ctx, args);
  const page = roomPage(room, args);
  const pulled = await gscPulled(ctx);
  let rows = (page.rows as Obj[]).map((r) => tidyKeywordRow(r, { refreshedAt: room.refreshedAt, gscPulled: pulled }));
  if (args.trend === true || args.trend === 'true') {
    const trend = await trendOf(ctx, room.market, rows.map((r) => String(r.keyword)));
    rows = rows.map((r) => ({ ...r, trend: trend.get(String(r.keyword)) ?? [] }));
  }
  return {
    ...page,
    rows,
    market: room.market ?? null,
    tiles: room.tiles ?? null,
    refreshedAt: room.refreshedAt ?? null,
    search_console: pulled ? 'pulled' : 'pending',
    search_console_age: pulled ? searchConsoleAge(await keywordGscThrough(ctx)) : null, // CVL-399 item 14
    estimates: keywordEstimates(['volume', 'difficulty', 'intent', 'cpc', 'trend']),
  };
});

export const seoCompetitors = seoTool('cvl_seo_competitors', SEO_COMPETITORS_SQL, (read, args) => competitorsBlob({
  ...read,
  competitors: worded(read.competitors, 'tier', 'how_tiered', TIER_WORDS),
}, args), async (ctx, args) => {
  const room = await roomRows.competitors(ctx, args);
  // The room answers the whole lane (at most 200); the door pages it.
  const page = slice(Array.isArray(room.rows) ? (room.rows as Obj[]) : [], args, ROOM_PAGE, ROOM_PAGE);
  return {
    rows: page.rows.map(tidyCompetitorRow),
    rows_total: page.total,
    truncated: page.truncated,
    next_cursor: page.next_cursor,
    next: page.next_cursor,
    lane: room.lane ?? null,
    laneCounts: room.laneCounts ?? null,
    basedOn: room.basedOn ?? null,
    nothingFound: room.nothingFound ?? null,
    refreshedAt: room.refreshedAt ?? null,
    scoredAt: room.scoredAt ?? null, // CVL-482 1.10: when competitors were last scored, as the room's header says it
    allowance: room.allowance ?? null, // CVL-482 1.4: the account's one competitors allowance { limit, used } (null when not gated)
    estimates: estimates(['etv', 'intersections', 'avgPosition']),
  };
});
/** The host of a stored site address ('https://www.x.com/' → 'www.x.com'), or null. */
const hostOf = (url: unknown): string | null => {
  try { return typeof url === 'string' && url ? new URL(url).hostname || null : null; } catch { return null; }
};

/**
 * CVL-621 #3: the link gap as the room shows it (seo-link-gap-shown.mjs): only sites linking to the rivals used now,
 * none scored over the low spam band, none with neither a spam score nor a rank; how many were hidden, and why. An
 * agent was handed every stored row (spam networks linking to all nine rivals) while the room hid them.
 */
function withRoomGaps(read: Record<string, unknown>, used: string[]): Record<string, unknown> {
  if (!Array.isArray(read.linkGaps)) return read;
  const gaps = read.linkGaps as LinkGapRow[];
  const shown = gapRows(gaps, used);
  const hidden = gapHidden(gaps, used);
  const notUsed = gaps.length - shown.length - hidden.spam - hidden.unvouched;
  const pull = read.linkGapPull as { competitors?: unknown } | null | undefined;
  const asked = Array.isArray(pull?.competitors) ? (pull.competitors as string[]) : [];
  const differs = used.length > 0 && asked.length > 0 && (asked.length !== used.length || asked.some((d) => !used.includes(d)));
  return {
    ...read,
    linkGaps: shown,
    linkGapsHidden: { spam: hidden.spam, unvouched: hidden.unvouched, notToRivalsUsedNow: notUsed },
    linkGapRivals: used,
    linkGaps_note: used.length === 0
      ? 'No competitor is in use yet, so no link-gap site is shown (as the SEO room shows it). cvl_seo_competitors lists the rivals to pick from.'
      : `Shown as the SEO room shows them: sites that link to the rivals used now (linkGapRivals) and not to this site. Hidden: ${hidden.spam} `
        + `scored over ${LOW_SPAM_MAX} for spam, ${hidden.unvouched} with no spam score and no rank, ${notUsed} linking only to rivals not used now.`,
    ...(differs ? { rivals_note: `The last link-gap check compared ${asked.join(', ')}; the rivals used now are ${used.join(', ')}. `
      + 'A new check compares the rivals used now.' } : {}),
  };
}

/** CVL-399 item 12: no snapshot is missing data, not "no backlinks" — say so, and name the read that has them now. */
function backlinksWords(read: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(read.snapshots) && read.snapshots.length > 0) return read;
  const domain = hostOf(read.siteUrl);
  return {
    ...read,
    snapshots_note: 'No backlink snapshot has been pulled for this site yet, so snapshots is empty: that is missing data, not a site with no links. '
      + 'A snapshot is taken by the backlinks refresh in the SEO room. '
      + 'cvl_seo_backlink_profile reads this site’s counts now (dry_run:true first shows the cost); its answer is not stored as a snapshot.',
    ...(domain ? { next: [{ tool: 'cvl_seo_backlink_profile', args_prefilled: { domain, dry_run: true }, why: 'This site’s backlink counts now, from the provider’s link index: the estimate first, nothing is bought.' }] } : {}),
  };
}
export const seoBacklinks: McpTool = {
  ...spec('cvl_seo_backlinks'),
  async run(ctx) {
    const read = await blob(ctx, SEO_BACKLINKS_SQL);
    // CVL-621 #3 (review #1801): the rivals the room's Link gap uses: its market (marketOf), the business rivals in use
    // there, and no promoted fallback. The room then says "No competitors in use yet", and this shows no row either.
    const market = await marketOf(ctx.db, ctx.workspaceId, undefined);
    const used = market ? (await ctx.db.query<{ domain: string }>(USED_RIVALS_SQL, [ctx.workspaceId, market])).map((r) => r.domain) : [];
    return { evidence: 'indexed', ...backlinksWords(withRoomGaps(read, used)) };
  },
};
/** Backlog 1: a summary by default; page rows with limit/cursor; one finding in full with `issue`. */
export const seoAudit: McpTool = {
  ...spec('cvl_seo_audit'),
  async run(ctx, args) {
    const onPurpose = (await ctx.db.query<{ issue_id: string }>('select issue_id from seo_issue_on_purpose where workspace_id = $1', [ctx.workspaceId]).catch(() => [])).map((r) => r.issue_id);
    const stored = await blob(ctx, SEO_AUDIT_SQL);
    // CVL-444 S6: scan_stats only while seo_scan_stats is on; off, runs read as they did before it.
    const read = await isFlagOn(ctx.db as never, 'seo_scan_stats') ? stored : withoutScanFacts(stored);
    // CVL-444 S20: the same History split as the room, while seo_alerts_split is on. CVL-461 S21: seo_change_push
    // splits it too, and only then does the answer hold what varies between crawls (`push`).
    const changes = read && typeof read === 'object' ? (read as { changes?: Record<string, unknown> }).changes : undefined;
    if (changes) {
      const push = await isFlagOn(ctx.db as never, 'seo_change_push');
      if (push || await isFlagOn(ctx.db as never, 'seo_alerts_split')) Object.assign(changes, { split: true }, push ? { push: true } : {});
    }
    // CVL-461 S12: a template-wide finding names its layout, while seo_layout_items is on (as /seo/audit marks it).
    if (read && typeof read === 'object' && await isFlagOn(ctx.db as never, LAYOUT_ITEMS_FLAG)) (read as Record<string, unknown>).layoutItems = true;
    // CVL-461 S13: the room's one fix-first order, while seo_shared_order is on (as /seo/audit marks it).
    if (read && typeof read === 'object' && await isFlagOn(ctx.db as never, SHARED_ORDER_FLAG)) (read as Record<string, unknown>).sharedOrder = true;
    // CVL-461 S14 (seo_stake_rank): what each finding's pages earned in 28 days, as the room reads it (seo-stake.mjs).
    let staked = read;
    if (read && typeof read === 'object' && await isFlagOn(ctx.db as never, STAKE_FLAG)) {
      // A failed read ranks without stake, logged: never shown as "not measured".
      try { staked = withStake(read, await ctx.db.query(STAKE_GSC_SQL, [ctx.workspaceId])); } catch (err) {
        console.error('cvl_seo_audit stake read failed:', (err as Error).message);
      }
    }
    const expected = await expectedOf(ctx.db, ctx.workspaceId, read);
    // CVL-398: the marked pages, named apart from expected ones (an agent tells "expected on checkout" from "marked").
    const marks = await pageMarks(poolOf(ctx), ctx.workspaceId);
    // CVL-463 (review of #1870): sample_paths never names a page the count leaves out.
    const notSampled: Record<string, string[]> = { ...expected.urls };
    for (const [id, urls] of marks) notSampled[id] = [...(notSampled[id] ?? []), ...urls];
    const view = auditView(staked, args ?? {}, onPurpose, expected.counts, notSampled);
    return { evidence: 'indexed', ...view, not_a_problem_pages: [...marks].sort(([a], [b]) => a.localeCompare(b)).map(([id, urls]) => ({ id, pages: [...urls].sort() })) };
  },
};
// CVL-401 D24: the room shows what a pull cost; the door never does (skills never quote a per-call cost).
// CVL-446 #16c: `cooldown` says what this month's failed automatic reads mean (seo-ai-retry.mjs), null when none count.
export const seoAiVisibility = seoTool('cvl_seo_ai', SEO_AI_SQL, (read) => {
  const pull = read.latestPull;
  const failed = Array.isArray(read.failedReads) ? (read.failedReads as string[]) : [];
  const takenOn = pull && typeof pull === 'object' ? String((pull as Obj).takenOn ?? '').slice(0, 10) || null : null;
  const cooldown = aiRetryState(failed, takenOn, new Date().toISOString().slice(0, 10));
  // CVL-446 #16d: each answer says whether it links the site, names it without a link, or neither (one answer each).
  const site = typeof read.siteUrl === 'string' ? read.siteUrl : '';
  const mentions = Array.isArray(read.mentions) ? (read.mentions as Obj[]).map((m) => ({ ...m, kind: mentionKind(m, site) })) : read.mentions;
  if (!pull || typeof pull !== 'object') return { ...read, mentions, cooldown };
  const { costUsd: _cost, ...latestPull } = pull as Obj;
  return { ...read, mentions, latestPull, cooldown };
});

export const SEO_TOOLS = [seoRank, seoKeywords, seoCompetitors, seoBacklinks, seoAudit, seoAiVisibility];
