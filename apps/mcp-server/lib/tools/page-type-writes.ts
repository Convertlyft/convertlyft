/**
 * PAGE TYPES, SET BY A CONNECTED APP (epic slice PT19; rulings F-Q8, F-Q10, ARCHITECTURE R13).
 *
 *   cvl_set_page_type          pages:write   up to 100 pages, or a folder / a page's like (your rule),
 *                                            or an undo_batch an applied change answered
 *   cvl_page_type_rules        reports:read  your page type rules, each a sentence with the pages it holds
 *   cvl_remove_page_type_rule  pages:write   one of them, its pages back
 *
 * PREVIEW UNLESS THE CALL SAYS dry_run:false. Anything else — no dry_run, true, "false", 0 — answers
 * what would change and changes nothing, so the owner always sees the preview before the agent can
 * apply it (the risk the epic names: an agent applying without asking). The next hint says to show the
 * owner and ask.
 *
 * ONE IMPLEMENTATION. Every write and every preview is the store's own function — the ones the Page
 * types room's routes call (apps/connect-server/lib/page-type-routes.ts): setPageTypes / undoBatch
 * (store.ts), applyRule / removeRule (owner-rules.ts), and their read-only twins previewSetPageTypes,
 * undoState, previewRule, previewRemoveRule, which share the writes' SQL rules.
 *
 * WHO. A write is the app's: set_by 'app', the token's api_tokens.id (stored, never answered) and its
 * name without " (connected app)" — the room says "set by Claude". Only a token sets pages; the
 * in-process seat is refused. The seat behind the token is the server's business: pages:write is
 * withheld from a member without the tasks right before a tool is reached (principal.ts).
 *
 * WHAT NEVER LEAVES: the token's id, a person's id, a template id (a "like" rule is named by its page),
 * and the store's internal columns — the same scan as PT18's (tests/page-type-forbidden.ts).
 */
import { CONNECTED_APP_SUFFIX } from '../../../../packages/db/src/api-tokens';
import { pagePathKey } from '../../../../packages/db/src/page-types/path-key';
import {
  MAX_SET_PATHS, previewSetPageTypes, setPageTypes, undoBatch, undoPreview, undoState, type AppActor,
} from '../../../../packages/db/src/page-types/store';
import {
  applyRule, batchChanges, listRules, noticeFunnels, normaliseRule, previewRemoveRule, previewRule, removeRule,
  ruleSentenceText, templateOfPage, validRule, type PageChange, type RuleInput,
} from '../../../../packages/db/src/page-types/owner-rules';
import { PAGE_TYPES, type PageType, type PageTypeStatus } from '../../../../packages/db/src/page-types/types';
import { resolveCustomType, type CustomType } from '../../../../packages/db/src/page-types/custom-types';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { PAGE_TYPE_NAMES, STATUS_NAMES } from './page-types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A path key is at most 1,024 characters (0311): a longer address is no page the store can hold. */
const MAX_KEY = 1024;
const EXAMPLES = 10;
const ASK = 'Show the owner this preview and ask before applying. Apply only on their yes in this chat, with dry_run:false.';

type Args = Record<string, unknown>;

