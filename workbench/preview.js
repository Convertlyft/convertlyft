// Write PREVIEWS: what one of the data changes WOULD do to the site and days on screen.
// Nothing is ever written here. The reader login cannot write, and this file only builds SELECTs.
// CVL-994 B6: retag, bot, internal and event can be applied afterwards, on the screen, by the owner
// signed in (edits.mjs, convertlyft 0615). Their count is then the database's own dry run (`dry`), so
// the number shown is the number the edit takes. Page types wait for the move into the app (C8).
//
//   retag    visits that match → a new entry channel
//   bot      visits that match → marked as bots (they leave every count)
//   internal visits that match → marked as internal (they leave every count)
//   event    past visits with an event start (or stop) counting as converted (owner, B3: past visits only)
//   page     pages whose path matches → a page type
import { DAY } from './data.js';
import { lit, ts } from './db.js';
import { rangeDays } from './state.js';
import * as F from './format.js';

const REAL = 'is_visit and not likely_bot and not is_internal';
// An edit takes closed visits only (ingest can no longer change them), as 0615's wb_edit_apply does.
const CLOSED = "last_at < now() - interval '30 minutes'";
// The product's channels (channel-rules.ts CHANNELS): a retag gives one of these.
export const CHANNELS = ['paid_search', 'paid_social', 'paid_shopping', 'paid_other', 'organic_search', 'organic_social', 'organic_shopping',
  'email', 'ai', 'referral', 'campaign', 'direct'];
