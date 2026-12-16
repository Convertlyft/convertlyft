/**
 * WHAT EACH FORM IS FOR (Page types epic, slice PT25; owner ruling E1; the shared rules of PT24–PT27).
 *
 *   cvl_forms              reports:read  every distinct form of the site, its purpose, status and why line
 *   cvl_set_form_purpose   pages:write   the owner's correction: a PREVIEW unless the call says dry_run:false
 *
 * ONE IMPLEMENTATION: the store's own functions, the ones the Page types room's routes call
 * (apps/connect-server/lib/form-purpose-routes.ts) — listForms, previewSetFormPurpose, setFormPurpose.
 *
 * WHO. A write is the app's (set_by 'app', the token's api_tokens.id stored and never answered, its name
 * without " (connected app)"), and never overwrites a person's confirmation. Only a token sets forms.
 *
 * WHAT NEVER LEAVES: how a purpose was reached (the internal readings), the token's id, a person's id —
 * the PT18 forbidden-key scan runs on every answer in the tests. Evidence follows the status.
 */
import { CONNECTED_APP_SUFFIX } from '../../../../packages/db/src/api-tokens';
import { FORM_PURPOSES, FORM_PURPOSE_LABELS, type FormPurpose } from '../../../../packages/db/src/page-types/forms';
import { MAX_SET_FORMS, listForms, previewSetFormPurpose, setFormPurpose, type ListedForm } from '../../../../packages/db/src/page-types/form-store';
import type { AppActor } from '../../../../packages/db/src/page-types/store';
import type { PageTypeStatus } from '../../../../packages/db/src/page-types/types';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { STATUS_NAMES } from './page-types';

type Args = Record<string, unknown>;

const STATUSES: readonly PageTypeStatus[] = ['confirmed', 'estimated', 'needs_you', 'not_sorted'];
const ASK = 'Show the owner this preview and ask before applying. Apply only on their yes in this chat, with dry_run:false.';
const formsWord = (n: number) => `${n} ${n === 1 ? 'form' : 'forms'}`;
const evidenceOf = (s: PageTypeStatus) => (s === 'confirmed' ? 'indexed' : s === 'not_sorted' ? null : 'modelled');

function listOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || !v.every((x) => (allowed as readonly string[]).includes(x as string))) {
    throw new ToolFailure(`${name} takes a list of: ${allowed.join(', ')}.`, { code: `bad_${name}`, allowed });
  }
  return v as T[];
}

function formOf(f: ListedForm) {
  return {
    id: f.id,
    purpose: f.purpose,
    purpose_name: f.purpose ? FORM_PURPOSE_LABELS[f.purpose] : null,
    status: f.status,
    status_name: STATUS_NAMES[f.status],
    ...(f.status === 'needs_you' && f.candidates ? { candidates: f.candidates, candidate_names: f.candidates.map((c) => FORM_PURPOSE_LABELS[c]) } : {}),
    why: f.why,
    fields: f.fields,
    sends_to: f.sendsTo,
    adds_to_cart: f.addsToCart,
    on_pages: f.pageCount,
    pages: f.pages,
    counts_as_intent: f.countsAsIntent,
    set_by: f.setBy,
    ...(f.setBy === 'app' && f.setByName ? { set_by_name: f.setByName } : {}),
    evidence: evidenceOf(f.status),
  };
}

export const forms: McpTool = {
  ...spec('cvl_forms'),
  async run(ctx: ToolContext, args: Args) {
    const status = listOf(args.status, STATUSES, 'status');
    const purpose = listOf(args.purpose, FORM_PURPOSES, 'purpose');
    const path = typeof args.path === 'string' && args.path.trim() !== '' ? args.path.trim() : undefined;
    const all = await listForms(ctx.db, ctx.workspaceId);
    const scoped = path ? await listForms(ctx.db, ctx.workspaceId, { path }) : all;
    const rows = scoped.filter((f) => (!status || status.includes(f.status)) && (!purpose || (f.purpose !== null && purpose.includes(f.purpose))));
    const need = all.filter((f) => f.status === 'needs_you').length;
    return {
      evidence: 'indexed' as const,
      counts: 'Forms the last crawl of the site found. on_pages counts pages, not visits.',
      summary: {
        forms: all.length,
        by_status: STATUSES.map((s) => ({ status: s, name: STATUS_NAMES[s], forms: all.filter((f) => f.status === s).length })).filter((x) => x.forms > 0),
        by_purpose: FORM_PURPOSES.map((p) => ({ purpose: p, name: FORM_PURPOSE_LABELS[p], forms: all.filter((f) => f.purpose === p).length })).filter((x) => x.forms > 0),
      },
      forms: rows.map(formOf),
      total: rows.length,
      ...(need > 0 ? { next: [{ tool: 'cvl_set_form_purpose', why: `${formsWord(need)} ${need === 1 ? 'needs' : 'need'} you. Show the owner its fields, why and pages, ask what it is for, then preview with cvl_set_form_purpose (dry_run:true).` }] } : {}),
    };
  },
};

