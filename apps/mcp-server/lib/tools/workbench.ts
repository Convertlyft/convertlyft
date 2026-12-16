/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * EACH TOOL IS ONE CALL OF THE PRODUCT'S MODULE (packages/db/src/workbench/reads.mjs), which binds every statement to
 * `ctx.workspaceId`, runs it alone, read-only, with its own time limit. No argument names a site, and an argument a
 * tool does not list is refused by name, so nothing a caller sends can reach the module's own `ws`.
 *
 * AN ANSWER IS BUILT KEY BY KEY, never passed through. The module answers in the lab's shape and words (users, a
 * question text, a field's column, hints for the lab's terminal). What leaves here is the product's: visitors, plain
 * days, and refusals in the door's own sentences. A lab error never shows its own text (see `asked`).
 *
 * WHAT THE MODULE WOULD LET PASS IS REFUSED HERE. Its parser drops a field, a measure or a filter it does not know and
 * answers without it. A number for a question the caller did not ask is the one quiet failure this door cannot have,
 * so each is checked against the module's own list first.
 */
import { workbenchReads } from '../../../../packages/db/src/workbench/reads.mjs';
import { BREAKDOWN_MEASURES, BREAKDOWN_MEASURE_WORDS, BREAKDOWN_OPS, BREAKDOWN_ROWS, BREAKDOWN_ROWS_MAX } from '../../../../packages/tools/src/workbench-tool-specs';
import { ToolFailure, readWindow, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';

type Args = Record<string, unknown>;
type Row = Record<string, unknown>;
type Measure = (typeof BREAKDOWN_MEASURES)[number];
type Filter = { field: string; op: (typeof BREAKDOWN_OPS)[number]; value: string };
/** rolling: no first day was named, so it is six days before the last one, whichever day that turns out to be. */
type Days = { from: string; to: string; n: number; note: string | null; rolling: boolean };
type Reads = ReturnType<typeof workbenchReads>;

const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/**
 * A day of the calendar, written YYYY-MM-DD, after 1970. The clock reads 2026-02-30 as 2 March, which is not the day
 * that was asked for, and the database has no date at all for the year 0000.
 */
const isDay = (v: unknown): v is string => typeof v === 'string' && Date.parse(v) > 0 && day(Date.parse(v)) === v;
/** A moment as a day of `zone`. */
const dayIn = (ms: number, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const span = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
const iso = (ms: unknown) => new Date(Number(ms)).toISOString();
const list = (keys: readonly string[]) => keys.join(', ');
/** The lab says users; the product's word for the same people is visitors. */
const ours = (text: unknown) => String(text).replace(/\b([Uu])ser(s?)\b/g, (_, u: string, s: string) => `${u === 'U' ? 'V' : 'v'}isitor${s}`);

/** An argument the tool does not list is refused by name: nothing unlisted is ignored, a site least of all. */
function only(args: Args, known: readonly string[]): void {
  const odd = Object.keys(args).filter((k) => !known.includes(k) && k !== 'fields');
  if (odd.length > 0) {
    throw new ToolFailure(`${list(odd)} is not something this reading takes. It reads the site this credential belongs to. It takes: ${list(known)}.`, { code: 'bad_argument', unknown: odd, takes: known });
  }
}

/**
 * The days asked for, as the module counts them: whole days, the last never later than yesterday (today is still being
 * counted, and the module would answer through yesterday without saying so). Default: the last seven whole days.
 */
function daysOf(args: Args): Days {
  const yesterday = day(Date.now() - DAY_MS);
  const to = args.to === undefined ? yesterday : args.to;
  const from = args.from === undefined ? (isDay(to) ? day(Date.parse(to > yesterday ? yesterday : to) - 6 * DAY_MS) : to) : args.from;
  // Checked here and not left to readWindow: it takes 2026-02-30 for a day, falls back to its own days for a value that
  // is not text, and its refusal names another default than these tools have.
  if (!isDay(from) || !isDay(to)) throw new ToolFailure('from and to must be days written like 2026-08-01. Send them that way, or omit both for the last 7 days.', { code: 'bad_window', expected: 'YYYY-MM-DD' });
  const asked = readWindow({ from, to }, 'UTC');
  const last = asked.to > yesterday ? yesterday : asked.to;
  if (asked.from > last) {
    throw new ToolFailure(`Today is still being counted, so the last day this can read is ${yesterday}. Send a from on or before it.`, { code: 'bad_window', last_day: yesterday });
  }
  return { from: asked.from, to: last, n: span(asked.from, last), rolling: args.from === undefined, note: asked.to > yesterday ? `Today is still being counted, so this reads through ${yesterday}.` : null };
}

// In the module and not offered by these tools (Orchestrator, 1 Dec): the furthest step; browser and OS, until the day
// tables carry them; and the average order as a measure of its own (it sits beside each currency's revenue instead).
const HELD = { fields: ['browser', 'os', 'step'], measures: ['aov'] };
/** The fields and measures these tools answer with: the module's own fixed lists less the ones held back, no read. */
function known(ctx: ToolContext) {
  const got = workbenchReads(ctx.db, ctx.workspaceId).fields('') as { fields: Row[]; measures: Row[] };
  const fields = got.fields.filter((x) => !HELD.fields.includes(String(x.key)));
  return { fields, measures: got.measures.filter((m) => !HELD.measures.includes(String(m.key))), keys: fields.map((x) => String(x.key)) };
}
function fieldOf(value: unknown, keys: readonly string[]): string {
  if (typeof value !== 'string' || !keys.includes(value)) {
    throw new ToolFailure(`${JSON.stringify(value)} is not a field. The fields are: ${list(keys)}.`, { code: 'bad_field', fields: keys });
  }
  return value;
}
function filtersOf(value: unknown, keys: readonly string[]): Filter[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) throw new ToolFailure('filters is a list of at most 20, each with field, op and value.', { code: 'bad_filter' });
  return value.map((f: Row) => {
    const field = fieldOf(f?.field, keys);
    // The module drops a filter that has no value and answers for everybody. It cuts a NUL out of a value, and the
    // question text replaces half of a character pair: either way it would count another text than the one sent.
    if (!BREAKDOWN_OPS.includes(f.op as Filter['op']) || typeof f.value !== 'string' || f.value === '' || f.value.length > 300
      || f.value.includes('\u0000') || new URLSearchParams({ v: f.value }).get('v') !== f.value) {
      throw new ToolFailure(`A filter on ${field} needs op (${list(BREAKDOWN_OPS)}) and value, a plain text of 1 to 300 characters.`, { code: 'bad_filter', ops: BREAKDOWN_OPS });
    }
    return { field, op: f.op as Filter['op'], value: f.value };
  });
}
const whole = (value: unknown, fallback: number, min: number, max: number, name: string, code: string): number => {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ToolFailure(`${name} is a whole number from ${min} to ${max}.`, { code });
  return value;
};

/** The module's question text for these days and filters (lab/state.js reads it back). */
function questionOf(days: { to: string; n: number }, filters: Filter[], more: Array<[string, string]> = []): string {
  const p = new URLSearchParams({ range: `${days.n}d`, to: days.to });
  for (const f of filters) p.append('f', `${f.field}:${f.op}:${f.value}`);
  for (const [k, v] of more) p.append(k, v);
  return p.toString();
}

/**
 * One read of the module. Its errors carry the lab's words (a terminal flag, a migration's number, a command to pick a
 * site), so none of them is shown: each is answered in the door's own sentence. An error that is not the module's own
 * (no numeric code) goes on as it is, to the door's handling of a failure.
 */
async function asked<T>(read: () => Promise<T> | T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const e = error as { code?: unknown; message?: unknown; name?: unknown };
    if (e?.name === 'ToolFailure' || typeof e?.code !== 'number') throw error;
    const message = String(e.message ?? '');
    if (e.code === 504) {
      const seconds = Number(/longer than (\d+(?:\.\d+)?) seconds/.exec(message)?.[1] ?? 20);
      throw new ToolFailure(`This took longer than ${seconds} seconds. Ask again: the first read of these days is the slow one. If it is slow again, ask for fewer days.`, { code: 'too_slow', seconds });
    }
    if (e.code === 503 && message.startsWith('Between 04:45 and 06:30 UTC')) {
      throw new ToolFailure('Between 04:45 and 06:30 UTC a reading of more than 28 days waits. Ask for 28 days or fewer, or ask again after 06:30 UTC.', { code: 'busy_hours', max_days: 28, until_utc: '06:30' });
    }
    if (e.code === 404) throw new ToolFailure('This site was not found.', { code: 'not_found' });
    throw new ToolFailure('This reading is not available right now.', { code: 'unavailable' });
  }
}

