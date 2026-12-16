/**
 * CVL-889 S6: cvl_funnel_stopped — Funnels' "Who stopped here?" (S5) for a connected app.
 *
 * THE COUNT IS cvl_funnel_report's OWN ANSWER (its run, on the same arguments): the step's visits minus the next
 * step's, with its window, device, stored days and refusals, so the two tools cannot give two numbers.
 * THE LIST IS S5's READ (apps/web funnel-stopped.mjs readStopped over buildFunnelStoppedSql, the funnel's own chain),
 * on the steps cvl_funnel_report counted (namedFunnel), zoned as it counts them.
 */
import { STOPPED_BUDGET_MS, readStopped } from '../../../web/funnel-stopped.mjs';
import { zoned } from '../../../web/report-tz-sql.mjs';
import { ToolFailure, spec, type McpTool } from '../registry';
import { funnelReport, namedFunnel } from './behaviour';

type ReportStep = { position: number; event: string | null; visits: number | null };
type Report = {
  window: { from: string; to: string; time_zone: string };
  device: string;
  funnel: { kind?: string } | null;
  counted_from?: string;
  warning?: string;
  steps: ReportStep[];
};
type Row = {
  id: string; startedAt: string; device: string | null; channel: string | null; utmSource: string | null;
  entryPath: string | null; hasReplay: boolean | null; converted: boolean | null; pages: number | null;
};

export const funnelStopped: McpTool = {
  ...spec('cvl_funnel_stopped'),
  async run(ctx, args) {
    const { step, cursor, ...reportArgs } = args;
    const report = (await funnelReport.run(ctx, reportArgs)) as Report;
    if (report.funnel?.kind === 'stage_model') {
      throw new ToolFailure('A stage model counts its stages in any order, so nobody "stops" between two of them. Name a steps funnel (cvl_funnels_list) or give steps.', { code: 'stage_model' });
    }
    const last = report.steps.length;
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 1 || step >= last) {
      throw new ToolFailure(`step is the step they stopped at, a whole number from 1 to ${last - 1} for this ${last}-step funnel: they did it and not the next one.`, { code: 'bad_step' });
    }
    const named = await namedFunnel(ctx, reportArgs);
    if ('stage' in named) throw new Error('stage model'); // unreachable: refused above; narrows the type
    let page;
    try {
      page = await readStopped((q: string, p: unknown[]) => ctx.db.query(zoned(q, report.window.time_zone), p), {
        ws: ctx.workspaceId, from: report.window.from, to: report.window.to, steps: named.steps,
        device: typeof args.device === 'string' && args.device.trim() ? args.device.trim() : undefined,
        at: step, cursor: typeof cursor === 'string' && cursor !== '' ? cursor : null, deadline: Date.now() + STOPPED_BUDGET_MS,
      });
    } catch (error) {
      if ((error as Error).message === 'bad cursor') {
        throw new ToolFailure('cursor is the next_cursor of the page before, sent back as given, with the same funnel, step, device and window.', { code: 'bad_cursor' });
      }
      throw error;
    }
    const visits = (page.sessions as Row[]).map((s) => ({
      session_id: s.id, started_at: s.startedAt, device: s.device ?? null, channel: s.channel ?? null, utm_source: s.utmSource ?? null,
      landing_page: s.entryPath ?? null, recording_held: s.hasReplay === true, converted: s.converted === true, pages: s.pages ?? null,
    }));
    const at = report.steps[step - 1]!;
    const then = report.steps[step]!;
    return {
      evidence: 'measured',
      window: report.window,
      device: report.device,
      funnel: report.funnel,
      step: { position: step, event: at.event, next: { position: step + 1, event: then.event } },
      count: (at.visits ?? 0) - (then.visits ?? 0),
      counts: 'visits that did this step and not the next one, as cvl_funnel_report counts them: each visit’s own journey, in order, on the day it started.',
      ...(report.counted_from
        ? { counted_from: report.counted_from, note: 'The count is from the stored days; the list is read now, so a visit marked since then (as a likely bot, or as one of the owner’s own) can be in one and not the other.' }
        : {}),
      ...(report.warning ? { warning: report.warning } : {}),
      visits,
      truncated: page.next !== null,
      next_cursor: page.next,
      ...(page.unread.length > 0
        ? { unread_days: page.unread, limit: 'The days in unread_days could not be read in time, so their visits are not in this list. That is not nobody.' }
        : {}),
      ...(visits.length > 0
        ? { next: [{ tool: 'cvl_replay_moment', args_prefilled: { session_id: visits[0]!.session_id }, why: 'What happened in the first visit above, in order: pages, clicks and errors around the first moment it got stuck.' }] }
        : {}),
    };
  },
};