async function appActor(ctx: ToolContext): Promise<AppActor> {
  if (ctx.principal.kind !== 'pat') {
    throw new ToolFailure('Forms are set here by a connected app or a token, not from this seat.', { code: 'not_a_connected_app' });
  }
  const [row] = await ctx.db.query<{ id: string }>(
    'select id::text from api_tokens where token_id = $1 and workspace_id = $2',
    [ctx.principal.tokenId, ctx.workspaceId],
  );
  if (!row) throw new ToolFailure('This token is not one of this site’s.', { code: 'not_a_connected_app' });
  const name = ctx.principal.name;
  return { kind: 'app', tokenId: row.id, label: name.endsWith(CONNECTED_APP_SUFFIX) ? name.slice(0, -CONNECTED_APP_SUFFIX.length) : name };
}

const statusOf = (now: ReadonlyArray<{ status: PageTypeStatus }>) =>
  (now.length > 0 && now.every((x) => x.status === now[0]!.status) ? now[0]!.status : null);

export const setFormPurposeTool: McpTool = {
  ...spec('cvl_set_form_purpose'),
  async run(ctx: ToolContext, args: Args) {
    const ids = args.forms;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SET_FORMS || !ids.every((x) => typeof x === 'string' && x !== '' && x.length <= 128)) {
      throw new ToolFailure(`forms takes between 1 and ${MAX_SET_FORMS} form ids from cvl_forms.`, { code: 'bad_forms', most: MAX_SET_FORMS });
    }
    const back = args.back_to_estimate === true;
    if (back === (args.purpose !== undefined && args.purpose !== null)) {
      throw new ToolFailure('Give purpose, or back_to_estimate:true — one of the two.', { code: 'bad_purpose' });
    }
    if (!back && !(FORM_PURPOSES as readonly string[]).includes(args.purpose as string)) {
      throw new ToolFailure(`purpose must be one of: ${FORM_PURPOSES.join(', ')}.`, { code: 'bad_purpose', allowed: FORM_PURPOSES });
    }
    const purpose = back ? null : (args.purpose as FormPurpose);
    const actor = await appActor(ctx);
    const input = { ids: ids as string[], purpose, actor };
    const head = { evidence: 'indexed' as const, purpose, purpose_name: purpose ? FORM_PURPOSE_LABELS[purpose] : null };
    const sentence = (n: number) => (purpose ? `Set ${formsWord(n)} to ${FORM_PURPOSE_LABELS[purpose]}` : `Put ${formsWord(n)} back to the estimate`);
    if (args.dry_run !== false) {
      const p = await previewSetFormPurpose(ctx.db, ctx.workspaceId, input);
      const { fields: _fields, ...rest } = args;
      return {
        ...head, dry_run: true, applied: false, sentence: sentence(p.changes.length),
        would_change: p.changes.length, kept_confirmed: p.kept.length, unchanged: p.unchanged.length, not_found: p.missing,
        next: [{ tool: 'cvl_set_form_purpose', args_prefilled: { ...rest, dry_run: false }, why: ASK }],
      };
    }
    const r = await setFormPurpose(ctx.db, ctx.workspaceId, input);
    return {
      ...head, dry_run: false, applied: true, sentence: sentence(r.changed.length),
      changed: r.changed.length, forms: r.changed, kept_confirmed: r.kept.length, unchanged: r.unchanged.length, not_found: r.missing,
      // Back to the estimate: the status each form really went back to (one word when they all agree).
      ...(statusOf(r.now) ? { status: statusOf(r.now) } : {}),
      forms_now: r.now.map((x) => ({ id: x.id, status: x.status, purpose: x.purpose })),
      set_by: purpose ? 'app' as const : 'system' as const,
      ...(purpose ? { set_by_name: actor.label } : {}),
      undo: purpose && r.changed.length > 0
        ? { tool: 'cvl_set_form_purpose', args: { forms: r.changed, back_to_estimate: true, dry_run: false } }
        : null,
    };
  },
};
