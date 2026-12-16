// THE TOOL CONTRACT: the one list of what an AI may do with the workbench.
//
// [removed when published: a note that named a real site or a private business detail]
// Ask panel, the locked Claude in the Terminal tab and any MCP client see the same answers as
// a person typing wb. When the workbench moves into the app (owner ruling Q4, 23 Nov), these
// same names, inputs and answers become tools on apps/mcp-server and in the product's Ask; only
// `wb` (how a tool runs here) is replaced. Every tool there also carries workspace_id and is
// checked against the caller's seat (Q6); here the site is the one on screen.
//
// Deliberately NOT here: applying or undoing an edit (only the previews: the owner applies on the screen, signed in,
// CVL-994 B6), deleting notes, and the
// terminal secret. A tool that is not in this list cannot be called.

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const FIELD = str('A field key, from workbench_fields (e.g. first_channel, device, country).');
// The product's channels (channel-rules.ts CHANNELS, as preview.js): a retag gives one of these.
const CHANNELS = ['paid_search', 'paid_social', 'paid_shopping', 'paid_other', 'organic_search', 'organic_social', 'organic_shopping',
  'email', 'ai', 'referral', 'campaign', 'direct'];
const MATCH = {
  channel: str('Visits whose entry channel is exactly this.'), referrer: str('Visits whose referring domain is exactly this.'),
  source: str('Visits whose utm_source is exactly this.'), campaign: str('Visits whose utm_campaign is exactly this.'),
  landing: str('Visits whose landing page is this path, or starts with it when written /prefix/*.'),
  country: str('Visits from this country.'), device: str('Visits on this device.'),
};
const SITE = str('The site, by name or part of its address (from workbench_sites). Always named: never the site on screen by default.', { maxLength: 200 });
const PAGE = str('A page path that starts with /, e.g. /pricing.', { pattern: '^/[^\\s]{0,299}$' });
const DEVICE = { type: 'string', enum: ['desktop', 'mobile'], description: 'desktop, or mobile (phones and tablets). Leave out for both.' };
// Flags a wb command takes from named inputs: { a: 'x' } → --a=x
const flags = (input, keys) => keys.filter((k) => input[k] != null && input[k] !== '').map((k) => `--${k}=${input[k]}`);