// What a visit can be matched on: the flag, its column on the visit row, and how it reads.
export const MATCH = {
  channel: ['entry_channel_detail', 'entry channel'], referrer: ['entry_referring_domain', 'referrer'],
  source: ['entry_utm_source', 'utm_source'], campaign: ['entry_utm_campaign', 'utm_campaign'],
  landing: ['entry_path', 'landing page'], country: ['country', 'country'], device: ['entry_device', 'device'],
};
export const KINDS = ['retag', 'bot', 'internal', 'event', 'page'];
const oops = (code, message) => Object.assign(new Error(message), { code });
const esc = (v) => lit(`${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
/** A path, exact or a prefix written /blog/*, as SQL on one column. */
const pathIs = (col, p) => (p.endsWith('/*') ? `${col} like ${esc(p.slice(0, -1))} escape '\\'` : `${col} = ${lit(p)}`);
const text = (v, max = 300) => typeof v === 'string' && v.trim() && v.length <= max;

/** The match conditions as SQL, and as words. At least one is needed: a preview never covers a whole site by accident. */
function matchOf(spec) {
  const sql = [], words = [];
  for (const [k, [col, name]] of Object.entries(MATCH)) {
    const v = spec[k];
    if (v == null || v === '') continue;
    if (!text(v)) throw oops(400, `--${k} must be a short text.`);
    sql.push(k === 'landing' ? pathIs(col, v) : `${col} = ${lit(v)}`);
    words.push(`${name} ${k === 'landing' && v.endsWith('/*') ? 'starts with' : 'is'} "${v}"`);
  }
  if (!sql.length) throw oops(400, `Say which visits: one or more of ${Object.keys(MATCH).map((k) => `--${k}=`).join(' ')}`);
  return { sql: sql.join(' and '), words: words.join(' and ') };
}

const pc = (n, of) => (of ? ` (${F.pct(n / of)} of ${F.int(of)})` : '');
const HEAD = 'PREVIEW: nothing was written. The owner can apply it on the screen (Edits), signed in, and undo it there.';

/** `dry(kind, ws, spec, from, to)` gives the exact count an edit would take (edits.mjs); null without the editor login. */
export function createPreview(db, { dry = null } = {}) {
  async function one(sql) { if (!db) throw oops(503, 'Previews read live data, and this machine has no database credential.'); return (await db.query(sql)).rows[0].p; }

  /** One preview on the site and days of the question on screen (view + its window). Returns { kind, text, numbers }. */
  return async function preview(kind, spec, view, win, siteName) {
    if (!KINDS.includes(kind)) throw oops(400, `A preview is one of: ${KINDS.join(', ')}.`);
    const where = `workspace_id = ${lit(view.ws)} and started_at >= ${ts(win.from)} and started_at < ${ts(win.to)}`;
    const days = `${F.dateLong(win.from)} to ${F.dateLong(win.to - 1)} UTC`;
    const tag = `[LIVE data, ${siteName}, ${days}]`;

    /** The exact count, and the line that says it (or why there is none). */
    const exact = async (edit) => {
      if (!dry) return { n: null, line: 'Applying it needs the editor login on this machine, which is not there yet.' };
      try { const n = await dry(kind, view.ws, edit, win.from, win.to); return { n, line: `An edit takes exactly ${F.int(n)} visits.` }; }
      catch (e) { return { n: null, line: `It cannot be applied as it is: ${e.message}` }; }
    };
    if (kind === 'retag' || kind === 'bot' || kind === 'internal') {
      const m = matchOf(spec);
      if (kind === 'retag' && !CHANNELS.includes(spec.to)) throw oops(400, `Say the new channel, one of: ${CHANNELS.join(', ')}. Example: --to=paid_social`);
      const edit = Object.fromEntries(Object.keys(MATCH).filter((k) => spec[k] != null && spec[k] !== '').map((k) => [k, spec[k]]));
      if (kind === 'retag') edit.to = spec.to;
      const takes = `(${m.sql}) and ${CLOSED}${kind === 'bot' ? ' and not converted' : ''}`;
      const p = await one(`with s as (select visitor_id, converted, entry_channel_detail as ch, (${takes}) as m,
          (${m.sql}) and ${CLOSED} and converted as kept from sessions where ${where} and ${REAL})
        select json_build_object('visits', count(*), 'users', count(distinct visitor_id), 'converted', count(*) filter (where converted),
          'm_visits', count(*) filter (where m), 'm_users', count(distinct visitor_id) filter (where m), 'm_conv', count(*) filter (where m and converted),
          'left_users', count(distinct visitor_id) filter (where not m), 'kept', count(*) filter (where kept),
          'by', (select coalesce(json_agg(x), '[]'::json) from (select coalesce(ch, '(none)') as ch, count(*) as n, count(*) filter (where m) as moved from s
            group by 1 having count(*) filter (where m) > 0 ${kind === 'retag' ? `or coalesce(ch, '(none)') = ${lit(spec.to)}` : ''} order by n desc limit 20) x)) as p
        from s`);
      const sentence = `${kind === 'retag' ? `Retag to "${spec.to}"` : `Mark as ${kind === 'bot' ? 'bots' : 'internal'}`}: visits where ${m.words} (${days}).`;
      const lines = [HEAD, tag, '', sentence,
        `Matches ${F.int(p.m_visits)} visits${pc(p.m_visits, p.visits)} from ${F.int(p.m_users)} users, ${F.int(p.m_conv)} of them converted.`,
        'Closed visits only: one still open (active in the last 30 minutes) is left as it is.'];
      if (kind === 'bot' && p.kept) lines.push(`${F.int(p.kept)} converted visits match and are left out: a visit that bought always counts.`);
      if (kind === 'retag') {
        const after = new Map(p.by.map((r) => [r.ch, r.n - r.moved]));
        after.set(spec.to, (after.get(spec.to) || 0) + p.m_visits);
        lines.push('', 'Visits by entry channel        now  →  after',
          ...[...new Set([...p.by.map((r) => r.ch), spec.to])].map((ch) => `  ${ch.padEnd(26).slice(0, 26)} ${F.int(p.by.find((r) => r.ch === ch)?.n || 0).padStart(8)}  →  ${F.int(after.get(ch)).padStart(8)}`),
          '', 'The days would be re-counted. Past visits only: new visits keep the current channel rule.');
      } else {
        lines.push('', 'Counts for these days        now  →  after',
          `  Visits                ${F.int(p.visits).padStart(10)}  →  ${F.int(p.visits - p.m_visits).padStart(10)}`,
          `  Users                 ${F.int(p.users).padStart(10)}  →  ${F.int(p.left_users).padStart(10)}`,
          `  Converted visits      ${F.int(p.converted).padStart(10)}  →  ${F.int(p.converted - p.m_conv).padStart(10)}`);
      }
      const x = await exact(edit);
      lines.push('', x.line);
      return { kind, text: lines.join('\n'), numbers: p, spec: edit, sentence, ...(x.n != null && { edit: { n: x.n } }) };
    }

    // The two below read raw events, the biggest table: a month at most, as for funnels.
    if (rangeDays(view.range) > 28) throw oops(422, 'This preview reads raw events, so it covers at most 28 days. Pick 28 days or fewer.');
    const ev = `workspace_id = ${lit(view.ws)} and received_at >= ${ts(win.from - DAY)} and received_at < ${ts(win.to + DAY)} and occurred_at >= ${ts(win.from)} and occurred_at < ${ts(win.to)}`;

    if (kind === 'event') {
      if (!text(spec.event, 200)) throw oops(400, 'Say which event: --event=add_to_cart');
      if (spec.as != null && !['conversion', 'not'].includes(spec.as)) throw oops(400, 'Say --as=conversion (start counting it) or --as=not (stop counting it).');
      const stop = spec.as === 'not', edit = { event: spec.event, as: stop ? 'not' : 'conversion' };
      const p = await one(`with e as (select distinct session_id from events_v2 where ${ev} and event_key = ${lit(spec.event)}),
        s as (select converted, session_id in (select session_id from e) as has from sessions where ${where} and ${REAL})
        select json_build_object('visits', count(*), 'converted', count(*) filter (where converted), 'has', count(*) filter (where has),
          'conv_has', count(*) filter (where converted and has)) as p from s`);
      // Owner, 1 Dec (B3): past visits only. No event mapping or meaning changes, so new visits are not affected.
      const sentence = `${stop ? 'Stop counting' : 'Count'} past visits with the event "${spec.event}" as converted (${days}).`;
      const x = await exact(edit);
      const lines = [HEAD, tag, '', sentence,
        `${F.int(p.has)} visits have this event${pc(p.has, p.visits)}; ${F.int(p.conv_has)} of them are converted now.`,
        stop ? 'Only converted visits where no other purchase-stage event made them so stop counting.' : 'Visits with the event that did not convert start counting.',
        'Past visits only: new visits with this event are not affected (the event is not mapped to a purchase). Closed visits only.', ''];
      if (x.n != null) {
        const after = p.converted + (stop ? -x.n : x.n);
        lines.push('Counts for these days            now  →  after',
          `  Converted visits      ${F.int(p.converted).padStart(10)}  →  ${F.int(after).padStart(10)}`,
          `  Conversion rate       ${F.pct(p.converted / (p.visits || 1)).padStart(10)}  →  ${F.pct(after / (p.visits || 1)).padStart(10)}   (of ${F.int(p.visits)} visits)`, '');
      }
      lines.push(x.line);
      return { kind, text: lines.join('\n'), numbers: p, spec: edit, sentence, ...(x.n != null && { edit: { n: x.n } }) };
    }

    // kind === 'page'
    if (!text(spec.path, 300) || !spec.path.startsWith('/')) throw oops(400, 'Say which pages: --path=/blog/* (a prefix) or --path=/pricing (one page)');
    if (spec.path === '/*') throw oops(422, 'Every page at once is not a page type. Name a section, such as /blog/*.');
    if (!text(spec.type, 80)) throw oops(400, 'Say the page type: --type=article');
    const p = await one(`with v as (select path, session_id from events_v2 where ${ev} and event_key = 'pageview' and ${pathIs('path', spec.path)})
      select json_build_object('views', count(*), 'pages', count(distinct path), 'visits', count(distinct session_id),
        'top', (select coalesce(json_agg(x), '[]'::json) from (select path, count(*) as n from v group by 1 order by 2 desc limit 15) x)) as p from v`);
    const lines = [HEAD, tag, '', `Give pages where the path ${spec.path.endsWith('/*') ? `starts with "${spec.path.slice(0, -1)}"` : `is "${spec.path}"`} the type "${spec.type}".`,
      `Matches ${F.int(p.pages)} pages, seen ${F.int(p.views)} times in ${F.int(p.visits)} visits.`, '',
      ...(p.top.length ? ['Most viewed of them:', ...p.top.map((r) => `  ${F.int(r.n).padStart(8)}  ${r.path}`)] : ['No page views match: check the path.']),
      '', 'The current type of these pages is not read in the lab.', 'Page types are set in the app (it has their own undo); this preview cannot be applied here.'];
    return { kind, text: lines.join('\n'), numbers: p };
  };
}
