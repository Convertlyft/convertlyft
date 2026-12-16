/**
 * CVL-388 draft path A2 (owner-approved 2026-10-19): cvl_seo_draft and cvl_seo_draft_status — the room's own writer
 * for a page, through the machine door. cvl_seo_draft runs the room's make-brief through the door's chain (the same
 * gates and metering as the room's press and cvl_seo_make_brief) and, once the brief is Ready, the room's free
 * apply-brief, which saves the draft. Never a second writer. It does not wait: a brief finishes on the 5-minute
 * sweep, and cvl_seo_draft_status follows it.
 */
import { readBrief } from '../../../web/seo-room-reads.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { noTitleRefusal } from '../../../web/seo-brief-to-draft.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { allowanceLeft } from '../../../web/seo-allowances.mjs';
import { SEO_CHAIN_MAX_CREDITS } from '../../../../packages/tools/src/seo-room-tool-specs';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { holdToConfirmCost } from './spend';
import { poolOf, requireSpendRight } from './seo-research';
import { roomActions, roomRefusal } from './seo-room';
import { stageOf, withMarket } from './seo-shape';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { ownPageOf, publishDraft } from '../../../web/seo-page-done.mjs';

export { stageOf };

type Args = Record<string, unknown>;
const FILL = /\[Fill in: [^\]]*\]/g;
const REUSE_DAYS = 7;

type NotSaved = { error: string; reason: string } | null;

/** make-brief reuses a brief from the last REUSE_DAYS (seo-room-actions.mjs; its updated_at is never before generated_at). */
const reusable = (b: Args | null): boolean =>
  b != null && b.status !== 'none' && b.generatedAt != null && Date.now() - new Date(String(b.generatedAt)).getTime() < REUSE_DAYS * 86_400_000;

/**
 * 2026-10-21 /webmcp: a Ready brief with no saved draft never goes out as a bare `draft_id: null`. Why apply-brief
 * would refuse it (its own checks, seo-room-actions.mjs), or, when nothing stops it, that it is not sent yet: a brief
 * that finishes on the sweep after cvl_seo_draft answered is saved only by calling cvl_seo_draft again.
 */
export function notSavedOf(b: Args | null): NotSaved {
  const relevance = (b?.relevance ?? null) as Args | null;
  if (relevance?.offTarget) return { error: 'off_target', reason: String(relevance.message ?? 'A page like yours is unlikely to rank for this search.') };
  const noTitle = noTitleRefusal(b?.suggestions ?? {}) as { error: string; reason: string } | null;
  if (noTitle) return { error: noTitle.error, reason: noTitle.reason };
  return reusable(b)
    ? { error: 'not_saved', reason: 'The brief is Ready but not saved as a draft yet: call cvl_seo_draft again with the same keyword (and market). It reuses this brief, buys nothing and saves the draft.' }
    : { error: 'not_saved', reason: `The brief is Ready but not saved as a draft, and it is older than ${REUSE_DAYS} days: calling cvl_seo_draft again makes a new brief (one of the month’s SEO content briefs) and saves the draft once that is Ready. Call it with dry_run: true first to see what it would do.` };
}

