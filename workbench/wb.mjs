#!/usr/bin/env node
// wb: the workbench controller. It connects a terminal to the workbench window,
// moves the screen, and prints the numbers and users behind it. It talks only
// to the local workbench program on this machine, so a person, a script or an
// AI command line (Claude Code, also headless with claude -p) drive it the same way.
// A command that changes the question sends a move by name (state.js); the workbench
// makes it on the question it holds, so wb never reads, edits and writes back a question.
import { DIMENSIONS, MEASURES } from './defs.js';
import { RANGES, describe as words, parse, rangeDays } from './state.js';
import { fileURLToPath } from 'node:url';
import * as F from './format.js';
import { wbTarget } from './target.js';
import { readSkill, skillMenu, skillNames } from './skills.js';
import { help } from './wb-help.js';

const HELP = help();

// WB_URL > WB_PORT > PORT > 3000 (the live workbench), said on stderr on every call (target.js, CVL-994).
let BASE;
try { BASE = wbTarget(); } catch (e) { console.error(e.message); process.exit(2); }
const PORT = Number(new URL(BASE).port) || 3000;
/** A recording's link: the workbench's own player is a path here, so it is printed as an address; the app's is already one. */
const recLink = (link) => (typeof link === 'string' && link.startsWith('/') ? new URL(link, BASE).href : link);
const recWhere = (link) => (typeof link === 'string' && link.startsWith('/') ? 'in this workbench\'s player' : 'in the app\'s own player (sign in there)');
console.error(`wb → ${new URL(BASE).host}`);
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const [cmd, ...args] = argv.filter((a) => !a.startsWith('--'));
const by = `wb ${argv.join(' ')}`;


const fail = (text) => { console.error(text); process.exit(1); };

async function call(path, body) {
  let res;
  try {
    res = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  } catch {
    fail(`The workbench is not running on ${BASE}. Open the workbench app first.`);
  }
  const data = await res.json().catch((e) => { if (res.ok) throw e; return {}; }); // a refusal may not be JSON; an answer must be
  // An answer the workbench refused exits with its HTTP code less 300 (401 -> 101, 504 -> 204), apart from 1 and 2, so
  // whoever runs wb (mcp.mjs) knows the code without reading the words.
  if (!res.ok) { console.error(data.error || `The workbench answered ${res.status}.`); process.exit(res.status >= 400 && res.status < 556 ? res.status - 300 : 1); }
  return data;
}

function field(name = '') {
  const q = name.toLowerCase();
  const d = DIMENSIONS.find((x) => x.key === q || x.label.toLowerCase() === q) || DIMENSIONS.find((x) => x.key.startsWith(q) || x.label.toLowerCase().startsWith(q));
  if (!q || !d) fail(`No field called "${name}". See them with: wb fields`);
  return d;
}

/** The exact stored value for what was typed, whatever its case. */
async function value(d, typed = '') {
  const { known, values } = await call(`/api/values?field=${d.key}`);
  const t = typed.toLowerCase(), hit = known.find((v) => v.toLowerCase() === t) ?? known.find((v) => F.valueLabel(v, d.key).toLowerCase() === t);
  if (!hit) fail(`${d.label} has no value "${typed}" among the users on screen. Top values: ${values.slice(0, 8).map((v) => F.valueLabel(v.value, d.key)).join(', ')}`);
  return hit;
}

// Figures are written by format.js, as on the screen, so the terminal and the window print the same text.
const int = F.int;
const pct = (x) => (x == null ? '–' : F.pct(x));
/** A rate, marked * when it rests on fewer than F.FEW conversions (format.js): the screen marks the same rows. */
const rate = (m) => `${pct(m.rate)}${F.fewConversions(m) ? '*' : ''}`;
const money = (rev) => Object.entries(rev).map(([c, v]) => F.money(v, c)).join(' and ') || '–'; // listed side by side, never added
/** One measure from a row of plain(): revenue only when it is in one currency, as on screen. */
const measureOf = (key, m) => {
  if (key !== 'revenue') return m[key];
  const cur = Object.keys(m.revenue);
  return cur.length === 1 ? m.revenue[cur[0]] : cur.length ? null : 0;
};
/** The change of one measure, written as on screen: a rate in points, the rest as a share. */
const change = (key, now, before) => (before ? F.showChange(key, F.change(key, measureOf(key, now), measureOf(key, before))) || '–' : '–');
const label = (key) => DIMENSIONS.find((d) => d.key === key).label;
const when = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const tag = (a) => (a.source === 'live' ? `[LIVE data, ${a.site}]` : '[sample data]');

