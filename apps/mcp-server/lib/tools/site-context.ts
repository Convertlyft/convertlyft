/**
 * CVL-878: cvl_site_context, the site's context (migration 0228) as the owner wrote it on the SEO room's Context
 * screen (apps/web seo-site-context.mjs). The fields are the screen's own (SITE_CONTEXT_KEYS, held to site-context.js
 * by apps/web/tests/seo-site-context.test.ts), so the screen, the store and this read cannot disagree about them.
 *
 * NOTHING IS WRITTEN FOR THE OWNER, here either: an empty field is null and named in `empty`, never guessed.
 * NO NUMBER-TYPED VALUE in the answer, so it gets no receipt (receipt.ts wantsReceipt) and cvl_check_claim can
 * never check a figure against the owner's words. tests/site-context-tool.test.ts holds both.
 *
 * cvl_set_site_context (slice B) is the write: a preview unless confirm: true, the fields given and no others, under
 * the seat rule of the screen's own save (the experiments right). The door holds that rule first: it withholds
 * seo:write from a seat without the right (principal.ts, member_cannot_write), preview and save alike; the save asks
 * again here, as cvl_set_capture does. The words stay the owner's: the tool's description tells the app to save
 * only what the owner said and agreed to.
 */
import { SITE_CONTEXT_KEYS as KEYS, SITE_CONTEXT_MAX } from '../../../../packages/tools/src/site-context-tool-specs';
import { spec, ToolFailure, type McpTool } from '../registry';
import { seatRefusal } from './seo-research';

const READ_SQL = `select ${KEYS.join(', ')}, updated_at from seo_site_context where workspace_id = $1`;

const NOTE = 'The owner’s own words about the site, as saved. Convertlyft filled none of this in and checked none of it: '
  + 'use it to fit advice and copy to the business, and treat a figure inside it as the owner’s claim, never as a count from this site.';
const NOTE_EMPTY = 'The owner has not written anything about this site yet. Nothing is filled in for them: say it is empty, '
  + 'and work from the measured reads.';

export const siteContextTool: McpTool = {
  ...spec('cvl_site_context'),
  async run(ctx) {
    const [row] = await ctx.db.query<Record<string, unknown>>(READ_SQL, [ctx.workspaceId]);
    const fields = Object.fromEntries(KEYS.map((key) => [key, String(row?.[key] ?? '').trim() || null]));
    const empty = KEYS.filter((key) => fields[key] === null);
    const at = row?.updated_at;
    return {
      evidence: 'indexed',
      saved: Boolean(row),
      updated_at: at == null ? null : new Date(at as string | Date).toISOString(),
      ...fields,
      empty,
      note: empty.length === KEYS.length ? NOTE_EMPTY : NOTE,
      where: 'SEO › Settings',
    };
  },
};

type Key = (typeof KEYS)[number];
const saved = (row: Record<string, unknown> | undefined, key: Key) => String(row?.[key] ?? '').trim() || null;

export const setSiteContextTool: McpTool = {
  ...spec('cvl_set_site_context'),
  async run(ctx, args) {
    const given = KEYS.filter((key) => args?.[key] !== undefined);
    if (given.length === 0) {
      throw new ToolFailure(`Nothing to change: give at least one of ${KEYS.join(', ')}.`, { code: 'nothing_to_change', http_status: 400 });
    }
    for (const key of given) {
      const value = args[key];
      if (typeof value !== 'string' || value.trim().length > SITE_CONTEXT_MAX) {
        throw new ToolFailure(`${key} must be text of at most ${SITE_CONTEXT_MAX.toLocaleString('en-US')} characters.`, { code: 'bad_context', field: key, http_status: 400 });
      }
    }
    const confirm = args?.confirm === true;
    if (confirm) {
      const refused = await seatRefusal(ctx, 'experiments');
      if (refused) {
        throw new ToolFailure(`Nothing was saved: ${refused} on the seat that made this connection.`, {
          code: 'missing_right', required_right: 'experiments', http_status: 403,
        });
      }
    }
    const [row] = await ctx.db.query<Record<string, unknown>>(READ_SQL, [ctx.workspaceId]);
    const wanted = (key: Key) => (args[key] as string).trim() || null;
    const changed = given.filter((key) => saved(row, key) !== wanted(key));
    if (confirm && changed.length > 0) {
      // Column names are KEYS, never a caller's text. Only the changed fields are written, so a save from the screen
      // to another field in the same minute is kept.
      await ctx.db.query(
        `insert into seo_site_context (workspace_id, ${changed.join(', ')}, updated_at)
         values ($1, ${changed.map((_, i) => `$${i + 2}`).join(', ')}, now())
         on conflict (workspace_id) do update set ${changed.map((key) => `${key} = excluded.${key}`).join(', ')}, updated_at = now()`,
        [ctx.workspaceId, ...changed.map((key) => wanted(key) ?? '')],
      );
    }
    return {
      evidence: 'indexed',
      status: confirm ? 'saved' : 'preview',
      changed,
      before: Object.fromEntries(changed.map((key) => [key, saved(row, key)])),
      after: Object.fromEntries(changed.map((key) => [key, wanted(key)])),
      message: changed.length === 0 ? 'Nothing changes: this is what is saved already.'
        : confirm ? 'Saved. Drafts and connected AI apps read it from now on.'
        : 'Nothing was saved. Show the owner before and after, and save with confirm: true only after they said yes to this change.',
      where: 'SEO › Settings',
    };
  },
};
