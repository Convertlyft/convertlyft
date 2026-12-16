/**
 * WHAT THE SITE'S OWN EVENTS MEAN (Page types epic, slice PT26; owner ruling E2; the shared rules of PT24–PT27).
 *
 *   cvl_event_meanings     reports:read  every custom event key, its meaning, status and why line
 *   cvl_set_event_meaning  pages:write   the owner's correction: a PREVIEW unless the call says dry_run:false
 *
 * ONE IMPLEMENTATION: the store's own functions, the ones the Analytics room's routes call
 * (apps/connect-server/lib/event-meaning-routes.ts) — listMeanings, previewSetMeaning, setMeaning.
 *
 * WHO. A write is the app's (set_by 'app', the token's api_tokens.id stored and never answered, its name
 * without " (connected app)"), and never overwrites a person's confirmation. Only a token sets meanings.
 *
 * WHAT NEVER LEAVES: how a meaning was reached (the internal readings), the token's id, a person's id —
 * the PT18 forbidden-key scan runs on every answer in the tests. Evidence follows the status.
 */
import { CONNECTED_APP_SUFFIX } from '../../../../packages/db/src/api-tokens';
import { EVENT_MEANINGS, EVENT_MEANING_LABELS, MAX_KEY_STORED, type EventMeaning } from '../../../../packages/db/src/event-meaning';
import { MAX_SET_MEANINGS, MEANING_WINDOW_DAYS, listMeanings, previewSetMeaning, readScan, setMeaning, type ListedMeaning } from '../../../../packages/db/src/event-meaning-store';
import type { AppActor } from '../../../../packages/db/src/page-types/store';
import type { PageTypeStatus } from '../../../../packages/db/src/page-types/types';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { STATUS_NAMES } from './page-types';

type Args = Record<string, unknown>;

const STATUSES: readonly PageTypeStatus[] = ['confirmed', 'estimated', 'needs_you', 'not_sorted'];
const ASK = 'Show the owner this preview and ask before applying. Apply only on their yes in this chat, with dry_run:false.';
const eventsWord = (n: number) => `${n} ${n === 1 ? 'event' : 'events'}`;
const evidenceOf = (s: PageTypeStatus) => (s === 'confirmed' ? 'indexed' : s === 'not_sorted' ? null : 'modelled');

function listOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || !v.every((x) => (allowed as readonly string[]).includes(x as string))) {
    throw new ToolFailure(`${name} takes a list of: ${allowed.join(', ')}.`, { code: `bad_${name}`, allowed });
  }
  return v as T[];
}

function eventOf(m: ListedMeaning) {
  return {
    name: m.key,
    meaning: m.meaning,
    meaning_name: m.meaning ? EVENT_MEANING_LABELS[m.meaning] : null,
    status: m.status,
    status_name: STATUS_NAMES[m.status],
    ...(m.status === 'needs_you' && m.candidates ? { candidates: m.candidates, candidate_names: m.candidates.map((c) => EVENT_MEANING_LABELS[c]) } : {}),
    why: m.why,
    visits: m.visits,
    events: m.events,
    set_by: m.setBy,
    ...(m.setBy === 'app' && m.setByName ? { set_by_name: m.setByName } : {}),
    evidence: evidenceOf(m.status),
  };
}

export const eventMeanings: McpTool = {
  ...spec('cvl_event_meanings'),
  async run(ctx: ToolContext, args: Args) {
    const status = listOf(args.status, STATUSES, 'status');
    const meaning = listOf(args.meaning, EVENT_MEANINGS, 'meaning');
    const all = await listMeanings(ctx.db, ctx.workspaceId);
    const rows = all.filter((m) => (!status || status.includes(m.status)) && (!meaning || (m.meaning !== null && meaning.includes(m.meaning))));
    const need = all.filter((m) => m.status === 'needs_you').length;
    const scan = await readScan(ctx.db, ctx.workspaceId);
    const days = scan?.windowDays ?? MEANING_WINDOW_DAYS;
    return {
      evidence: 'indexed' as const,
      window_days: days,
      read_at: scan?.readAt ?? null,
      window_from: scan?.windowFrom ?? null,
      window_to: scan?.windowTo ?? null,
      // [removed when published: a note that named a real site or a private business detail]
      time_zone: scan?.timeZone ?? null,
      site_visits: scan?.siteVisits ?? null,
      counts: `Events the site sent of its own on the ${days} whole days window_from to window_to, in time_zone (the site's report zone). visits counts visits (of site_visits, every visit any of the site's events touched in that window), events counts times sent.`,
      summary: {
        events: all.length,
        by_status: STATUSES.map((s) => ({ status: s, name: STATUS_NAMES[s], events: all.filter((m) => m.status === s).length })).filter((x) => x.events > 0),
        by_meaning: EVENT_MEANINGS.map((m) => ({ meaning: m, name: EVENT_MEANING_LABELS[m], events: all.filter((x) => x.meaning === m).length })).filter((x) => x.events > 0),
      },
      events: rows.map(eventOf),
      total: rows.length,
      ...(need > 0 ? { next: [{ tool: 'cvl_set_event_meaning', why: `${eventsWord(need)} ${need === 1 ? 'needs' : 'need'} you. Show the owner its name, why and visits, ask what it means, then preview with cvl_set_event_meaning (dry_run:true).` }] } : {}),
    };
  },
};