/** The totals of a period, on one line. */
// CVL-994: live data has revenue too (wb#10), so the terminal and the tools show it as the sample's: per currency, never added.
const totals = (m, read = true) => `${int(m.users)} users, ${int(m.visits)} visits, ${int(m.events)} events, ${int(m.converted)} converted (${rate(m)}), revenue ${read ? money(m.revenue) : 'not read: ask with revenue'}`;

/** With compare on: the totals of the period before, and each change. Revenue changes per currency, never across. */
function compared(a) {
  const b = a.before;
  if (!b) return '';
  const was = `${F.dateLong(Date.parse(a.before_from), a.days?.zone)} to ${F.dateLong(Date.parse(a.before_to) - 1, a.days?.zone)}`;
  if (!b.users) return `\nBefore (${was}): no users. ${a.first_day ? `This ${a.source === 'live' ? 'site' : 'data'} has none before ${F.dateLong(Date.parse(a.first_day), a.days?.zone)}, so there is nothing to compare with.` : 'There is nothing to compare with.'}`;
  const moves = ['users', 'visits', 'events', 'converted', 'rate'].map((k) => `${k} ${change(k, a.total, b)}`);
  for (const c of new Set([...Object.keys(a.total.revenue), ...Object.keys(b.revenue)])) {
    moves.push(`revenue ${c} ${F.showDelta(F.delta(a.total.revenue[c] ?? 0, b.revenue[c] ?? 0)) || '–'}`);
  }
  return `\nBefore (${was}): ${totals(b, a.revenue_read !== false)}\nChange: ${moves.join(', ')}`;
}

function describe(a) {
  const o = a.open, cuts = o ? o.filters.map((f) => `${label(f.dim)} ${f.op === 'is' ? 'is' : 'is not'} ${f.value}`) : [];
  const open = o ? `\nOpen on screen: ${int(o.count)} users${o.who === 'converted' ? ' who converted' : ''}${cuts.length ? ` (${cuts.join(', ')})` : ''}${o.from !== a.from || o.to !== a.to ? `, active ${o.from.slice(0, 16).replace('T', ' ')} to ${o.to.slice(0, 16).replace('T', ' ')} UTC` : ''}. List them with: wb users${o.user ? `. User ${o.user} is opened` : ''}` : '';
  // A site that counts its own days: which days the numbers mean, and where they were read.
  const days = a.days ? `\nDays are the site's, ${a.days.zone}: ${F.dateLong(Date.parse(a.from), a.days.zone)} to ${F.dateLong(Date.parse(a.to) - 1, a.days.zone)}. ${a.days.why ? `${a.days.why[0].toUpperCase()}${a.days.why.slice(1)}` : 'Read from the day tables'}.` : '';
  return `${words({ ...a, to: a.fixed_to })}${a.compare ? ' · compared with the period before' : ''}\n${totals(a.total, a.revenue_read !== false)}   ${tag(a)}${days}${compared(a)}${open}${a.as_of ? `\n${F.asOfLine(a.as_of)}` : ''}`;
}