const pages = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`;
const given = (v: unknown) => v !== undefined && v !== null;
/** Apply ONLY on an explicit boolean false. */
const applying = (args: Args) => args.dry_run === false;

const state = (status: PageTypeStatus | null, type: PageType | null) => {
  const s = (status ?? 'not_sorted') as PageTypeStatus;
  return { status: s, status_name: STATUS_NAMES[s], type, type_name: type ? PAGE_TYPE_NAMES[type] : null };
};

/** The same call, applied: what the owner is asked to say yes to. */
function askFirst(tool: string, args: Args) {
  const { fields: _fields, ...rest } = args;
  return [{ tool, args_prefilled: { ...rest, dry_run: false }, why: ASK }];
}

const undoCall = (batchId: string) => ({ tool: 'cvl_set_page_type', args: { undo_batch: batchId, dry_run: false } });

/** The app behind this token: its api_tokens.id and its name as the room shows it. */
export async function appActor(ctx: ToolContext): Promise<AppActor> {
  if (ctx.principal.kind !== 'pat') {
    throw new ToolFailure('Page types are set here by a connected app or a token, not from this seat.', { code: 'not_a_connected_app' });
  }
  const [row] = await ctx.db.query<{ id: string }>(
    'select id::text from api_tokens where token_id = $1 and workspace_id = $2',
    [ctx.principal.tokenId, ctx.workspaceId],
  );
  if (!row) throw new ToolFailure('This token is not one of this site’s.', { code: 'not_a_connected_app' });
  const name = ctx.principal.name;
  return { kind: 'app', tokenId: row.id, label: name.endsWith(CONNECTED_APP_SUFFIX) ? name.slice(0, -CONNECTED_APP_SUFFIX.length) : name };
}

/** A saved funnel whose step matches a re-typed page hears of it, as from the room. Never fails the change. */
async function tell(ctx: ToolContext, changes: readonly PageChange[], batchId: string): Promise<void> {
  try {
    await noticeFunnels(ctx.db, ctx.workspaceId, changes, batchId);
  } catch (error) {
    console.error(`page types: the funnel notice for batch ${batchId} was not written`, error);
  }
}

function typeOf(args: Args): PageType {
  if (!(PAGE_TYPES as readonly string[]).includes(args.type as string)) {
    throw new ToolFailure(`type must be one of: ${PAGE_TYPES.join(', ')}.`, { code: 'bad_type', allowed: PAGE_TYPES });
  }
  return args.type as PageType;
}

/**
 * PT24: the type a call names — one of the 17, or `custom_type`, one of the owner's own (its id or its
 * exact name), whose parent is then the type (`type` may be left out; given, it must be that parent).
 */
async function typeAndCustom(ctx: ToolContext, args: Args): Promise<{ type: PageType; custom: CustomType | null }> {
  if (!given(args.custom_type)) return { type: typeOf(args), custom: null };
  const custom = typeof args.custom_type === 'string' ? await resolveCustomType(ctx.db, ctx.workspaceId, args.custom_type) : null;
  if (!custom) {
    throw new ToolFailure('custom_type is not one of this site’s own page types. Give its id or its exact name.', { code: 'bad_custom_type' });
  }
  if (given(args.type) && args.type !== custom.parent) {
    throw new ToolFailure(`${custom.name} sits under ${PAGE_TYPE_NAMES[custom.parent]} (${custom.parent}): leave type out, or give that one.`, { code: 'bad_custom_type' });
  }
  return { type: custom.parent, custom };
}

/** The name a sentence says: the owner's own type's, else the 17's. */
const nameOf = (type: PageType, custom: CustomType | null) => custom?.name ?? PAGE_TYPE_NAMES[type];
const customField = (custom: CustomType | null) => (custom ? { custom_type: { id: custom.id, name: custom.name } } : {});

function pathsOf(v: unknown): string[] {
  const ok = Array.isArray(v) && v.length > 0 && v.length <= MAX_SET_PATHS
    && v.every((p) => typeof p === 'string' && p.trim() !== '' && p.length <= 4 * MAX_KEY && pagePathKey(p).length <= MAX_KEY);
  if (!ok) throw new ToolFailure(`pages takes between 1 and ${MAX_SET_PATHS} page addresses or paths.`, { code: 'bad_pages', most: MAX_SET_PATHS });
  return v as string[];
}

async function ruleOf(ctx: ToolContext, pattern: unknown, type: PageType, includeFuture: boolean): Promise<RuleInput> {
  const p = (typeof pattern === 'object' && pattern !== null && !Array.isArray(pattern) ? pattern : {}) as Args;
  const under = typeof p.under === 'string' && p.under.trim() !== '' ? p.under.trim() : null;
  const like = typeof p.like === 'string' && p.like.trim() !== '' ? p.like.trim() : null;
  const bad = (message: string) => new ToolFailure(message, { code: 'bad_pattern' });
  if ((under === null) === (like === null) || Object.keys(p).some((k) => k !== 'under' && k !== 'like')) {
    throw bad('pattern takes one of {"under": "/services/"} (a folder) or {"like": "/services/consulting"} (a page).');
  }
  if (under !== null) {
    const rule = normaliseRule({ kind: 'under' as const, pattern: under, type, includeFuture, example: null });
    if (!validRule(rule)) throw bad('under takes a folder like /services/, not the whole site.');
    return rule;
  }
  const template = await templateOfPage(ctx.db, ctx.workspaceId, like!);
  if (template === undefined) {
    throw new ToolFailure(`${pagePathKey(like!)} is not a page of this site that has a page type. Pick one cvl_page_types lists.`, { code: 'page_not_found' });
  }
  if (template === null) {
    throw new ToolFailure(`No other pages are known to be built like ${pagePathKey(like!)}. Name the pages, or a folder with under.`, { code: 'no_pages_like' });
  }
  const rule = { kind: 'like' as const, pattern: template, type, includeFuture, example: pagePathKey(like!) };
  if (!validRule(rule)) throw bad('like takes one page of this site.');
  return rule;
}

// ── named pages ─────────────────────────────────────────────────────────

async function setPages(ctx: ToolContext, args: Args, actor: AppActor) {
  if (given(args.include_future)) {
    throw new ToolFailure('include_future goes with pattern, not with named pages.', { code: 'bad_include_future' });
  }
  const paths = pathsOf(args.pages);
  const { type, custom } = await typeAndCustom(ctx, args);
  const customTypeId = custom?.id ?? null;
  const head = { evidence: 'indexed' as const, type, type_name: PAGE_TYPE_NAMES[type], ...customField(custom) };
  if (!applying(args)) {
    const p = await previewSetPageTypes(ctx.db, ctx.workspaceId, { paths, type, actor, customTypeId });
    const change = p.rows.filter((r) => r.changes).length;
    const kept = p.rows.filter((r) => r.kept).length;
    const examples = [...p.rows].sort((a, b) => Number(b.changes) - Number(a.changes)).slice(0, EXAMPLES)
      .map((r) => ({ path: r.pathKey, ...state(r.status, r.type), changes: r.changes, kept: r.kept }));
    return {
      ...head, dry_run: true, applied: false, sentence: `Set ${pages(p.rows.length - kept)} to ${nameOf(type, custom)}`,
      would_change: change, kept_confirmed: kept, unchanged: p.rows.length - change - kept, not_found: p.missing, examples,
      next: askFirst('cvl_set_page_type', args),
    };
  }
  const r = await setPageTypes(ctx.db, ctx.workspaceId, { paths, type, actor, customTypeId });
  if (r.changed.length > 0) await tell(ctx, await batchChanges(ctx.db, ctx.workspaceId, r.batchId), r.batchId);
  return {
    ...head, dry_run: false, applied: true, sentence: `Set ${pages(r.changed.length)} to ${nameOf(type, custom)}`,
    changed: r.changed.length, pages: r.changed, not_found: r.missing, kept_confirmed: r.kept.length, kept: r.kept,
    status: 'confirmed' as const, set_by: 'app' as const, set_by_name: actor.label,
    undo: r.changed.length > 0 ? undoCall(r.batchId) : null,
  };
}

// ── your rule: a folder, or like a page ─────────────────────────────────

async function setPattern(ctx: ToolContext, args: Args, actor: AppActor) {
  const { type, custom } = await typeAndCustom(ctx, args);
  const includeFuture = args.include_future === true;
  const rule = { ...(await ruleOf(ctx, args.pattern, type, includeFuture)), customTypeId: custom?.id ?? null };
  const head = { evidence: 'indexed' as const, type, type_name: PAGE_TYPE_NAMES[type], include_future: includeFuture, ...customField(custom) };
  if (!applying(args)) {
    const p = await previewRule(ctx.db, ctx.workspaceId, rule);
    return {
      ...head, dry_run: true, applied: false, sentence: ruleSentenceText(rule, custom?.name ?? null),
      matches: p.matches, would_change: p.wouldChange, kept_confirmed: p.keptConfirmed,
      unchanged: p.matches - p.wouldChange - p.keptConfirmed,
      examples: p.examples.map((e) => ({ path: e.path, ...state(e.status, e.type), changes: e.changes })),
      next: askFirst('cvl_set_page_type', args),
    };
  }
  const r = await applyRule(ctx.db, ctx.workspaceId, rule, actor);
  await tell(ctx, r.changed, r.batchId);
  const sentence = ruleSentenceText(rule, custom?.name ?? null);
  return {
    ...head, dry_run: false, applied: true, sentence,
    rule: { id: r.ruleId, sentence, include_future: includeFuture },
    matched: r.matched, changed: r.changed.length, pages: r.changed.slice(0, MAX_SET_PATHS).map((c) => c.pathKey),
    status: 'confirmed' as const, set_by: 'your_rule' as const,
    undo: undoCall(r.batchId),
  };
}

// ── undo ─────────────────────────────────────────────────────────────────

async function undo(ctx: ToolContext, args: Args, actor: AppActor) {
  const batchId = typeof args.undo_batch === 'string' ? args.undo_batch.trim() : '';
  const nothing = () => new ToolFailure('Nothing to undo there: no change of this site has that undo_batch.', { code: 'nothing_to_undo' });
  const already = () => new ToolFailure('That change was already undone.', { code: 'already_undone' });
  if (!UUID_RE.test(batchId)) throw nothing();
  if (!applying(args)) {
    const open = await undoState(ctx.db, ctx.workspaceId, batchId);
    if (open === 'not_found') throw nothing();
    if (open === 'already_undone') throw already();
    // undoBatch's own filter: a page changed again since is left as it is, and not counted.
    const all = await undoPreview(ctx.db, ctx.workspaceId, batchId);
    const rows = all.filter((c) => c.restores);
    return {
      evidence: 'indexed' as const, dry_run: true, applied: false, undo_batch: batchId,
      sentence: `Put ${pages(rows.length)} back as before that change.${all.length > rows.length ? ` ${pages(all.length - rows.length)} changed again since ${all.length - rows.length === 1 ? 'is' : 'are'} left as ${all.length - rows.length === 1 ? 'it is' : 'they are'}.` : ''}`,
      would_change: rows.length,
      left_as_is: all.length - rows.length,
      examples: rows.slice(0, EXAMPLES).map((c) => ({
        path: c.pathKey,
        from: state(c.toStatus as PageTypeStatus, c.toType),
        to: state(c.fromStatus, c.fromType),
      })),
      next: askFirst('cvl_set_page_type', args),
    };
  }
  const r = await undoBatch(ctx.db, ctx.workspaceId, batchId, actor);
  if (r.status === 'not_found') throw nothing();
  if (r.status === 'already_undone') throw already();
  await tell(ctx, await batchChanges(ctx.db, ctx.workspaceId, r.undoBatchId), r.undoBatchId);
  const back = [...r.restored, ...r.orphaned].sort();
  return {
    evidence: 'indexed' as const, dry_run: false, applied: true, undo_batch: batchId,
    sentence: `Put ${pages(back.length)} back as before that change.`,
    restored: r.restored.length, skipped: r.skipped.length, orphaned: r.orphaned.length,
    pages: back.slice(0, MAX_SET_PATHS),
  };
}

export const setPageType: McpTool = {
  ...spec('cvl_set_page_type'),
  async run(ctx: ToolContext, args: Args) {
    const targets = ['pages', 'pattern', 'undo_batch'].filter((k) => given(args[k]));
    if (targets.length !== 1) {
      throw new ToolFailure('Give exactly one of pages (up to 100 pages), pattern ({"under": …} or {"like": …}) or undo_batch.', { code: 'bad_target' });
    }
    const actor = await appActor(ctx);
    if (targets[0] === 'pages') return setPages(ctx, args, actor);
    if (targets[0] === 'pattern') return setPattern(ctx, args, actor);
    return undo(ctx, args, actor);
  },
};

// ── your rules: the list, and removing one ──────────────────────────────

export const pageTypeRules: McpTool = {
  ...spec('cvl_page_type_rules'),
  async run(ctx: ToolContext) {
    const rules = await listRules(ctx.db, ctx.workspaceId);
    return {
      evidence: 'indexed' as const,
      counts: 'pages is how many pages each of your rules holds now: Confirmed, set by it.',
      rules: rules.map((r) => ({
        id: r.id,
        sentence: ruleSentenceText(r, r.customType?.name ?? null),
        type: r.type,
        type_name: PAGE_TYPE_NAMES[r.type],
        ...(r.customType ? { custom_type: r.customType } : {}),
        ...(r.kind === 'under' ? { under: r.pattern } : r.example ? { like: r.example } : {}),
        include_future: r.includeFuture,
        pages: r.pages,
        created_by: r.createdBy,
        ...(r.createdBy === 'app' && r.createdLabel ? { created_by_name: r.createdLabel } : {}),
        created_at: r.createdAt,
      })),
      total: rules.length,
    };
  },
};

export const removePageTypeRule: McpTool = {
  ...spec('cvl_remove_page_type_rule'),
  async run(ctx: ToolContext, args: Args) {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const gone = () => new ToolFailure('That is not one of your page type rules: it may already be gone. cvl_page_type_rules lists them.', { code: 'rule_not_found' });
    const actor = await appActor(ctx);
    const p = await previewRemoveRule(ctx.db, ctx.workspaceId, id);
    if (!p) throw gone();
    const head = {
      evidence: 'indexed' as const, id, sentence: ruleSentenceText(p), type: p.type, type_name: PAGE_TYPE_NAMES[p.type],
    };
    if (!applying(args)) {
      return {
        ...head, dry_run: true, applied: false,
        pages_held: p.pages, pages_reverted: p.reverted, pages_to_your_other_rule: p.reassigned,
        examples: p.examples.map((e) => ({
          path: e.path, type: e.type, type_name: PAGE_TYPE_NAMES[e.type], back_to: state(e.toStatus, e.toType), to_your_other_rule: e.toOtherRule,
        })),
        next: askFirst('cvl_remove_page_type_rule', args),
      };
    }
    const r = await removeRule(ctx.db, ctx.workspaceId, id, actor);
    if (r.status === 'not_found') throw gone();
    await tell(ctx, r.changed, r.batchId);
    return {
      ...head, dry_run: false, applied: true,
      pages_reverted: r.reverted.length, pages_to_your_other_rule: r.reassigned.length,
      pages: [...r.reverted, ...r.reassigned].sort().slice(0, MAX_SET_PATHS),
      undo: undoCall(r.batchId),
    };
  },
};