/** The brief's draft in the shape the audit agreed (§4): every field from the stored suggestions, nothing re-written. */
export function draftShape(b: Args | null, keyword: string, draftId: string | null, notSaved?: NotSaved, ownerEdited: string[] = []): Args {
  const st = stageOf(b);
  const sug = (b?.suggestions ?? null) as Args | null;
  const ready = st.status === 'ready' || st.status === 'not_enough_evidence';
  const title = ready && typeof sug?.title === 'string' ? sug.title : null;
  const meta = ready && typeof sug?.meta === 'string' ? sug.meta : null;
  const outline = ready ? ((sug?.outline ?? []) as string[]) : [];
  const body = ready ? ((sug?.body ?? []) as Array<{ heading: string; text: string }>) : [];
  const faq = ready ? ((sug?.faq ?? []) as Array<{ q: string; a: string }>) : [];
  const gaps = [...outline, ...body.flatMap((s) => [s.heading, s.text]), ...faq.map((p) => p.a)].flatMap((t) => String(t ?? '').match(FILL) ?? []);
  const ev = (b?.evidence ?? {}) as Args;
  const read = (b?.read ?? {}) as Args;
  return {
    brief_id: (b?.briefId as string) ?? null, draft_id: draftId, keyword, ...st,
    title: title == null ? null : { text: title, chars: title.length, keyword_in_title: title.toLowerCase().includes(keyword.toLowerCase()) },
    meta: meta == null ? null : { text: meta, chars: meta.length },
    h1: outline[0] ?? null,
    outline: outline.map((text, i) => ({ level: i === 0 ? 1 : 2, text })),
    body, faq,
    schema: ready ? ((sug?.schema ?? []) as string[]) : [],
    fill_ins: { count: gaps.length, list: gaps },
    gate: ready ? refusedLabelled((sug?.gate as Args) ?? null) : null,
    why: (b?.checklist ?? []) as Args[],
    // The draft is written by a model from the site's own words and the top pages: modelled, never measured.
    evidence: 'modelled',
    brief_evidence: { read: Number(read.read ?? 0), of: Number(read.of ?? 0), blocked: Number(ev.blocked ?? 0), pending: Number(ev.pending ?? 0), low_confidence: Boolean(ev.lowConfidence) },
    draft_not_saved: notSaved ?? (ready && draftId == null ? notSavedOf(b) : null),
    // CVL-482 2.2 (0473): the saved draft's fields the owner changed in Drafts; a re-send keeps them, so there they differ from the above.
    owner_edited: ownerEdited,
  };
}

/**
 * pp1092 (Pane 4): the claim check's refused sentences go out labelled as refused, never as text an agent could reuse
 * as true: `refused_text`, with the note saying so.
 */
function refusedLabelled(gate: Args | null): Args | null {
  if (!gate) return null;
  const blanked = ((gate.blanked ?? []) as Args[]).map(({ original, ...rest }) => ({ ...rest, refused_text: original }));
  const dropped = ((gate.dropped ?? []) as Args[]).map(({ text, ...rest }) => ({ ...rest, refused_text: text }));
  return {
    kept: gate.kept ?? 0, blanked, dropped,
    note: 'refused_text is the writer’s sentence the claim check refused because the site never says it: unverified, never to be reused as fact.',
  };
}

async function draftOf(ctx: ToolContext, keyword: string): Promise<{ id: string | null; ownerEdited: string[] }> {
  const [d] = await ctx.db.query<{ id: string; owner_edited: string[] | null }>( // Deploy gate: owner_edited is migration 0473
    `select id::text as id, owner_edited from seo_drafts where workspace_id = $1 and source_kind = 'brief' and source_ref = $2 order by updated_at desc limit 1`,
    [ctx.workspaceId, keyword]);
  return { id: d?.id ?? null, ownerEdited: d?.owner_edited ?? [] };
}

const keywordOf = (args: Args): string => {
  const k = String(args.keyword ?? '').trim().toLowerCase();
  if (!k || k.length > 120) throw new ToolFailure('keyword is required: the search the page should rank for, at most 120 characters.', { code: 'bad_request', http_status: 400 });
  return k;
};

/** A page on this site's own domain: the ONE rule the room's Mark published uses too (seo-page-done.mjs ownPageOf). */
async function ownPage(ctx: ToolContext, pageUrl: unknown, name = 'page_url'): Promise<string | null> {
  if (pageUrl == null || pageUrl === '') return null;
  const [w] = await ctx.db.query<{ site_url: string | null }>(`select site_url from workspaces where id = $1`, [ctx.workspaceId]);
  const own = ownPageOf(w?.site_url ?? null, pageUrl) as { url?: string; error?: string; site?: string | null };
  if (own.error === 'bad_url') throw new ToolFailure(`${name} must be a full http(s) address on this site, with no port, user name or password.`, { code: 'bad_request', http_status: 400 });
  if (own.error) throw new ToolFailure(`${name} must be on this site's own domain (${own.site ?? 'none set'}; www is the same site, a subdomain is not).`, { code: 'not_own_domain', http_status: 400 });
  return own.url!;
}