/** Rows as aligned text: the first `left` columns to the left, the rest to the right. */
function grid(head, rows, left) {
  const width = head.map((x, i) => Math.max(x.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => (i < left ? String(c).padEnd(width[i]) : String(c).padStart(width[i]))).join('  ').trimEnd();
  return `${line(head)}\n${width.map((w) => '-'.repeat(w)).join('  ')}\n${rows.map(line).join('\n')}`;
}

function table(a, all, top = 20) {
  const dims = a.group.length ? a.group : ['period'];
  const rows = all ? a.rows : a.rows.slice(0, top);
  // One revenue column per currency, as on screen: a column never adds two currencies.
  const curs = Object.keys(a.total.revenue);
  const measure = MEASURES.find((m) => m.key === a.measure)?.label.toLowerCase() || a.measure;
  // CVL-994 A8: a group named like a figure (Converted) gets its own heading, so no table has two columns of one name.
  const FIGS = ['Users', 'Visits', 'Events', 'Converted', 'Rate'], head = (k) => (k === 'period' ? 'Period' : FIGS.includes(label(k)) ? `${label(k)} (group)` : label(k));
  const text = grid([...dims.map(head), 'Users', 'Visits', 'Events', 'Converted', 'Rate', ...curs.map((c) => `Revenue ${c}`), ...(a.compare ? [`Change in ${measure}`] : [])],
    rows.map((r) => [...dims.map((k) => (a.group.length ? F.valueLabel(r.group_values[k], k) : r[k])), int(r.users), int(r.visits), int(r.events), int(r.converted), rate(r),
      ...curs.map((c) => (r.revenue[c] == null ? '–' : F.money(r.revenue[c], c))), ...(a.compare ? [change(a.measure, r, r.before)] : [])]), dims.length);
  return text + (a.rows.length > rows.length ? `\n... ${a.rows.length - rows.length} more rows. ${top < 20 ? 'All of them: wb answer --all' : 'Add --all to see them.'}` : '')
    + (rows.some((r) => F.fewConversions(r)) || F.fewConversions(a.total) ? `\n${F.FEW_NOTE}` : '');
}

const current = async () => parse((await call('/api/question')).question);

/** Make a move on the question on screen, then say what it now shows. */
async function move(name, ...args) {
  const sent = await call('/api/question', { move: name, args, by });
  for (const d of sent.dropped || []) console.log(d.text);
  if (parse(sent.question).src === 'live' && !parse(sent.question).ws) return console.log('Live data selected. Now pick a site: wb sites, then wb site <name>');
  const a = await call('/api/answer');
  console.log(describe(a));
  if (a.group.length) console.log(`\n${table(a, false, 10)}`); // grouped: the rows answer the question, so they come at once
  if (!sent.screens) console.log('No workbench window is open, so nothing moved on a screen.');
}

/** Refuse a field the source on screen cannot answer, before anything moves. */
async function onSource(d) {
  const { source, fields } = await call('/api/fields');
  if (!fields.some((f) => f.key === d.key)) fail(`${d.label} is not on ${source} data yet. See the fields it has with: wb fields`);
  return d;
}

const run = {
  help: async () => console.log(HELP),
  async connect() {
    const linked = await call('/api/link', { name: args[0] || 'terminal' });
    const st = await current();
    const now = st.src === 'live' && !st.ws ? 'Live data is selected but no site yet. Pick one with: wb site <name>' : describe(await call('/api/answer'));
    // Every later command must reach this same workbench, so say exactly how to run one.
    const self = `${PORT === 3000 ? '' : `PORT=${PORT} `}node "${fileURLToPath(import.meta.url)}"`;
    console.log(`Connected as "${linked.name}" to the workbench on port ${PORT}. ${linked.screens ? 'The workbench window shows it in its bar.' : 'No workbench window is open yet.'}\nRun every command below as: ${self} <command>\n\n${HELP}\n\nOn screen now:\n${now}`);
    console.log(`\nBefore a job, open its skill: ${self} skills   (start with: ${self} skill getting-started-in-the-workbench)`);
  },
  async disconnect() { await call('/api/link', { name: null }); console.log('Disconnected.'); },
  // CVL-1007: the workbench skills, read from this folder (no database, no server).
  async skills() {
    console.log(`Workbench skills: step-by-step playbooks. Open the one that fits before the job: wb skill <name>\n\n${skillMenu().split('\n').map((l) => { const i = l.indexOf(': '); return `${l.slice(0, i)}\n    ${l.slice(i + 2)}`; }).join('\n\n')}`);
  },
  async skill() {
    if (!args[0]) fail(`Say which skill: wb skill <name>   (${skillNames().join(', ')})`);
    const text = readSkill(args[0], args[1] || null);
    if (text == null) fail(args[1] ? `"${args[0]}" has no file ${args[1]}. Its files are listed at the end of: wb skill ${args[0]}` : `No skill called "${args[0]}". The skills: ${skillNames().join(', ')}`);
    console.log(text);
  },
  async source() {
    if (!['sample', 'live'].includes(args[0])) fail('Say which: wb source sample   or   wb source live');
    await move('source', args[0]);
  },
  async sites() {
    const { live, sites } = await call('/api/sites');
    if (!live) fail('This machine has no database credential, so only sample data is available.');
    console.log(`${sites.length} sites   [LIVE names]\n${sites.map((s) => `  ${s.name}${s.url ? `   ${s.url}` : ''}`).join('\n')}`);
  },
  async site() {
    if (!args.join(' ').trim()) fail('Say which site: wb site <name>   (list them with: wb sites)');
    await move('site', (await findSite(args.join(' '))).id);
  },
  where: async () => console.log(describe(await call('/api/answer'))),
  // The trail is kept in the workbench's memory only: it starts empty when the workbench restarts.
  async log() {
    const { log } = await call('/api/link');
    if (flags.has('--json')) return console.log(JSON.stringify(log, null, 2));
    const shown = flags.has('--all') ? log : log.slice(0, 20);
    console.log(shown.map((e) => `${when(e.at)}  ${e.who === 'owner' ? 'owner   ' : 'terminal'}  ${e.by}\n                               ${e.question}`).join('\n')
      || 'Nothing yet. The terminal\'s commands and the owner\'s clicks are listed here, newest first, until the workbench restarts.');
    if (log.length > shown.length) console.log(`... ${log.length - shown.length} older. Add --all to see them.`);
  },
  async answer() {
    const a = await call(flags.has('--no-revenue') ? '/api/answer?rev=0' : '/api/answer');
    console.log(flags.has('--json') ? JSON.stringify(a, null, 2) : `${describe(a)}\n\n${table(a, flags.has('--all'))}`);
  },
  async users() {
    const offset = [...flags].find((f) => f.startsWith('--offset='))?.slice(9) ?? '0';
    if (!/^\d{1,7}$/.test(offset)) fail('Say where to start as a whole number: wb users --offset=50');
    const at = Number(offset), u = await call(`/api/users?offset=${at}`);
    if (flags.has('--json')) return console.log(JSON.stringify(u, null, 2));
    if (at && !u.users.length) fail(`There are ${int(u.matched)} users; --offset=${at} is past the last one.`);
    const live = u.source === 'live', behind = u.open ? `the number open on screen${u.clicked != null ? ` (${int(u.clicked)} clicked)` : ''}` : 'the question on screen';
    const rec = u.recordings === 'read';
    console.log(`${int(u.matched)} users behind ${behind}, latest first   ${live ? '[LIVE data]' : '[sample data]'}\n\n${grid(['User', 'Last seen (UTC)', live ? 'Outcome' : 'Furthest step', 'First channel', 'Device', 'Place', 'Visits', 'Events', ...(rec ? ['Recorded'] : []), ...(live ? [] : ['Revenue'])],
      u.users.map((x) => [x.id, when(x.last), x.step + (x.error ? ' + error' : ''), F.valueLabel(x.first_channel, 'first_channel'), x.device, x.place, x.visits, x.events, ...(rec ? [x.recorded || ''] : []), ...(live ? [] : [x.revenue || '-'])]), 6)}`
      + (at ? `\nUsers ${int(at + 1)} to ${int(at + u.users.length)} of ${int(u.matched)}.` : '')
      + (u.matched > at + u.users.length ? `\n... ${int(u.matched - at - u.users.length)} more. See the next ${Math.min(50, u.matched - at - u.users.length)} with: wb users --offset=${at + u.users.length}` : ''));
  },
  async pages() {
    const p = await call(`/api/pages/list?${await pageQs(null, false)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(p, null, 2));
    console.log(`Pages by clicks, ${span(p)}   [LIVE data, ${p.site || 'site on screen'}]\n\n${grid(['Page', 'Clicks'], p.pages.map((x) => [x.path, int(x.clicks)]), 1)}`);
  },
  async heat() {
    const h = await call(`/api/pages/clicks?${await pageQs(args[0], true)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(h, null, 2));
    console.log(`Clicks on ${h.path}${h.device ? ` (${h.device})` : ''}, ${span(h)}: ${h.page_visits == null ? 'no' : int(h.page_visits)} visits clicked   [LIVE data, ${h.site || 'site on screen'}]`
      + `${h.since ? `\nClick counts start ${h.since}.` : '\nThis page has no stored clicks.'} Names come from clicks in the last ${h.label_days} days of the range.\n\n`
      + grid(['Element', 'Selector', 'Clicks', 'Rage', 'Dead', 'Visits', 'Goes to'], h.elements.map((e) => [e.name || `(not clicked in the last ${h.label_days} days: ${e.el})`,
        e.selector || '', int(e.clicks), int(e.rage), int(e.dead), e.visits == null ? '' : `${int(e.visits)}${e.estimated ? ' (est.)' : ''}`, e.host || '']), 2)
      + `\n\n${h.caveat}`);
  },
  async scroll() {
    const r = await call(`/api/pages/scroll?${await pageQs(args[0], true)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(r, null, 2));
    const share = (n) => (r.opened ? `${Math.round((100 * n) / r.opened)}%` : '-');
    console.log(`Scroll reach on ${r.path}${r.device ? ` (${r.device})` : ''}, ${span(r)}: ${int(r.opened)} visits opened it   [LIVE data, ${r.site || 'site on screen'}]`
      + `${r.note ? `\n${r.note}` : ''}\n\n` // CVL-1026: the answer says in words when it read fewer days than asked, and why
      + grid(['Reached', 'Visits', 'Share'], r.reached.map((x) => [`${x.depth}%`, int(x.visits), share(x.visits)]), 1)
      + `\n${int(r.no_depth)} visits left no scroll reading and count as reaching nothing.`);
  },
  async friction() {
    const f = await call(`/api/pages/friction?${await pageQs(null, false)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(f, null, 2));
    console.log(`Rage and dead clicks per page${f.device ? ` (${f.device})` : ''}, ${span(f)}   [LIVE data, ${f.site || 'site on screen'}]\n\n`
      + grid(['Page', 'Rage', 'Dead'], f.pages.map((x) => [x.path, int(x.rage), int(x.dead)]), 1) + `\n\n${f.caveat}`);
  },
  async outbound() {
    const o = await call(`/api/pages/outbound?${await pageQs(args[0] || null, false)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(o, null, 2));
    console.log(`Outbound clicks by destination${o.path ? ` from ${o.path}` : ''}, ${span(o)}   [LIVE data, ${o.site || 'site on screen'}]\n\n`
      + (grid(['Goes to', 'Clicks', 'Pages'], o.hosts.map((x) => [x.host, int(x.clicks), int(x.pages)]), 1) || 'No outbound clicks stored.'));
  },
  async recordings() {
    // CVL-1024: recorded=1 asks for the newest recordings themselves when the question has no filter (the answer
    // then says how many recordings it looked at); with a filter or an open number it is the question's users, as before.
    const u = await call(`/api/users?recorded=1&${await pageQs(null, false)}`);
    if (u.recordings !== 'read') fail('Recordings cannot be read yet: the database grant (migration 0607) is not on production.');
    const rows = u.users.filter((x) => x.recorded > 0);
    if (flags.has('--json')) return console.log(JSON.stringify(rows, null, 2));
    console.log(`${u.looked == null ? `${int(rows.length)} of the ${int(u.users.length)} users listed have a recorded visit` : `${int(rows.length)} users with a recorded visit (the newest, ${int(u.people_cap)} at most), from the newest ${int(u.looked)} recordings`} in the dates on screen   [LIVE data, ${u.site || 'site on screen'}]\n`
      + (u.looked != null && u.looked >= u.look_cap ? `It looks at the newest ${int(u.look_cap)} recordings and no further. For older ones, end the dates earlier: wb fix <YYYY-MM-DD>\n` : '')
      + `A link opens the newest recording ${recWhere(rows[0]?.recording)}.\n\n`
      + (rows.map((x) => `${x.id}  ${int(x.recorded)} recorded\n  ${recLink(x.recording)}`).join('\n') || 'None.'));
  },
  async user() {
    if (!args[0]) fail('Say which user: wb user <id>   (ids come from wb users)');
    const s = await call(`/api/user?id=${encodeURIComponent(args[0])}`);
    if (flags.has('--json')) return console.log(JSON.stringify(s, null, 2));
    console.log(`${s.facts.map(([k, v]) => `${k}: ${v}`).join('\n')}   ${s.source === 'live' ? '[LIVE data]' : '[sample data]'}\n\n${grid(['When (UTC)', 'Visit', 'Event', 'Page', 'Value'],
      s.events.map((x) => [when(x.ts), x.visit, x.type, x.path, x.value ?? '']), 4)}${s.more ? `\n\nShowing the first ${s.events.length.toLocaleString('en')} of ${s.events_total.toLocaleString('en')} events.` : ''}`);
    // CVL-1001: the visits that have a recording, each with the app player's link.
    if (s.recordings === 'read') {
      const rec = s.visits.filter((v) => v.recording);
      console.log(`\nRecordings: ${rec.length ? '' : 'none of these visits was recorded.'}${rec.map((v) => `\n  visit ${v.n} (${when(v.at)}, ${v.device || '?'}, ${v.landing}): ${recLink(v.recording)}`).join('')}`);
    }
  },
  async group() {
    if (!args.length) fail('Say which field: wb group first_channel   (or: wb group none)');
    const group = args[0] === 'none' ? [] : args.slice(0, 2).map((n) => field(n));
    for (const d of group) await onSource(d);
    await move('group', group.map((d) => d.key));
  },
  async only() {
    const d = await onSource(field(args[0]));
    await move('only', d.key, await value(d, args.slice(1).join(' ')));
  },
  async also() {
    const d = await onSource(field(args[0]));
    await move('also', d.key, await value(d, args.slice(1).join(' ')));
  },
  async exclude() {
    const d = await onSource(field(args[0]));
    await move('exclude', d.key, await value(d, args.slice(1).join(' ')));
  },
  async unfilter() {
    await move('drop', args[0] ? field(args[0]).key : null);
  },
  async measure() {
    const q = (args.join(' ') || '').toLowerCase();
    const m = MEASURES.find((x) => x.key === q || x.label.toLowerCase() === q) || MEASURES.find((x) => q && (x.key.startsWith(q) || x.label.toLowerCase().startsWith(q)));
    if (!m) fail(`No measure called "${args.join(' ')}". Use one of: ${MEASURES.map((x) => x.key).join(', ')}`);
    await move('measure', m.key);
  },
  async sort() {
    const q = (args[0] || '').toLowerCase(), dir = (args[1] || 'desc').toLowerCase();
    const m = MEASURES.find((x) => x.key === q || x.label.toLowerCase() === q) || MEASURES.find((x) => q && (x.key.startsWith(q) || x.label.toLowerCase().startsWith(q)));
    const key = m?.key ?? (['group', 'change'].includes(q) ? q : null);
    if (!key) fail(`Sort by a measure (${MEASURES.map((x) => x.key).join(', ')}), group or change: wb sort rate   (low to high: wb sort rate asc)`);
    if (!['asc', 'desc'].includes(dir)) fail('Say asc (low to high) or desc (high to low, the default).');
    await move('sort', key, dir);
  },
  async events() {
    const e = await call(`/api/event-keys?${await pageQs(null, false)}`);
    if (flags.has('--json')) return console.log(JSON.stringify(e, null, 2));
    console.log(`Event names, ${F.dayIso(e.from, e.days?.zone)} to ${F.dayIso(e.to - 1, e.days?.zone)} ${e.days?.zone || 'UTC'}, busiest first   ${e.source === 'live' ? `[LIVE data, ${e.site}]` : '[sample data]'}\n`
      + `${e.cap ? `Every event that arrived in these days, bots and internal ones included; counted up to ${int(e.cap)}, then "more than".\n` : ''}A funnel step names one of these: event:<name>\n\n`
      + (grid(['Event', 'Events'], e.keys.map((k) => [k.key, `${k.more ? '> ' : ''}${int(k.events)}`]), 1) || 'No events in these days.')
      + `${e.as_of ? `\n\n${F.asOfLine(e.as_of)}` : ''}`);
  },
  async range() {
    if (!rangeDays(args[0])) fail(`Use a whole number of days such as 45d, or one of: ${RANGES.map(([k, l]) => `${k} (${l})`).join(', ')}`);
    await move('range', args[0]);
  },
  async fix() {
    if (!/^(\d{4}-\d{2}-\d{2}|off)$/.test(args[0] || '')) fail('Name the last day, wb fix 2026-11-10, or wb fix off to let the days roll.');
    await move('fix', args[0] === 'off' ? null : args[0]);
  },
  async compare() {
    if (!['on', 'off'].includes(args[0])) fail('Say on or off: wb compare on');
    await move('compare', args[0] === 'on');
  },
  show: () => move('show', args[0] || ''),
  reset: () => move('reset'),
  async fields() {
    const { fields, measures } = await call('/api/fields');
    console.log(grid(['Field', 'Name', 'Definition (draft)'], fields.map((f) => [f.key, f.label, f.definition]), 3));
    // CVL-994 A8: the measures too, worded for this data (the contract says "with definitions").
    console.log(`\n${grid(['Measure', 'Name', 'Definition'], measures.map((m) => [m.key, m.label, m.definition]), 3)}`);
  },
  async values() {
    const d = field(args[0]), { values } = await call(`/api/values?field=${d.key}`);
    console.log(values.map((v) => { const l = F.valueLabel(v.value, d.key); return `${String(int(v.n)).padStart(8)}  ${l}${l !== v.value ? `  (${v.value})` : ''}`; }).join('\n') || 'No users in the question on screen.');
  },
  async report() {
    if (!args[0]) fail('Say which project: wb report "Project name"   (projects: the [Name] at the front of wb notes titles)');
    console.log((await call(`/api/report?project=${encodeURIComponent(args.join(' '))}`)).text);
  },
  async notes() {
    const { store, notes } = await call('/api/notes');
    if (flags.has('--json')) return console.log(JSON.stringify({ store, notes }, null, 2));
    if (store === 'memory') console.log('The notebook is in memory until its database login exists: it is lost when the workbench restarts.\n');
    console.log(notes.map((n) => `${n.id.slice(0, 8)}  ${n.status.padEnd(5)}  ${n.kind.padEnd(8)}  ${n.title}${n.next_step ? `\n          next: ${n.next_step}` : ''}${n.body ? `\n          ${n.body.split('\n').join('\n          ')}` : ''}`).join('\n') || 'Nothing saved yet. Save the question on screen with: wb save "title" "note"');
  },
  async save() {
    if (!args[0]) fail('Give it a title: wb save "Paid social converts worse on mobile" "the note"');
    const { question } = await call('/api/question');
    const made = await call('/api/notes', { kind: 'analysis', title: args[0], body: args[1] || null, question, created_by: 'claude' });
    const t = made.totals;
    console.log(`Saved ${made.id.slice(0, 8)}: ${made.title}\n  ${made.from_date} to ${made.to_date}: ${int(t.users)} users, ${int(t.converted)} converted (${pct(t.rate)})`);
  },
  async note() {
    if (!args[0]) fail('Give it a title: wb note "title" "text"');
    const made = await call('/api/notes', { kind: 'note', title: args[0], body: args[1] || null, created_by: 'claude' });
    console.log(`Saved ${made.id.slice(0, 8)}: ${made.title}`);
  },
  async add() {
    const n = await pick(args[0]);
    if (!args[1]) fail('Say what to add: wb add <id> "text"');
    await call('/api/notes/update', { id: n.id, body: [n.body, args[1]].filter(Boolean).join('\n') });
    console.log(`Added to ${n.id.slice(0, 8)}.`);
  },
  async funnel() {
    const q = new URLSearchParams();
    for (const s of args) q.append('step', s);
    const f = await call(`/api/funnel?${q}`);
    console.log(`Funnel on ${f.users.toLocaleString('en')} users (${f.source}${f.site ? `, ${f.site}` : ''}), ${F.dayIso(f.from, f.days?.zone)} to ${F.dayIso(f.to - 1, f.days?.zone)} ${f.days?.zone || 'UTC'}`);
    const people = flags.has('--people'), dropped = people && f.recordings === 'read' ? f.dropped : null;
    f.steps.forEach((s, i) => console.log(`${String(i + 1).padStart(2)}. ${s.label.padEnd(34)} ${s.users.toLocaleString('en').padStart(9)}  ${s.ofFirst == null ? '' : `${(s.ofFirst * 100).toFixed(1).padStart(5)}% of step 1`}${s.ofPrevious == null ? '' : `, ${(s.ofPrevious * 100).toFixed(1)}% of the step before`}${s.revenue?.length ? `  |  ${s.revenue.map((x) => `${F.money(x.amount, x.currency)} from ${x.orders.toLocaleString('en')} orders, ${F.money(x.aov, x.currency)} average`).join(' · ')}` : ''}`));
    if (!f.steps[0]?.users) console.log(`\n0 people did step 1 (${f.steps[0]?.label}) in these days.`); // CVL-994 A10: a 0 is an answer
    for (const n of f.notes || []) console.log(`\nNote: ${n}`); // a step nobody could reach, or one that keeps almost nobody
    // Counts by default; the people themselves only when asked (--people), as the workbench quotes counts.
    const lost = people ? [] : f.steps.slice(1).map((s, i) => [i + 2, f.steps[i].users - s.users]).filter(([, n]) => n > 0);
    if (lost.length) console.log(`\n${lost.map(([n, k]) => `Dropped before step ${n}: ${int(k)} people`).join('\n')}`);
    if (!people && f.dropped) console.log('The newest who dropped at each step, and their recordings: add --people');
    // CVL-1001: the dropped people with a recording, per step (the newest 20 who did the step before and not this one).
    if (dropped) for (const [i, list] of dropped.entries()) {
      const rec = list.filter((x) => x.recorded > 0);
      if (!list.length) continue;
      console.log(`\nDropped before step ${i + 2} (newest ${list.length}): ${rec.length} have a recorded visit${rec.length ? '' : '.'}`);
      for (const x of rec) console.log(`  ${x.id}  ${recLink(x.recording)}`);
    }
    if (f.as_of) console.log(`\n${F.asOfLine(f.as_of)}`); // CVL-994 A5
    if (dropped) console.log(`\nRecordings open ${recWhere(dropped.flat().find((x) => x.recording)?.recording)}. Their stories: wb user <id>`);
  },
  async delete() {
    const n = await pick(args[0]);
    await call('/api/notes/delete', { id: n.id });
    console.log(`Deleted ${n.id.slice(0, 8)} "${n.title}".`);
  },
  async status() {
    const n = await pick(args[0]);
    if (!['open', 'done', 'acted'].includes(args[1])) fail('Say open, done or acted: wb status <id> done');
    await call('/api/notes/update', { id: n.id, status: args[1], ...(args[2] ? { next_step: args[2] } : {}) });
    console.log(`${n.id.slice(0, 8)} is ${args[1]}.`);
  },
  async preview() {
    if (!args[0]) fail('Say which preview: retag, bot, internal, event or page. See: wb help');
    const q = new URLSearchParams({ kind: args[0] });
    for (const f of flags) { const m = /^--(\w+)=([\s\S]*)$/.exec(f); if (m) q.set(m[1], m[2]); }
    console.log((await call(`/api/preview?${q}`)).text);
  },
  async token() {
    // Only term.mjs knows where the secret is kept; it is read from this machine's own file, never over the network.
    const { createTerm } = await import('./term.mjs');
    const local = createTerm().link(PORT);
    // The public address, when one is set up (the unit's EnvironmentFile, see access.mjs).
    let host = null;
    try { host = ((await import('node:fs')).readFileSync(`${(await import('node:os')).homedir()}/.config/cvl-workbench/public.env`, 'utf8').match(/^WB_PUBLIC_HOST=(\S+)$/m) || [])[1] || null; } catch { /* none set up */ }
    console.log(`Open this once in the browser on your PC (through the ssh tunnel). The page keeps the secret; do not share it:\n\n${local}`);
    if (host) console.log(`\nOr, on a phone or any browser, after signing in at https://${host}:\n\n${local.replace(/^http:\/\/localhost:\d+/, `https://${host}`)}`);
  },
};

/** One live site by name or address: an exact name or a part of its address first, then a part of its name. */
async function findSite(typed) {
  const q = typed.trim().toLowerCase();
  const { sites } = await call('/api/sites');
  const hits = sites.filter((s) => s.name.toLowerCase() === q || s.url.toLowerCase().includes(q));
  const found = hits.length ? hits : sites.filter((s) => s.name.toLowerCase().includes(q));
  if (found.length !== 1) fail(found.length ? `"${typed}" fits ${found.length} sites: ${found.slice(0, 8).map((s) => s.name).join(', ')}. Be more exact.` : `No site called "${typed}". List them with: wb sites`);
  return found[0];
}

/** The site, page and device of a page command: --site=<name> (CVL-1007: names the site, so the read never depends on
 *  the shared screen), --device=desktop|mobile. Without --site, the site on screen. */
async function pageQs(path, needed) {
  if (needed && !path) fail('Say which page: e.g. wb heat /pricing   (pages with clicks: wb pages)');
  if (path && !path.startsWith('/')) fail('A page is a path that starts with /, e.g. /pricing');
  const q = new URLSearchParams();
  const site = [...flags].find((f) => f.startsWith('--site='))?.slice(7);
  if (site) q.set('site', (await findSite(site)).id);
  if (path) q.set('path', path);
  const d = [...flags].find((f) => f.startsWith('--device='))?.slice(9);
  if (d && d !== 'desktop' && d !== 'mobile') fail('--device is desktop or mobile (phones and tablets).');
  if (d) q.set('device', d);
  return q.toString();
}
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
// CVL-994 (Orch, 1 Dec): a page read's days, in the zone it was read in (the site's own, or UTC), and why when UTC.
const span = (x) => `${F.dayIso(x.from, x.zone || 'UTC')} to ${F.dayIso(x.to - 1, x.zone || 'UTC')} (${x.zone || 'UTC'})${x.zone_note ? ` [${x.zone_note}]` : ''}`;

async function pick(id) {
  if (!id) fail('Give the note id (from wb notes).');
  const { notes } = await call('/api/notes');
  const found = notes.filter((n) => n.id.startsWith(id));
  if (found.length !== 1) fail(found.length ? 'More than one note starts like that: give more of the id.' : 'No note with that id. List them with: wb notes');
  return found[0];
}

await (run[cmd || 'help'] || (() => fail(`No command called "${cmd}".\n\n${HELP}`)))();
