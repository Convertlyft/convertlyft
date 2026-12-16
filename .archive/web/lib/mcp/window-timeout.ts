import { busyRetrySeconds } from '../../../../packages/db/src/driver';
import { captureSignalThrottled } from '../../../../packages/db/src/server-errors';
import { ToolFailure, type McpTool } from './registry';

/**
 * CVL-524: a windowed read that ran out of time (Vercel's 10 s query_timeout, "Query read timeout", or Postgres's own
 * statement timeout) answered 500 on both doors. Now:
 *  - over more than a day it is the window being too big for this site: window_too_large, with `try` = half the
 *    span (at least a day) ending where the asked window ends, as shop-journey.ts answers;
 *  - over a day or less no smaller window exists, so it is the database being slow right now: busy, 503, retry;
 *  - either way it is captured, as a warning (digest, never a page): tool.window_timeout, with the tool and span.
 * Null for anything else: a tool with no window, or any other error, still fails as ours.
 * With no `from`, the tool's own default window, read from its `from` description: "Omit (both from and to) for all
 * time" is all time, "Defaults to N days ago" / "Default: N days ago" is N days; a window_handle alone (on a tool that
 * takes one) is the handle's window, so it is told to pass from and to. 564 checks every published tool's wording.
 */
const DAY = 86_400_000;
const isTimeout = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '57014'
  || /Query read timeout|statement timeout/.test(String((error as { message?: unknown } | null)?.message ?? ''));
const day = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null);
const shift = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export function windowTimeoutRefusal(service: 'mcp' | 'tools', tool: McpTool, args: Record<string, unknown>, error: unknown): ToolFailure | null {
  const fromSpec = (tool.inputSchema?.properties as Record<string, { description?: unknown }> | undefined)?.from;
  if (!fromSpec || !isTimeout(error)) return null;
  const to = day(args.to) ?? new Date().toISOString().slice(0, 10);
  const from = day(args.from);
  const said = String(fromSpec.description ?? '');
  const handle = from === null && typeof args.window_handle === 'string' && 'window_handle' in (tool.inputSchema?.properties ?? {});
  // CVL-863 C2: all_time: true asks for all time by name, whatever the tool's default is.
  const allTime = from === null && !handle && (args.all_time === true || /omit (?:both from and to )?for all time/i.test(said));
  const defaultDays = allTime ? null : Number(/defaults?(?: to|:) ?(\d+) days ago/i.exec(said)?.[1]) || null;
  // No from: the default's own length when the tool says it; else (all time, a handle) a week ending at `to` is the ask.
  const days = from !== null ? Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1) : handle ? null : defaultDays;
  const busy = days !== null && days <= 1;
  captureSignalThrottled(service, 'tool.window_timeout', { tool: tool.name, days, busy }, { warning: true, key: tool.name });
  if (busy) {
    return new ToolFailure(
      `${tool.name} could not read even one day (${from ?? to}) in time just now: the database is busy, and no smaller window exists. Try again in a minute.`,
      { code: 'busy', http_status: 503, retry_after_seconds: 60 },
    );
  }
  const fewer = days === null ? 7 : Math.max(1, Math.floor(days / 2));
  const fits = { from: shift(to, -(fewer - 1)), to };
  const over = from !== null ? `from ${from} to ${to}` : handle ? 'over the window its window_handle names'
    : allTime ? (args.all_time === true ? 'over all time' : 'over all time, its default') : 'over its default window';
  return new ToolFailure(
    `${tool.name} could not be read in time ${over} on a site this busy. Ask for fewer days${handle ? ', with from and to instead of the handle' : ''}: from=${fits.from}&to=${fits.to}.`,
    { code: 'window_too_large', try: fits },
  );
}

/**
 * CVL-522: whatever is left of a read that ran out of time (a tool with no window, or one CVL-524's refusal above
 * did not take) or found the pool full is the database being busy, never a fault on our side: 503 with the seconds
 * to wait (busyRetrySeconds), captured as a warning, tool.busy. Null for anything else: a real fault stays a 500.
 */
export function busyRefusal(service: 'mcp' | 'tools', tool: McpTool, error: unknown): ToolFailure | null {
  const wait = busyRetrySeconds(error);
  if (wait === null) return null;
  captureSignalThrottled(service, 'tool.busy', { tool: tool.name, wait }, { warning: true, key: tool.name });
  return new ToolFailure(
    `${tool.name} could not be read just now: the database is busy. Try again in ${wait} seconds.`,
    { code: 'busy', http_status: 503, retry_after_seconds: wait },
  );
}
