// The SEO side of the workbench: every DataForSEO endpoint, ready to run, and what Convertlyft itself
// publishes for agents (its SEO tools and its playbooks).
//
// DataForSEO bills per call, so this module is the door:
//   - the list of endpoints is DataForSEO's own OpenAPI file (dfs-catalogue.json, built by
//     ops/dfs-catalogue.py); only an endpoint in it is ever called, with its listed method;
//   - a call goes to one of DataForSEO's two hosts and nowhere else: the real one (billed) or the
//     sandbox (free, sample answers);
//   - the login is read here and sent only to DataForSEO; it is in no answer and no file this writes;
//   - a day's billed calls stop at a cap (WB_DFS_DAILY_USD, 5 dollars unless set), counted from what
//     DataForSEO itself reported each call cost;
//   - every call is written down (who, what, the cost; never the request) in a file only its owner reads.
// Who may make a billed call is decided where the request arrives (serve.mjs): the signed-in owner
// or a holder of the workbench secret. The locked Ask AI has no tool that reaches this module.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listedFloor, listedPrice, rowsOf, SEO_TOOL } from './seo-shape.js';

export { listedPrice, rowsOf, SEO_TOOL };

const CATALOGUE = JSON.parse(readFileSync(new URL('./dfs-catalogue.json', import.meta.url), 'utf8'));
const BY = new Map(CATALOGUE.endpoints.map((e) => [`${e.m} ${e.p}`, e]));
const PARAM = /^[A-Za-z0-9_:-][A-Za-z0-9_.:-]{0,119}$/;
const MAX_TASKS = 100, TRAIL_SHOWN = 200, HOUR = 3600e3, DAY = 24 * HOUR;
const oops = (code, message) => Object.assign(new Error(message), { code });
const round = (v) => Math.round(v * 1e6) / 1e6; // DataForSEO prices go down to a millionth of a dollar

/** The DataForSEO login of this machine: from the environment, else the credentials file. The file has Windows line ends. */
function readLogin() {
  let text = '';
  try { text = readFileSync(join(homedir(), '.ai_credentials.env'), 'utf8'); } catch { /* no file: the environment may still have it */ }
  const read = (k) => (process.env[k] ?? (text.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] ?? '').replace(/\r/g, '').trim();
  const user = read('DATAFORSEO_LOGIN'), password = read('DATAFORSEO_PASSWORD');
  return user && password ? { user, password } : null;
}

/** What a request is about, for the trail: its first keyword, target or address. Short, and never the whole request. */
function about(body, params) {
  const t = Array.isArray(body) ? body[0] : null;
  const v = t && (t.keyword ?? t.target ?? t.url ?? t.keywords?.[0] ?? t.targets?.[0] ?? t.target1 ?? t.id);
  const text = typeof v === 'string' ? v : Object.values(params || {})[0];
  return typeof text === 'string' ? text.slice(0, 80) : null;
}