/**
 * The days as this site counts them, asked of the module before any figure (one small read). A site that counts its
 * own days ends them at ITS last finished day. West of UTC that is a day behind UTC's for some hours, and the module
 * then counts the same number of days ending a day earlier: days before the first one that was named. So the question
 * is cut to end on the site's last finished day, and the answer names those days and their zone.
 * ponytail: the counting read asks for the same days again. Hand them over if C7's timings show the read matters.
 */
async function siteDays(reads: Reads, days: Days): Promise<Days & { zone: string }> {
  const w = await asked(() => reads.days(`range=${days.n}d&to=${days.to}`));
  const zone = w.zone ?? 'UTC', last = dayIn(w.to - 1, zone);
  if (last >= days.to) return { ...days, zone };
  const from = days.rolling ? day(Date.parse(last) - 6 * DAY_MS) : days.from;
  const why = `${days.to} is not over yet in this site's zone (${zone})`;
  if (from > last) throw new ToolFailure(`${why}, so the last day this can read is ${last}. Send a from on or before it.`, { code: 'bad_window', last_day: last });
  return { from, to: last, n: span(from, last), rolling: days.rolling, zone, note: `${why}, so this reads through ${last}.` };
}

/**
 * Revenue as the door says it, from the module's [currency, amount, orders]: one entry per currency, never added
 * across currencies, the largest amount first. The average order is the amount over the orders, and null without any.
 */