export const TOOLS = [
  // Reading
  { name: 'workbench_where', description: 'The question on screen now (site, days, groups, filters) with its totals, and the number open on it. Start here.', input: obj(), wb: () => ['where'] },
  { name: 'workbench_answer', description: 'The table for the question on screen: one row per group with users, visits, events, converted and rate.', input: obj({ all: { type: 'boolean', description: 'Every row instead of the first 20.' }, revenue: { type: 'boolean', description: 'false: leave revenue out, a lighter read (revenue is read unless this is false).' } }), wb: (i) => ['answer', ...(i.all ? ['--all'] : []), ...(i.revenue === false ? ['--no-revenue'] : [])] },
  { name: 'workbench_fields', description: 'The fields the current data can group and filter by, with definitions.', input: obj(), wb: () => ['fields'] },
  { name: 'workbench_values', description: "A field's values among the users on screen, with counts.", input: obj({ field: FIELD }, ['field']), wb: (i) => ['values', i.field] },
  { name: 'workbench_sites', description: 'The sites live data can read.', input: obj(), wb: () => ['sites'] },
  { name: 'workbench_users', description: 'The users behind the number open on screen (or behind the whole question), latest first, 50 at a time.', input: obj({ offset: { type: 'integer', minimum: 0, description: 'Where to start, for the next 50.' } }), wb: (i) => ['users', ...(i.offset ? [`--offset=${i.offset}`] : [])] },
  { name: 'workbench_user', description: 'What one user did, visit by visit and event by event. Ids come from workbench_users.', input: obj({ id: str('The user id.') }, ['id']), wb: (i) => ['user', i.id] },
  { name: 'workbench_funnel', description: 'A funnel on the users of the question on screen. Steps are page:/path, page:/prefix/* or event:name (names from workbench_events); 2 to 8 steps. Counts per step; a step nobody could reach, or one that keeps almost nobody, comes with a note.', input: obj({ steps: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 8 }, people: { type: 'boolean', description: 'Live: also the newest 20 who dropped at each step, and their recordings.' } }, ['steps']), wb: (i) => ['funnel', ...i.steps, ...(i.people ? ['--people'] : [])] },
  { name: 'workbench_events', description: "The named site's event names in the dates on screen, busiest first, with how many were sent (busy names: \"more than\" a cap): what a funnel's event:name steps can be.", input: obj({ site: SITE }, ['site']), wb: (i) => ['events', `--site=${i.site}`] },
  // What people did on a page (CVL-1001; CVL-1007: every call names its site, so it never depends on, nor moves, the
  // shared screen). The dates are the screen's. Live data only; counts come from stored hourly roll-ups.
  { name: 'workbench_pages', description: 'The pages of a site with the most clicks in the dates on screen, to pick a page from.', input: obj({ site: SITE }, ['site']), wb: (i) => ['pages', `--site=${i.site}`] },
  { name: 'workbench_heat', description: 'The elements clicked on one page: name, selector, clicks, rage clicks, dead clicks and the visits that clicked. Names come from the last 2 days of clicks.', input: obj({ site: SITE, path: PAGE, device: DEVICE }, ['site', 'path']), wb: (i) => ['heat', i.path, `--site=${i.site}`, ...flags(i, ['device'])] },
  { name: 'workbench_scroll', description: 'How far the visits that opened a page scrolled it (25, 50, 75, 90 and 100 percent). Reads the last days of the range: 14 at most, and fewer on a busy page, where the answer says how many it read and why.', input: obj({ site: SITE, path: PAGE, device: DEVICE }, ['site', 'path']), wb: (i) => ['scroll', i.path, `--site=${i.site}`, ...flags(i, ['device'])] },
  { name: 'workbench_friction', description: 'Rage and dead clicks per page, busiest first. Dead clicks run high (a press that clears a field or starts a download counts).', input: obj({ site: SITE, device: DEVICE }, ['site']), wb: (i) => ['friction', `--site=${i.site}`, ...flags(i, ['device'])] },
  { name: 'workbench_outbound', description: 'Where outbound clicks went, by destination site (never the link itself), for the whole site or from one page.', input: obj({ site: SITE, path: PAGE }, ['site']), wb: (i) => ['outbound', ...(i.path ? [i.path] : []), `--site=${i.site}`] },
  { name: 'workbench_recordings', description: 'The users with a recorded visit on the named site, each with a link to the app player (the owner signs in there). With no filter on the question on screen: the people behind the newest recordings in the dates (50 at most), and how many recordings it looked at. With a filter or an open number: those among the question\'s users.', input: obj({ site: SITE }, ['site']), wb: (i) => ['recordings', `--site=${i.site}`] },
  // Skills (CVL-1007): the workbench playbooks. Read-only; the same files a terminal reads with wb skills / wb skill.
  { name: 'workbench_skills', description: 'The workbench skills: step-by-step playbooks for jobs like finding who converts, diagnosing a drop, building a funnel or reading page behaviour. Each has a name and when to use it. Open one with workbench_skill_read before the job.', input: obj(), wb: () => ['skills'] },
  { name: 'workbench_skill_read', description: 'One workbench skill in full, or one of its reference files.', input: obj({ name: str('The skill, as workbench_skills names it.', { pattern: '^[a-z0-9-]{1,60}$' }), file: str('A reference file the skill names, like references/limits.md.', { pattern: '^references/[a-z0-9-]{1,60}\\.md$' }) }, ['name']), wb: (i) => ['skill', i.name, ...(i.file ? [i.file] : [])] },
  // Moving the screen (the open workbench window follows)
  { name: 'workbench_site', description: 'Read live data for this site (by name or address).', input: obj({ name: str('Site name or part of its address.') }, ['name']), wb: (i) => ['site', i.name] },
  { name: 'workbench_group', description: 'Group by one or two fields, or by none.', input: obj({ fields: { type: 'array', items: { type: 'string' }, maxItems: 2, description: 'Field keys; empty for none.' } }, ['fields']), wb: (i) => ['group', ...(i.fields.length ? i.fields : ['none'])] },
  { name: 'workbench_filter', description: 'Keep only users with a value (only), keep users with this value too (also), or leave them out (exclude).', input: obj({ how: { type: 'string', enum: ['only', 'also', 'exclude'] }, field: FIELD, value: str('The value, as workbench_values lists it.') }, ['how', 'field', 'value']), wb: (i) => [i.how, i.field, i.value] },
  { name: 'workbench_unfilter', description: 'Remove the filters on one field, or all filters when no field is given.', input: obj({ field: FIELD }), wb: (i) => ['unfilter', ...(i.field ? [i.field] : [])] },
  { name: 'workbench_measure', description: 'Chart this measure.', input: obj({ measure: { type: 'string', enum: ['users', 'visits', 'events', 'converted', 'rate', 'revenue', 'aov'] } }, ['measure']), wb: (i) => ['measure', i.measure] },
  { name: 'workbench_sort', description: 'Order the table: by a measure, by the group itself, or by the change; high to low unless asc.', input: obj({ by: { type: 'string', enum: ['users', 'visits', 'events', 'converted', 'rate', 'revenue', 'aov', 'group', 'change'] }, asc: { type: 'boolean', description: 'Low to high.' } }, ['by']), wb: (i) => ['sort', i.by, ...(i.asc ? ['asc'] : [])] },
  { name: 'workbench_range', description: 'The date range: today, 7d, 28d, 90d, or any whole number of days such as 45d.', input: obj({ range: str('e.g. 7d', { pattern: '^(today|\\d{1,4}d)$' }) }, ['range']), wb: (i) => ['range', i.range] },
  { name: 'workbench_compare', description: 'Compare with the period before, or stop comparing.', input: obj({ on: { type: 'boolean' } }, ['on']), wb: (i) => ['compare', i.on ? 'on' : 'off'] },
  { name: 'workbench_reset', description: 'Back to the starting question for this data.', input: obj(), wb: () => ['reset'] },
  // The notebook: saving is allowed; deleting is the owner's, on screen.
  { name: 'workbench_notes', description: 'Saved analyses and notes, newest first.', input: obj(), wb: () => ['notes'] },
  { name: 'workbench_save', description: 'Save the question on screen to the notebook with a title and a note.', input: obj({ title: str('Short title.', { maxLength: 200 }), note: str('The finding.', { maxLength: 4000 }) }, ['title']), wb: (i) => ['save', i.title, ...(i.note ? [i.note] : [])] },
  // Write PREVIEWS: what a change would do. Nothing is written; applying comes in the app, with approval and undo.
  { name: 'preview_retag', description: 'PREVIEW ONLY (Ask never applies; the owner can, on the screen). Visits that match would get a new entry channel: how many, and channel counts now and after.', input: obj({ ...MATCH, to: { type: 'string', enum: CHANNELS, description: 'The new channel.' } }, ['to']), wb: (i) => ['preview', 'retag', ...flags(i, [...Object.keys(MATCH), 'to'])] },
  { name: 'preview_mark', description: 'PREVIEW ONLY (Ask never applies; the owner can, on the screen). Visits that match would be marked as bots or internal and leave every count: how many, and totals now and after. A converted visit is never marked as a bot.', input: obj({ ...MATCH, as: { type: 'string', enum: ['bot', 'internal'] } }, ['as']), wb: (i) => ['preview', i.as, ...flags(i, Object.keys(MATCH))] },
  { name: 'preview_event_meaning', description: 'PREVIEW ONLY (Ask never applies; the owner can, on the screen). Past visits with the event would start (as=conversion) or stop (as=not) counting as converted: converted visits and rate now and after. New visits are not affected. 28 days at most.', input: obj({ event: str('The event key, e.g. add_to_cart.'), as: { type: 'string', enum: ['conversion', 'not'] } }, ['event', 'as']), wb: (i) => ['preview', 'event', ...flags(i, ['event', 'as'])] },
  { name: 'preview_page_type', description: 'PREVIEW ONLY (set in the app, not here). Pages whose path matches would get a page type: how many pages and views. 28 days at most.', input: obj({ path: str('/pricing for one page, /blog/* for a section.'), type: str('The page type, e.g. article.') }, ['path', 'type']), wb: (i) => ['preview', 'page', ...flags(i, ['path', 'type'])] },
];