export function createSeo({
  login = readLogin(), fetch: send = fetch, home = homedir(), now = Date.now,
  cap = Number(process.env.WB_DFS_DAILY_USD) > 0 ? Number(process.env.WB_DFS_DAILY_USD) : 5,
  origins = {}, site = 'https://convertlyft.example',
} = {}) {
  const origin = { live: origins.live || CATALOGUE.server, sandbox: origins.sandbox || CATALOGUE.sandbox };
  const auth = login ? `Basic ${Buffer.from(`${login.user}:${login.password}`).toString('base64')}` : null;
  const dir = join(home, '.config', 'cvl-workbench'), file = join(dir, 'seo-runs.jsonl');
  let account = null, published = null;

  // ponytail: the trail is one file read whole each time; rotate it by month when it passes a few thousand lines.
  // The trail is the only record of the day's spend, so it is read to fail closed: a line that is not a run (torn by a
  // crash in the middle of an append, or edited badly) is counted as damage, never skipped, and so is a file that is
  // there and cannot be read. Only "no file yet" means nothing was spent.
  const isRun = (r) => r !== null && typeof r === 'object' && Number.isFinite(r.at) && (r.cost == null || (Number.isFinite(r.cost) && r.cost >= 0));
  function trail() {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (err) { return { list: [], damaged: err.code === 'ENOENT' ? 0 : 1 }; }
    const list = []; let damaged = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let r = null;
      try { r = JSON.parse(line); } catch { /* counted below */ }
      if (isRun(r)) list.push(r); else damaged++;
    }
    return { list, damaged };
  }
  function write(entry) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fresh = !existsSync(file);
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    if (fresh) chmodSync(file, 0o600);
  }
  const spentToday = (list) => { const from = Math.floor(now() / DAY) * DAY; return round(list.filter((r) => r.mode === 'live' && r.at >= from).reduce((a, r) => a + (r.cost || 0), 0)); };

  /** The account's own price list and balance (a free call), kept for an hour; null when there is no login or no answer. */
  async function readAccount() {
    if (!auth) return null;
    if (account && now() - account.at < HOUR) return account;
    try {
      const r = await send(`${origin.live}/v3/appendix/user_data`, { headers: { authorization: auth }, signal: AbortSignal.timeout(20e3) });
      const me = (await r.json())?.tasks?.[0]?.result?.[0];
      if (!me?.price) return null;
      account = { at: now(), price: me.price, balance: typeof me.money?.balance === 'number' ? me.money.balance : null };
      return account;
    } catch { return null; }
  }

  function catalogue() {
    const apis = new Map();
    for (const e of CATALOGUE.endpoints) apis.set(e.api, (apis.get(e.api) || 0) + 1);
    return {
      source: CATALOGUE.source, commit: CATALOGUE.commit, date: CATALOGUE.date,
      apis: [...apis].map(([api, count]) => ({ api, count })),
      endpoints: CATALOGUE.endpoints.map((e) => ({ m: e.m, p: e.p, api: e.api, kind: e.kind, d: e.d })),
    };
  }

  /** One endpoint with its request fields, DataForSEO's own example and this account's listed price. */
  async function endpoint(m, p) {
    const e = BY.get(`${m} ${p}`);
    if (!e) return null;
    return { ...e, fields: e.fields ? CATALOGUE.schemas[e.fields] : [], price: listedPrice((await readAccount())?.price, e.p) };
  }

  /** Checks a run and gives the address to call. Throws 400 on anything that is not a listed endpoint asked the listed way. */
  function target({ mode, m, p, params, body }) {
    if (mode !== 'live' && mode !== 'sandbox') throw oops(400, 'mode is sandbox (free sample answers) or live (billed).');
    const e = typeof m === 'string' && typeof p === 'string' ? BY.get(`${m} ${p}`) : null;
    if (!e) throw oops(400, 'That is not an endpoint in DataForSEO’s list.');
    const given = params && typeof params === 'object' && !Array.isArray(params) ? params : {}, names = (e.params || []).map((x) => x.n);
    for (const k of Object.keys(given)) if (!names.includes(k)) throw oops(400, `This endpoint takes no "${k}" in its address.`);
    let path = e.p;
    for (const n of names) {
      const v = given[n];
      if (typeof v !== 'string' || !PARAM.test(v) || v.includes('..')) throw oops(400, `Give "${n}" for the address: letters, digits, dots, dashes and underscores.`);
      path = path.replace(`{${n}}`, encodeURIComponent(v));
    }
    let tasks = 0;
    if (e.m === 'POST') {
      if (!Array.isArray(body) || body.length < 1 || body.length > MAX_TASKS || body.some((t) => !t || typeof t !== 'object' || Array.isArray(t))) throw oops(400, `The request is a list of 1 to ${MAX_TASKS} tasks, each an object, as in the example.`);
      tasks = body.length;
    }
    const url = new URL(origin[mode] + path);
    if (url.origin !== new URL(origin[mode]).origin || url.pathname !== path) throw oops(400, 'That address is not the endpoint’s.'); // belt and braces: the address is exactly the listed path
    return { e, url, tasks };
  }

  // Billed runs take turns, so each is checked against what the one before it cost.
  // ponytail: one queue in this process; a slow call (150 s at most) holds the next billed one. A lock file if a second process ever runs billed calls.
  let turn = Promise.resolve();
  const inTurn = (fn) => { const mine = turn.then(fn, fn); turn = mine.then(() => {}, () => {}); return mine; };
  /** Runs one endpoint. `by` is who asked, for the trail. */
  const run = (input, by) => (input?.mode === 'live' ? inTurn(() => runOne(input, by)) : runOne(input, by));
  async function runOne(input, by) {
    const { e, url, tasks } = target(input || {});
    if (!auth) throw oops(503, 'This machine has no DataForSEO login (DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD).');
    const mode = input.mode;
    let floor = 0;
    if (mode === 'live') {
      const { list, damaged } = trail();
      if (damaged) throw oops(429, `The spend log has ${damaged} line${damaged === 1 ? '' : 's'} that cannot be read (${file}), so today’s spend is not known and billed calls are stopped. Mend the log (take out or repair the damaged line${damaged === 1 ? '' : 's'}), then run this again. The free sample run still works.`);
      const spent = spentToday(list);
      floor = listedFloor(listedPrice((await readAccount())?.price, e.p), Math.max(1, tasks));
      if (spent >= cap || round(spent + floor) > cap) {
        throw oops(429, `Today’s DataForSEO cap is $${cap}: $${spent} is spent${floor ? ` and this call is listed at $${round(floor)} or more` : ''}. It starts again at 00:00 UTC; the cap is WB_DFS_DAILY_USD.`);
      }
    }
    const entry = { at: now(), by, mode, m: e.m, p: e.p, tasks, about: about(input.body, input.params), code: null, message: null, cost: 0, ms: 0 };
    let data, http;
    try {
      const r = await send(url, { method: e.m, headers: { authorization: auth, ...(e.m === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...(e.m === 'POST' ? { body: JSON.stringify(input.body) } : {}), signal: AbortSignal.timeout(150e3) });
      http = r.status;
      data = await r.json();
    } catch (err) {
      entry.ms = now() - entry.at;
      entry.message = err.name === 'TimeoutError' ? 'no answer in 150 seconds' : 'no answer';
      // A billed call that got no answer here may still have been charged there, so it counts at its listed price
      // (nothing, when the list has none for it); the balance is read again next time.
      if (mode === 'live' && floor) { entry.cost = round(floor); entry.message += '; counted at its listed price'; }
      write(entry);
      account = null;
      throw oops(502, `DataForSEO did not answer${err.name === 'TimeoutError' ? ' within 150 seconds' : ''}. ${mode === 'live' ? 'If it was charged, the balance below shows it.' : ''}`.trim());
    }
    Object.assign(entry, { ms: now() - entry.at, code: data?.status_code ?? null, message: typeof data?.status_message === 'string' ? data.status_message.slice(0, 200) : null, cost: mode === 'live' && typeof data?.cost === 'number' ? data.cost : 0 });
    write(entry);
    if (mode === 'live') account = null; // the balance moved
    return { mode, http, status_code: entry.code, status_message: entry.message, cost: entry.cost, ms: entry.ms, data };
  }

  /** Today's spend against the cap, the balance, and the trail, newest first. */
  async function runs() {
    const { list, damaged } = trail();
    return { cap, spent: spentToday(list), damaged, file: damaged ? file : null, balance: (await readAccount())?.balance ?? null, runs: list.slice(-TRAIL_SHOWN).reverse() };
  }

  /** What Convertlyft publishes for agents, read from its public pages and kept ten minutes: the SEO tools and every playbook. */
  async function product() {
    if (!site) throw oops(503, 'Reading convertlyft.example is off here.');
    if (published && now() - published.read_at < 600e3) return published;
    try {
      const [caps, skills] = await Promise.all(['/api/public/capabilities', '/.well-known/skills/index.json'].map(async (p) => {
        const r = await send(`${site}${p}`, { signal: AbortSignal.timeout(20e3) });
        if (!r.ok) throw new Error(`${p} answered ${r.status}`);
        return r.json();
      }));
      const writes = new Set(caps.writes?.tools || []);
      published = {
        read_at: now(), site, api_version: caps.api_version ?? null, mcp: caps.mcp?.endpoint ?? null,
        tools: (caps.mcp?.tools || []).filter((t) => SEO_TOOL.test(t?.name || '')).map((t) => ({ name: t.name, title: t.title || t.name, scopes: Array.isArray(t.scopes) ? t.scopes : [], writes: writes.has(t.name) })),
        playbooks: (skills.skills || []).filter((s) => /^[a-z0-9-]+$/.test(s?.name || '')).map((s) => ({ name: s.name, description: String(s.description || ''), url: `${site}/.well-known/skills/${s.name}/SKILL.md` })),
      };
      return published;
    } catch (err) { throw oops(502, `convertlyft.example did not give its published list (${err.message}).`); }
  }

  return { available: !!auth, catalogue, endpoint, run, runs, product };
}