export const revenueOf = (list: unknown) => (Array.isArray(list) ? list as Array<[unknown, unknown, unknown]> : [])
  .map(([currency, amount, orders]) => ({ currency: String(currency), amount: Number(amount), orders: Number(orders), average_order: Number(orders) > 0 ? Number(amount) / Number(orders) : null }))
  .sort((x, y) => y.amount - x.amount || x.currency.localeCompare(y.currency));
/**
 * The one currency groups are ranked by, chosen as the lab's own table chooses it (lab/answer.js): dollars when the
 * total has them, else the first currency by its code. No amount decides it, so no two currencies are ever weighed.
 */
const rankingCurrency = (revenue: Array<{ currency: string }> | undefined) => {
  const codes = (revenue ?? []).map((x) => x.currency);
  return codes.includes('USD') ? 'USD' : codes.sort((x, y) => x.localeCompare(y))[0] ?? null;
};
type Money = { total: unknown; before: unknown; rows: Array<{ rest: boolean; now: unknown; before: unknown }> };
const figures = (m: Row | null | undefined) => (m ? { visitors: Number(m.users), visits: Number(m.visits), events: Number(m.events), converted: Number(m.converted), rate: m.rate === null || m.rate === undefined ? null : Number(m.rate) } : null);
const withNote = (note: string | null) => (note ? { note } : {});
const mayReadRecordings = (ctx: ToolContext) => ctx.scopes.includes('replays:read');
const state = (ctx: ToolContext, read: unknown) => (!mayReadRecordings(ctx) ? 'not_in_scope' : read === 'read' ? 'read' : 'unavailable');

