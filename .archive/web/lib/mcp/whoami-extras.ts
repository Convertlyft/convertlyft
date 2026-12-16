import { getDb } from '@convertlyft/db';
import { readUsage } from '../../../../packages/db/src/usage';
import { scansRemaining } from '../../../../packages/db/src/public-door-limits';
import { trialFor } from '../../../../packages/db/src/plan-overrides';
import { holdsScope } from './scopes';
import { PUBLIC_SKILLS } from './skills.gen';
import type { McpTool, ToolContext } from './registry';

/**
 * Backlog #112 — what `cvl_whoami` adds so an agent can see its limits before a
 * call refuses it. Every figure is read, none computed here:
 *
 *   daily_limit       the site's paid-work limit today as a share — the same
 *                     read as cvl_usage (packages/db/src/usage.ts)
 *   credits           always null, as is credits_note (CVL-448: credits are a
 *                     hidden cost meter; the keys stay as contract)
 *   public_scans      new public scans left today for this workspace (#93)
 *   tools_blocked_by_scope   each scope this credential lacks, with the tools
 *                     that need it, so the fix is one look away
 *   skills_blocked_by_scope  CVL-446 #2: each skill that names a tool needing a
 *                     scope this credential lacks, with those scopes; every
 *                     named tool counts, optional steps included
 *   trial             CVL-388 S36a: a running plan trial (plan, visits step, ends_at,
 *                     days_left), or null
 */
export async function whoamiExtras(ctx: ToolContext, tools: readonly McpTool[]) {
  const db = (await getDb()).rawDriver();
  const [usage, scans, trial] = await Promise.all([
    readUsage(db as never, ctx.workspaceId, { credits: false }),
    scansRemaining(db as never, `ws:${ctx.workspaceId}`),
    trialFor(db as never, ctx.workspaceId).catch(() => null),
  ]);

  const blocked: Record<string, string[]> = {};
  for (const tool of tools) {
    for (const scope of tool.scopes) {
      if (!holdsScope(ctx.scopes, scope)) (blocked[scope] ??= []).push(tool.name);
    }
  }

  const scopesOf = new Map(tools.map((t) => [t.name, t.scopes]));
  const skillsBlocked: Record<string, string[]> = {};
  for (const skill of PUBLIC_SKILLS) {
    const named = new Set(skill.files['SKILL.md']?.match(/\bcvl_[a-z_]+/g) ?? []);
    const missing = new Set<string>();
    for (const name of named) for (const scope of scopesOf.get(name) ?? []) if (!holdsScope(ctx.scopes, scope)) missing.add(scope);
    if (missing.size > 0) skillsBlocked[skill.name] = [...missing].sort();
  }

  return {
    daily_limit: usage.daily_limit,
    credits: null,
    credits_note: null,
    public_scans: scans === null ? null : { per_day: scans.limit, remaining_today: scans.remaining, counted: 'per workspace' },
    tools_blocked_by_scope: blocked,
    skills_blocked_by_scope: skillsBlocked,
    trial,
  };
}
