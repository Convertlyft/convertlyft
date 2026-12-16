/**
 * THE ERRORS ROOM ON THE MCP DOOR (docs/design/errors-room-2026-09-25.md §7.4, §10, §11 door 1; Task 15).
 *
 *   cvl_error_brief        issues:read   the brief for one error — the same payload the room's detail
 *                                        page and its signed link hand out (`error-detail.ts`), so the
 *                                        agent inside the owner's builder reads exactly what they read
 *   cvl_error_fix_shipped  issues:write  "the fix is live": `markErrorFixed(…, 'mcp')`, the fourth way the
 *                                        "stayed fixed" clock starts (§7.4). Earliest marker wins.
 *
 * Both take the short ref every rendering prints (`CVL-E` + 8 hex, Ruling R3) or the fingerprint.
 *
 * WHO MAY WRITE. `issues:write` is exercised under the `tasks` right (`rightForWriteScope`), the right the
 * room's own "It's live" button demands. The principal withholds it from a seat without that right, so a
 * member's token holding the scope is refused before `run` (`member_cannot_write`); in production the
 * archived door re-checks the seat on every write call (`.archive/web/lib/mcp/transport.ts`). THIS door
 * (`dispatch.ts`) never runs a `write`-class tool at all and drafts it instead — `run` below is what the
 * catalogue bridge calls.
 *
 * SET ASIDE IS SAID, NOT HIDDEN (Ruling R9): a brief asked for by name is returned, but a set-aside error
 * is labelled as not the site's problem, so an agent does not report it as one; the brief carries the
 * room's own action and note (`doorsAction`). A fix is never recorded on a set-aside error, nor on a
 * group merged into another — the refusal names the target (fix round 1).
 */
import { PUBLIC_LANE } from '../../../../packages/db/src/error-lane';
import { sentenceSources } from '../../../../packages/db/src/fix-brief';
import { composeIssueDetail, resolveIssueRef } from '../../../../packages/db/src/error-detail';
import { doorsAction, isSetAsideIssue, ownerSourceFields } from '../../../../packages/db/src/error-doors';
import type { ErrorOwner } from '../../../../packages/db/src/error-owner';
import { markErrorFixed } from '../../../../packages/db/src/error-triage';
import { ToolFailure, spec, type McpTool, type ToolContext } from '../registry';

const NOT_FOUND = 'no error with that ref or fingerprint in this workspace. Call cvl_issues_list to see the ones that exist.';

/** The fingerprint the caller meant, or a refusal a model can act on. */
async function issueFrom(ctx: ToolContext, args: Record<string, unknown>, tool: string): Promise<string> {
  const found = await resolveIssueRef(ctx.db, ctx.workspaceId, args);
  if (found.ok) return found.fingerprint;
  switch (found.reason) {
    case 'missing':
      throw new ToolFailure(
        `${tool} needs the error's ref (like CVL-Ea1b2c3d4) or its fingerprint. Call cvl_issues_list — every row carries its fingerprint.`,
        { code: 'missing_argument', argument: 'ref', from_tool: 'cvl_issues_list' },
      );
    case 'bad_ref':
      throw new ToolFailure('a ref is CVL-E followed by 8 characters, like CVL-Ea1b2c3d4. Send that, or the fingerprint.', {
        code: 'bad_ref', argument: 'ref',
      });
    case 'ambiguous':
      throw new ToolFailure('more than one error in this workspace starts with that ref. Send the fingerprint instead — cvl_issues_list carries it.', {
        code: 'ambiguous_ref', argument: 'ref', from_tool: 'cvl_issues_list',
      });
    default:
      throw new ToolFailure(NOT_FOUND, { code: 'not_found', from_tool: 'cvl_issues_list' });
  }
}

const SET_ASIDE_NOTE =
  'This error is not a problem — Convertlyft’s own code, a browser or its extensions, the network, or one the owner marked not a problem — so it is not counted as one of the site’s problems. The brief is here because it was asked for by name.';