export const breakdown: McpTool = {
  ...spec('cvl_breakdown'),
  async run(ctx, args) {
    only(args, ['from', 'to', 'group_by', 'filters', 'measure', 'compare', 'limit', 'revenue']);
    const { keys } = known(ctx), asks = daysOf(args);
    const group = args.group_by === undefined ? [] : args.group_by;
    if (!Array.isArray(group) || group.length > 2 || new Set(group).size !== group.length) {
      throw new ToolFailure('group_by is a list of at most two different fields.', { code: 'bad_group_by', fields: keys });
    }
    const groupBy = group.map((g) => fieldOf(g, keys)), filters = filtersOf(args.filters, keys);
    const measure = (args.measure === undefined ? 'visitors' : args.measure) as Measure;
    if (!BREAKDOWN_MEASURES.includes(measure)) throw new ToolFailure(`measure is one of: ${list(BREAKDOWN_MEASURES)}.`, { code: 'bad_measure', measures: BREAKDOWN_MEASURES });
    if (args.compare !== undefined && typeof args.compare !== 'boolean') throw new ToolFailure('compare is true or false.', { code: 'bad_compare' });
    if (args.revenue !== undefined && typeof args.revenue !== 'boolean') throw new ToolFailure('revenue is true or false.', { code: 'bad_revenue' });
    // Revenue is read only when the call asks for it: the module then reads the purchases, which not every login may.
    const asksRevenue = args.revenue === true || measure === 'revenue';
    const limit = whole(args.limit, BREAKDOWN_ROWS, 1, BREAKDOWN_ROWS_MAX, 'limit', 'bad_limit');
    const compare = args.compare === true;

    const more: Array<[string, string]> = [...groupBy.map((g): [string, string] => ['g', g]), ['m', measure === 'visitors' ? 'users' : measure]];
    if (compare) more.push(['cmp', '1']);
    if (asksRevenue) more.push(['rev', '1']);
    const reads = workbenchReads(ctx.db, ctx.workspaceId), days = await siteDays(reads, asks);
    const a = (await asked(() => reads.answer(questionOf(days, filters, more)))) as Row & { rows: Row[]; groups: unknown[][] | null; days: { source?: string } | null; money: Money | null };
    // Asked for and not there: the login may not read purchases. The module then answers with the counts alone, by visitors.
    const money = asksRevenue ? a.money : null, state = !asksRevenue ? 'not_asked' : money ? 'read' : 'unavailable';
    const paid = <T extends object>(what: T, list: unknown): T & { revenue?: ReturnType<typeof revenueOf> } => (money ? { ...what, revenue: revenueOf(list) } : what);
    // Only groups are ranked: a row of days keeps its order, so it names no currency.
    const total = paid(figures(a.total as Row)!, money?.total), ranked = measure === 'revenue' && money && groupBy.length > 0 ? rankingCurrency(total.revenue) : null;
    const orderBy = measure === 'revenue' ? 'visitors' : measure;

    const table = a.rows.map((r, i) => ({ rest: money?.rows[i]?.rest === true, row: {
      // From the module's own list of each row's values: in the row itself a field named like a figure (converted) holds the count.
      values: groupBy.map((_, j) => String(a.groups?.[i]?.[j] ?? '')),
      period: groupBy.length > 0 ? null : String(r.period ?? ''),
      ...paid(figures(r)!, money?.rows[i]?.now),
      ...(compare ? { before: r.before ? paid(figures(r.before as Row)!, money?.rows[i]?.before) : null } : {}),
    } }));
    // The purchases no counted visit made are the module's last row: here they are a key of their own, never a group.
    const rows = table.filter((x) => !x.rest).map((x) => x.row), rest = table.find((x) => x.rest)?.row.revenue;
    // Groups come biggest first by the measure asked for; a row of days keeps its order. Revenue ranks by one currency
    // (rankingCurrency). A group with nothing in it comes after every group that has some.
    const amount = (r: (typeof rows)[number]) => r.revenue?.find((x) => x.currency === ranked)?.amount ?? -Infinity;
    const by = (r: (typeof rows)[number]) => (ranked ? amount(r) : Number(r[orderBy] ?? -1));
    if (groupBy.length > 0) rows.sort((x, y) => by(y) - by(x) || y.visitors - x.visitors || x.values.join('\u0001').localeCompare(y.values.join('\u0001')));
    const first = Date.parse(days.from);
    return {
      evidence: 'measured',
      window: { from: days.from, to: days.to, time_zone: days.zone },
      counted_from: a.days?.source === 'day tables' ? 'day tables' : 'visits',
      group_by: groupBy,
      filters,
      measure: state === 'unavailable' ? orderBy : measure,
      compare,
      total,
      before: compare && a.before ? paid(figures(a.before as Row)!, money?.before) : null,
      before_window: compare ? { from: day(first - days.n * DAY_MS), to: day(first - DAY_MS) } : null,
      visitors_in_window: Number(a.in_range),
      rows: groupBy.length > 0 ? rows.slice(0, limit) : rows,
      rows_total: rows.length,
      revenue_state: state,
      ...(state === 'unavailable' ? { revenue_reason: String(a.revenue_reason) } : {}),
      ...(ranked ? { ranked_by_currency: ranked } : {}),
      ...(rest?.length ? { revenue_not_in_a_counted_visit: rest } : {}),
      counts: `${groupBy.length > 0
        ? 'Each visitor is counted once in the days and sits in one group, so the groups add up to the total.'
        : `Each row counts the visitors of its ${days.n === 1 ? 'hour' : 'day'}. A visitor who came in two of them is in both rows, so the rows can add up to more than the total.`
      } rate is converted visitors over visitors, 0 to 1, and null where there are no visitors.`,
      ...withNote(days.note),
    };
  },
};