export const seoDraft: McpTool = {
  ...spec('cvl_seo_draft'),
  async run(ctx, args) {
    const a = withMarket(args ?? {});
    const keyword = keywordOf(a);
    const pageUrl = await ownPage(ctx, a.page_url ?? a.pageUrl);
    const one = async (sql: string, params: unknown[]) => (await ctx.db.query(sql, params))[0] ?? null;
    if (a.dry_run === true) {
      const brief = (await readBrief(ctx.db, ctx.workspaceId, { keyword, market: a.market })) as Args;
      const [ctxRow] = await ctx.db.query<{ overview: string | null }>(`select overview from seo_site_context where workspace_id = $1`, [ctx.workspaceId]);
      const [crawl] = await ctx.db.query<{ n: number }>(`select count(*)::int as n from seo_audit_runs where workspace_id = $1 and status = 'done' and source <> 'list'`, [ctx.workspaceId]);
      const [type] = await ctx.db.query<{ type: string | null }>(`select type from site_types where workspace_id = $1`, [ctx.workspaceId]);
      const warnings = [
        ...(String(ctxRow?.overview ?? '').trim() ? [] : ['No site context: the writer has only your pages to go on, so more lines become [Fill in: …] gaps. Add it in SEO › Settings.']),
        ...(crawl?.n ? [] : ['No crawl of your site yet: the writer has none of your own words. Run a crawl first.']),
        ...(type?.type ? [] : ['No site type set: the writer does not know whether you sell, take enquiries or sign people up.']),
      ];
      // CVL-789 (Orch review): what the call would do, by make-brief's own rule (seo-room-actions.mjs, no force), read off
      // the row: a ready, thin or crawling brief changed in the last REUSE_DAYS on the same page is answered as it stands
      // (reused; waited for while crawling or being written), and a paid build queued or crawling at any age is moved on
      // as the same build. A free rebuild being made is taken over as paid (it holds no place), and a stale brief is made
      // again: neither is "nothing new".
      const [row] = brief.briefId ? await ctx.db.query<{ status: string; writing: boolean; recent: boolean; free_build: boolean; page_url: string | null; locked_page: boolean | null }>(
        `select status, (status = 'ready' and suggestions_status = 'pending') as writing, updated_at > now() - make_interval(days => ${REUSE_DAYS}) as recent, free_build, page_url, locked_page
           from seo_briefs where id = $1 and workspace_id = $2`, [brief.briefId, ctx.workspaceId]) : [];
      const samePage = !pageUrl || (row?.locked_page === true && row.page_url === pageUrl);
      const reuse = a.force !== true && Boolean(row) && samePage && row!.recent && ['ready', 'not-enough-evidence', 'crawling'].includes(row!.status);
      const making = a.force !== true && Boolean(row) && samePage
        && ((reuse && (row!.status === 'crawling' || row!.writing)) || (!row!.free_build && (row!.status === 'queued' || row!.status === 'crawling')));
      return {
        dry_run: true, keyword, status: brief.status === 'none' ? 'none' : stageOf(brief).status, would_reuse: making || reuse,
        briefs_left: await allowanceLeft(one, ctx.workspaceId, 'page_plans'), site_type: type?.type ?? null, warnings,
        stage: making ? 'A brief for this search is being made now: calling cvl_seo_draft without dry_run waits for it, and nothing new is bought.'
          : reuse ? 'A brief from the last 7 days would be reused: nothing would be bought.' : 'A new brief would be made: one of the month’s SEO content briefs once it is Ready.',
      };
    }
    holdToConfirmCost(a, SEO_CHAIN_MAX_CREDITS.perBrief);
    await requireSpendRight(ctx);
    const actions = roomActions(ctx, true);
    const call = async (action: string, body: Args): Promise<Args> => {
      let out: Args & { _status?: number };
      try { out = (await actions[action]!(ctx.workspaceId, body)) as typeof out; } catch (error) { throw new ToolFailure((error as Error).message); }
      if (out?._status && out._status >= 400) throw roomRefusal(out);
      return out;
    };
    if (pageUrl) await call('map-keyword-page', { keyword, pageUrl, market: a.market });
    await call('make-brief', { keyword, market: a.market, ...(a.force === true ? { force: true } : {}), ...(a.fresh === true ? { fresh: true } : {}) });
    const brief = (await readBrief(ctx.db, ctx.workspaceId, { keyword, market: a.market })) as Args;
    const st = stageOf(brief);
    // Ready: the room's free Send to Drafts saves the draft now, so the answer carries it.
    const had = await draftOf(ctx, keyword);
    let draftId = had.id;
    let kept = had.ownerEdited;
    let notSaved: NotSaved = null;
    if ((st.status === 'ready' || st.status === 'not_enough_evidence') && brief.suggestionsStatus === 'ready') {
      // A refused send is said in the answer (draft_not_saved), next to the brief it was for, never a bare null.
      try {
        const applied = await call('apply-brief', { briefId: brief.briefId });
        const saved = applied.draftId as string | undefined;
        if (saved) { draftId = saved; kept = (applied.kept as string[] | undefined) ?? kept; }
        else notSaved = { error: 'no_draft_id', reason: 'Send to Drafts answered without a draft; nothing was saved.' };
      } catch (error) {
        // Only the room's own refusals (roomRefusal: a 4xx with its code); an internal failure stays an error.
        const d = (error instanceof ToolFailure ? error.detail : null) ?? {};
        if (!(error instanceof ToolFailure) || typeof d.http_status !== 'number' || d.http_status < 400 || d.http_status >= 500) throw error;
        notSaved = { error: String(d.code ?? 'refused'), reason: String(d.reason ?? error.message) };
      }
    }
    return draftShape(brief, keyword, draftId, notSaved, kept);
  },
};