async function appActor(ctx: ToolContext): Promise<AppActor> {
  if (ctx.principal.kind !== 'pat') {
    throw new ToolFailure('Event meanings are set here by a connected app or a token, not from this seat.', { code: 'not_a_connected_app' });
  }
  const [row] = await ctx.db.query<{ id: string }>(
    'select id::text from api_tokens where token_id = $1 and workspace_id = $2',
    [ctx.principal.tokenId, ctx.workspaceId],
  );
  if (!row) throw new ToolFailure('This token is not one of this site’s.', { code: 'not_a_connected_app' });
  const name = ctx.principal.name;
  return { kind: 'app', tokenId: row.id, label: name.endsWith(CONNECTED_APP_SUFFIX) ? name.slice(0, -CONNECTED_APP_SUFFIX.length) : name };
}

export const setEventMeaningTool: McpTool = {
  ...spec('cvl_set_event_meaning'),
  async run(ctx: ToolContext, args: Args) {
    const keys = args.events;
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SET_MEANINGS || !keys.every((x) => typeof x === 'string' && x !== '' && x.length <= MAX_KEY_STORED)) {
      throw new ToolFailure(`events takes between 1 and ${MAX_SET_MEANINGS} event names from cvl_event_meanings.`, { code: 'bad_events', most: MAX_SET_MEANINGS });
    }
    const back = args.back_to_estimate === true;
    if (back === (args.meaning !== undefined && args.meaning !== null)) {
      throw new ToolFailure('Give meaning, or back_to_estimate:true — one of the two.', { code: 'bad_meaning' });
    }
    if (!back && !(EVENT_MEANINGS as readonly string[]).includes(args.meaning as string)) {
      throw new ToolFailure(`meaning must be one of: ${EVENT_MEANINGS.join(', ')}.`, { code: 'bad_meaning', allowed: EVENT_MEANINGS });
    }
    const meaning = back ? null : (args.meaning as EventMeaning);
    const actor = await appActor(ctx);
    const input = { keys: keys as string[], meaning, actor };
    const head = { evidence: 'indexed' as const, meaning, meaning_name: meaning ? EVENT_MEANING_LABELS[meaning] : null };
    const sentence = (n: number) => (meaning ? `Set ${eventsWord(n)} to ${EVENT_MEANING_LABELS[meaning]}` : `Put ${eventsWord(n)} back to the estimate`);
    if (args.dry_run !== false) {
      const p = await previewSetMeaning(ctx.db, ctx.workspaceId, input);
      const { fields: _fields, ...rest } = args;
      return {
        ...head, dry_run: true, applied: false, sentence: sentence(p.changes.length),
        would_change: p.changes.length, kept_confirmed: p.kept.length, unchanged: p.unchanged.length, not_found: p.missing,
        next: [{ tool: 'cvl_set_event_meaning', args_prefilled: { ...rest, dry_run: false }, why: ASK }],
      };
    }
    const r = await setMeaning(ctx.db, ctx.workspaceId, input);
    return {
      ...head, dry_run: false, applied: true, sentence: sentence(r.changed.length),
      changed: r.changed.length, events: r.changed, kept_confirmed: r.kept.length, unchanged: r.unchanged.length, not_found: r.missing,
      status: meaning ? 'confirmed' as const : 'estimated' as const,
      set_by: meaning ? 'app' as const : 'system' as const,
      ...(meaning ? { set_by_name: actor.label } : {}),
      undo: meaning && r.changed.length > 0
        ? { tool: 'cvl_set_event_meaning', args: { events: r.changed, back_to_estimate: true, dry_run: false } }
        : null,
    };
  },
};