export const breakdownFields: McpTool = {
  ...spec('cvl_breakdown_fields'),
  async run(ctx, args) {
    only(args, ['field', 'from', 'to', 'filters']);
    const { fields, measures, keys } = known(ctx);
    const lists = {
      fields: fields.map((x) => ({ key: String(x.key), label: ours(x.label), group: String(x.group), definition: ours(x.definition) })),
      // The module's measures in its order, in the door's words: its first is "users", and its meanings are the lab's sample data's.
      measures: measures.map((m) => { const key = (m.key === 'users' ? 'visitors' : String(m.key)) as Measure, [label, definition] = BREAKDOWN_MEASURE_WORDS[key]; return { key, label, definition }; }),
    };
    // The lists are fixed: without a field no figure is read, so the days and filters have nothing to change.
    if (args.field === undefined) return { evidence: 'indexed', ...lists };
    const field = fieldOf(args.field, keys), asks = daysOf(args), filters = filtersOf(args.filters, keys);
    const reads = workbenchReads(ctx.db, ctx.workspaceId), days = await siteDays(reads, asks);
    const got = (await asked(() => reads.values(questionOf(days, filters), field))) as { values: Array<{ value: unknown; n: unknown }>; count: unknown };
    return {
      evidence: 'measured',
      ...lists,
      window: { from: days.from, to: days.to, time_zone: days.zone },
      field,
      values: got.values.map((v) => ({ value: String(v.value), visitors: Number(v.n) })),
      values_total: Number(got.count),
      ...withNote(days.note),
    };
  },
};

export const visitorsList: McpTool = {
  ...spec('cvl_visitors_list'),
  async run(ctx, args) {
    only(args, ['from', 'to', 'filters', 'converted_only', 'offset']);
    const { keys } = known(ctx), asks = daysOf(args), filters = filtersOf(args.filters, keys);
    if (args.converted_only !== undefined && typeof args.converted_only !== 'boolean') throw new ToolFailure('converted_only is true or false.', { code: 'bad_converted_only' });
    const offset = whole(args.offset, 0, 0, 1_000_000, 'offset', 'bad_offset');
    const convertedOnly = args.converted_only === true, recordings = mayReadRecordings(ctx);
    const reads = workbenchReads(ctx.db, ctx.workspaceId), days = await siteDays(reads, asks);
    const question = questionOf(days, filters, convertedOnly ? [['open', '1'], ['ow', 'converted']] : []);
    const got = (await asked(() => reads.users(question, { offset }))) as { matched: unknown; users: Row[]; recordings: unknown };
    const matched = Number(got.matched);
    return {
      evidence: 'measured',
      window: { from: days.from, to: days.to, time_zone: days.zone },
      filters,
      converted_only: convertedOnly,
      matched,
      offset,
      visitors: got.users.map((u) => ({
        id: String(u.id), last_seen: iso(u.last), visits: Number(u.visits), events: Number(u.events), first_channel: String(u.first_channel), landing: String(u.landing),
        new_visitor: u.is_new === true, device: String(u.device), place: String(u.place), step: String(u.step), hit_error: u.error === true,
        ...(recordings && got.recordings === 'read' ? { recordings: Number(u.recorded ?? 0), recording: (u.recording as string | null) ?? null } : {}),
      })),
      next_offset: offset + got.users.length < matched ? offset + got.users.length : null,
      recordings: state(ctx, got.recordings),
      ...withNote(days.note),
    };
  },
};