const BY = new Map(TOOLS.map((t) => [t.name, t]));

/** The wb arguments for a call, after checking the input against the tool's schema. Throws on anything else. */
export function argvFor(name, input = {}) {
  const t = BY.get(name);
  if (!t) throw new Error(`No tool called "${name}".`);
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Input must be an object.');
  const { properties, required } = t.input;
  for (const k of Object.keys(input)) if (!properties[k]) throw new Error(`${name} takes no "${k}".`);
  for (const k of required) if (input[k] == null) throw new Error(`${name} needs "${k}".`);
  for (const [k, v] of Object.entries(input)) {
    const p = properties[k];
    // No value may start with '-': wb would read it as one of its own flags.
    const ok = p.type === 'string' ? typeof v === 'string' && !v.startsWith('-') && v.length <= (p.maxLength || 300) && (!p.enum || p.enum.includes(v)) && (!p.pattern || new RegExp(p.pattern).test(v))
      : p.type === 'boolean' ? typeof v === 'boolean'
        : p.type === 'integer' ? Number.isInteger(v) && v >= 0 && v <= 1e6
          : Array.isArray(v) && v.length <= (p.maxItems || 8) && v.length >= (p.minItems || 0) && v.every((x) => typeof x === 'string' && !x.startsWith('-') && x.length <= 300);
    if (!ok) throw new Error(`${name}: "${k}" is not valid.`);
  }
  return t.wb(input);
}

/** The list as MCP serves it. */
export const mcpTools = () => TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: !/^workbench_(site|group|filter|unfilter|measure|sort|range|compare|reset|save)$/.test(t.name) } }));