export const seoDraftStatus: McpTool = {
  ...spec('cvl_seo_draft_status'),
  async run(ctx, args) {
    const a = withMarket(args ?? {});
    let keyword: string;
    let market = a.market;
    if (a.brief_id != null && a.brief_id !== '') {
      const [b] = await ctx.db.query<{ keyword: string; location_code: number }>(
        `select keyword, location_code from seo_briefs where workspace_id = $1 and id::text = $2`, [ctx.workspaceId, String(a.brief_id)]);
      if (!b) throw new ToolFailure('No brief with that brief_id on this site.', { code: 'not_found', http_status: 404 });
      keyword = b.keyword;
      market = b.location_code;
    } else keyword = keywordOf(a);
    const brief = (await readBrief(ctx.db, ctx.workspaceId, { keyword, market })) as Args;
    const d = await draftOf(ctx, keyword);
    return draftShape(brief, keyword, d.id, undefined, d.ownerEdited);
  },
};

export const SEO_DRAFT_TOOLS: readonly McpTool[] = [seoDraft, seoDraftStatus];

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());

/**
 * CVL-446 B3: a draft is published — its page is live. The room's Mark published (seo-page-done.mjs publishDraft,
 * published_via 'manual'), so an improve to-do and its brief close with it; a new page's to-do closes when a crawl
 * finds it live. Idempotent: the same call again changes nothing (changed: false). Another site's draft is not_found.
 */
export const seoDraftPublish: McpTool = {
  ...spec('cvl_seo_draft_publish'),
  async run(ctx, args) {
    const id = String(args?.draft_id ?? '').trim();
    if (!id || id.length > 64) throw new ToolFailure('draft_id is required: a draft id as cvl_seo_drafts or cvl_seo_draft answer it.', { code: 'bad_request', http_status: 400 });
    const url = await ownPage(ctx, args.url, 'url');
    const q = (sql: string, params: unknown[]) => ctx.db.query<Args>(sql, params);
    const out = (await publishDraft(q, ctx.workspaceId, { draftId: id, url, via: 'manual' })) as
      { draft: Args; changed: boolean; closed: { brief: boolean; opportunities: number } } | null;
    if (!out) throw new ToolFailure('No draft with that draft_id on this site.', { code: 'not_found', http_status: 404 });
    const d = out.draft;
    return {
      evidence: 'indexed', draft_id: String(d.id), status: String(d.status), published_url: (d.published_url as string) ?? null,
      published_at: iso(d.published_at), published_via: (d.published_via as string) ?? null, changed: out.changed, closed: out.closed,
    };
  },
};