export const errorBrief: McpTool = {
  ...spec('cvl_error_brief'),
  async run(ctx, args) {
    const fingerprint = await issueFrom(ctx, args, 'cvl_error_brief');
    // `scrape: {}` — the site's own public source map, through the SSRF guard's default resolver.
    // Owner 2026-10-16: API and MCP count UTC days on every site (the room counts the site's report zone).
    const detail = await composeIssueDetail(ctx.db, ctx.workspaceId, fingerprint, { nowMs: Date.now(), scrape: {}, zone: 'UTC' });
    if (!detail) throw new ToolFailure(NOT_FOUND, { code: 'not_found', from_tool: 'cvl_issues_list' });
    const { issue, brief, renderings } = detail;
    // What the room itself offers (fix round 1, promoted a): "bring it back" for a set-aside error, and
    // §11's sentence for a 5xx on the owner's own server — the same `doorsAction` the detail page reads.
    const { action, note } = doorsAction({
      kind: issue.kind, owner: issue.owner, status: issue.status, requestStatus: detail.latestEvent?.requestStatus ?? null,
    });
    const said = issue.setAside ? SET_ASIDE_NOTE : note;
    return {
      evidence: 'measured',
      ref: issue.ref,
      fingerprint: issue.fingerprint,
      kind: issue.kind,
      owner: issue.owner,
      // Final review, item 7: who placed the owner — Jev's placement is an estimate, and says so.
      ...ownerSourceFields(issue.ownerSource),
      status: issue.status,
      window: detail.counts.window,
      set_aside: issue.setAside,
      action,
      ...(said ? { note: said } : {}),
      // CVL-388 S21: the room's lane and how sure we are, and every sentence labelled by where it comes from.
      lane: PUBLIC_LANE[issue.lane],
      how_sure: issue.howSure,
      sentences: sentenceSources(brief),
      brief,
      renderings: {
        ai_short: renderings.aiShort,
        ai_full: renderings.aiFull,
        ticket: renderings.ticket,
        app_maker: renderings.appMaker,
      },
    };
  },
};

export const errorFixShipped: McpTool = {
  ...spec('cvl_error_fix_shipped'),
  async run(ctx, args) {
    const fingerprint = await issueFrom(ctx, args, 'cvl_error_fix_shipped');
    // Fix round 1, promoted b: a clock only starts on one of the site's problems. A set-aside error is
    // not one (bring it back first), and a merged group's events count into its target — so is the fix.
    const [row] = await ctx.db.query<{ owner: ErrorOwner; status: string; merged_into: string | null }>(
      `SELECT owner, status, merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`,
      [ctx.workspaceId, fingerprint],
    );
    if (!row) throw new ToolFailure(NOT_FOUND, { code: 'not_found', from_tool: 'cvl_issues_list' });
    if (isSetAsideIssue(row)) {
      throw new ToolFailure(
        'that error is not a problem, so it is not one of the site’s problems and there is no fix to start counting. Nothing was recorded. The owner can bring it back in the Errors room first.',
        { code: 'issue_set_aside', fingerprint, owner: row.owner, status: row.status },
      );
    }
    if (row.merged_into) {
      const intoRef = `CVL-E${row.merged_into.toLowerCase().slice(0, 8)}`;
      throw new ToolFailure(
        `that error was merged into ${intoRef}, and its events count there. Nothing was recorded — report the fix on ${intoRef}.`,
        { code: 'issue_merged', fingerprint, into: row.merged_into, into_ref: intoRef },
      );
    }
    const at = new Date().toISOString();
    const stored = await markErrorFixed(ctx.db, ctx.workspaceId, fingerprint, 'mcp', at);
    if (stored === null) throw new ToolFailure(NOT_FOUND, { code: 'not_found', from_tool: 'cvl_issues_list' });
    // The marker in force, which is an EARLIER one when a fix was already reported (earliest wins).
    const fixMarkedAt = new Date(stored as string | Date).toISOString();
    const started = fixMarkedAt === at;
    return {
      evidence: 'indexed',
      ref: `CVL-E${fingerprint.toLowerCase().slice(0, 8)}`,
      fingerprint,
      fix_marked_at: fixMarkedAt,
      clock: started ? 'started' : 'already_running',
      note: started
        ? 'Recorded. The check on whether it stayed fixed counts from now, and only visits that began after this moment count.'
        : `A fix for this error was already reported at ${fixMarkedAt}, and the earliest report stands. Nothing changed.`,
    };
  },
};
