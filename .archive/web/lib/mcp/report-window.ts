import { defaultWindow } from '../../../../apps/mcp-server/lib/registry';

/**
 * CVL-863 C2 (owner GO 10 Nov, Q#21d): the window a report tool on this door asks buildReportScope for.
 *
 * No window_handle, from or to: the last 30 days, whole UTC days, the same window every catalogue tool falls back to
 * (apps/mcp-server defaultWindow); the tool names it on its answer's window (`default: 'last_30_days'`). All time was
 * [removed when published: a note that named a real site or a private business detail]
 * `all_time: true`, refused beside dates or a handle (two answers to one question, never one silently preferred).
 * A `to` alone keeps its meaning: from the first retained event up to `to`. The HTTP API is not changed.
 */
export const ALL_TIME_PROPERTY = {
  type: 'boolean',
  description: 'true reads every retained day (all time) instead of the last 30 days. Send it without from, to or window_handle.',
} as const;

/** The `from` description's sentence. "Defaults to N days ago" is the phrase window-timeout.ts reads a default from. */
export const NO_DATES_WORDS = 'Omit from and to (and window_handle) and it defaults to 30 days ago, whole UTC days: the answer’s window then says default: last_30_days. all_time: true reads every retained day.';

export type WindowAsk =
  | { ok: true; params: URLSearchParams; defaulted: boolean }
  | { ok: false; error: string };

export function reportWindowParams(args: Record<string, unknown>, keys: readonly string[]): WindowAsk {
  const params = new URLSearchParams();
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value !== '') params.set(key, value);
  }
  const dated = ['window_handle', 'from', 'to'].some((k) => params.has(k));
  if (args.all_time === true) {
    return dated
      ? { ok: false, error: 'all_time reads every retained day, so it goes without from, to or window_handle. Send one or the other.' }
      : { ok: true, params, defaulted: false };
  }
  if (dated) return { ok: true, params, defaulted: false };
  const last30 = defaultWindow();
  params.set('from', last30.from);
  params.set('to', last30.to);
  return { ok: true, params, defaulted: true };
}