export const visitorTrail: McpTool = {
  ...spec('cvl_visitor_trail'),
  async run(ctx, args) {
    only(args, ['visitor_id', 'from', 'to']);
    if (typeof args.visitor_id !== 'string' || !UUID.test(args.visitor_id)) {
      throw new ToolFailure('visitor_id is a visitor’s id, as cvl_visitors_list gives it.', { code: 'bad_visitor_id' });
    }
    const id = args.visitor_id.toLowerCase(), asks = daysOf(args), recordings = mayReadRecordings(ctx);
    const reads = workbenchReads(ctx.db, ctx.workspaceId), days = await siteDays(reads, asks);
    // The events are read from the raw rows. A month this site has archived holds none, so its visits would be listed
    // with no events: refused by name, as the door's other readers of raw events do.
    await readWindowChecked({ from: days.from, to: days.to }, ctx, days.zone);
    const got = (await asked(() => reads.user(questionOf(days, []), id))) as null | { facts: Array<[unknown, unknown]>; visits: Row[]; events: Row[]; more: unknown; recordings: unknown };
    if (!got) throw new ToolFailure('No visitor with this id visited this site in these days.', { code: 'not_found' });
    return {
      evidence: 'measured',
      window: { from: days.from, to: days.to, time_zone: days.zone },
      visitor_id: id,
      facts: got.facts.map(([label, value]) => ({ label: String(label), value: String(value) })),
      visits: got.visits.map((v) => ({
        n: Number(v.n), started: iso(v.at), device: String(v.device), landing: String(v.landing),
        ...(recordings && got.recordings === 'read' ? { recording: (v.recording as string | null) ?? null } : {}),
      })),
      events: got.events.map((e) => ({ at: iso(e.ts), visit: e.visit === null || e.visit === undefined ? null : Number(e.visit), type: String(e.type), label: String(e.label), path: e.path === null || e.path === undefined ? null : String(e.path) })),
      more_events: got.more === true,
      recordings: state(ctx, got.recordings),
      ...withNote(days.note),
    };
  },
};

export const outboundLinks: McpTool = {
  ...spec('cvl_outbound_links'),
  async run(ctx, args) {
    only(args, ['from', 'to', 'path']);
    const asks = daysOf(args);
    if (args.path !== undefined && (typeof args.path !== 'string' || !args.path.startsWith('/') || args.path.length > 300 || /[\u0000-\u001f]/.test(args.path))) {
      throw new ToolFailure('path must be a page on the site, starting with /, like /pricing.', { code: 'bad_path' });
    }
    const path = (args.path as string | undefined) ?? null;
    const reads = workbenchReads(ctx.db, ctx.workspaceId), days = await siteDays(reads, asks);
    const got = (await asked(() => reads.outbound(questionOf(days, []), { path }))) as { hosts: Row[]; zone: string };
    // Outbound clicks are stored by the UTC hour. The module counts them by the site's own days where those begin on a
    // whole hour of UTC, else by whole UTC days, and says which zone it counted in.
    const utc = got.zone === days.zone ? null : `This site's days (${days.zone}) do not begin on a whole hour of UTC, so these clicks are counted by whole UTC days.`;
    return {
      evidence: 'measured',
      window: { from: days.from, to: days.to, time_zone: String(got.zone) },
      path,
      hosts: got.hosts.map((h) => ({ host: String(h.host), clicks: Number(h.clicks), pages: Number(h.pages) })),
      ...withNote([days.note, utc].filter(Boolean).join(' ') || null),
    };
  },
};
