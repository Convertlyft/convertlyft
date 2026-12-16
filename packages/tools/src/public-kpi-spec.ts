/**
 * CVL-649 S5.2 — the PUBLIC cvl_kpi's words and arguments: production's door (.archive/web/lib/mcp/registry.ts) lists
 * them, and Ask's loop shows them to the model, because Ask's door calls that tool. The catalogue's own cvl_kpi
 * (server-tools.ts, the twin, until CVL-737) keeps its own spec.
 */
export const PUBLIC_KPI_SPEC = {
  title: 'Key figures for a window',
  description:
    'Visitors, visits, the share of visits that bought or got in touch (conversion rate), revenue by currency, median engaged time and site health for a window — the dashboard header’s figures, from the same code. Days are UTC unless the window names another zone; the dashboard counts the site’s. Every figure is an object, never a bare number: read "state" first. When state is "ok" it carries "value", a rendered "display", and its own "previous" and "delta" so you never divide; when state is anything else there is NO "value" key at all and "reason" is a sentence you can show a person. A non-ok figure means the number does not exist for this workspace or this range — never that it is zero. Pass from/to once, then present the returned window.handle on later calls so the whole chain reads one window. Visits are counted on the day they started, as on Home, so a visit that runs past midnight counts on its first day; the crash-free rate counts visits with an unhandled error. A window too large to count with a source or campaign filter or with part days on a busy site is refused as window_too_large: ask for whole days without the filter, or fewer days. home: Home’s four figures — Visits, the result, its rate and From Google — with the result word for the site’s type, and visits by device.',
  inputSchema: {
    type: 'object',
    properties: {
      window_handle: {
        type: 'string',
        description:
          'The handle from an earlier call in this chain. Present it and you get that call’s exact window and data_complete_through back. Takes precedence over from/to.',
      },
      from: {
        type: 'string',
        // CVL-193. "ISO 8601" alone reads as permission to send `2026-01-01`,
        // and the eval watched a model do exactly that and spend a round-trip
        // on the 400. A date is a valid ISO 8601 date and not a valid
        // timestamp, so the description names the shape instead of the family.
        description:
          'Start of the window, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone (2026-01-01) means the start of that day, UTC. Omit from and to (and window_handle) and it defaults to 30 days ago, whole UTC days: the answer’s window then says default: last_30_days. all_time: true reads every retained day.',
      },
      to: {
        type: 'string',
        description:
          'End of the window, same full-timestamp shape: 2026-01-10T23:59:59Z. A date alone means the end of that day, UTC. Omit for now.',
      },
      // CVL-863 C2 (owner, 10 Nov): all time by name; the same words as .archive/web/lib/mcp/report-window.ts ALL_TIME_PROPERTY.
      all_time: { type: 'boolean', description: 'true reads every retained day (all time) instead of the last 30 days. Send it without from, to or window_handle.' },
      source: { type: 'string', description: 'Restrict to one utm_source a visit carried, e.g. google. A source no visit carried is refused with the ones that did; a channel such as paid is not a source.' },
      campaign: { type: 'string', description: 'Restrict to one campaign.' },
    },
  },
} satisfies { title: string; description: string; inputSchema: { type: 'object'; properties: Record<string, unknown> } };
