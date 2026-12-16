// CVL-994 C8 S1: the workbench's reads, in the product, for ONE site: the caller's.
//
// The counting is the lab's own code, copied at one commit (./lab, held to manifest.json by
// scripts/workbench-lab-pin.mjs). This file is what the lab's server does around it (serve.mjs at that commit, the
// lines named beside each read), for a caller who is a member of one site instead of an owner who reads every site:
//   - the site is the one given here. A question's own source and site are overwritten before the lab's parser reads it;
//   - every statement goes through ./lab/db.js, which binds its values, refuses a statement that does not name this
//     site and gives each its own time limit;
//   - the site's name is this module's own read of one row. The lab's list of every site is never asked for;
//   - revenue is read only when a question asks for it (see `ask` and `reading`). The lab reads it unless told not to.
// A question is the lab's query text: "range=7d&g=device&f=country:is:AE" (./lab/state.js reads it and drops what it
// does not know). Not here: the terminal, Ask, notes, SEO and the shared screen. They stay in the lab.
import { createAnswers, plain } from './lab/answer.js';
import { bounded, boundDb, isUuid } from './lab/db.js';
import { createHeat } from './lab/heat.js';
import { createLive } from './lab/live.js';
import { parse, toHash } from './lab/state.js';

// ponytail: two limits, chosen and not measured. Reads of visits and raw events get the door's most; reads of stored
// [removed when published: a note that named a real site or a private business detail]
const LONG_MS = 20_000;
const SHORT_MS = 10_000;
// CVL-1070: neither is ever above the cap the driver's pool puts on one query (10 s on the platform: VERCEL_POOL in
// ../driver.ts). Above it the pool gives the read up at its cap while the statement runs on to its own limit, and the
// caller waits behind it for the rollback: 20 s of waiting to be told "longer than 10 seconds" (measured 3 Dec 2026).
// A driver that names no cap (a job, the workbench's own app, a test's database) keeps the two limits as they are.
const under = (driver, ms) => (driver?.queryCapMs > 0 ? Math.min(ms, driver.queryCapMs) : ms);

const oops = (code, message) => Object.assign(new Error(message), { code });
// A measure or a sort that makes the lab read revenue whatever `rev` says (answer.js, checkQuestion).
const money = (key) => /^(revenue|aov|rev:|aov:)/.test(key ?? '');
const NO_REVENUE = 'Revenue could not be read for this answer, so it has none. Its other figures are whole.';
const offsetOf = (o) => Math.min(1e6, Math.max(0, Math.floor(Number(o?.offset) || 0))); // serve.mjs:160

/**
 * The reads for one site. `driver` is the product's database driver, `workspaceId` the site of the caller's seat or
 * token. `now` (milliseconds) is taken as now for a site's own days: only a test gives one.
 */
export function workbenchReads(driver, workspaceId, { now = null } = {}) {
  if (!isUuid(workspaceId)) throw oops(400, 'A workbench read needs the id of one site.');
  const ws = String(workspaceId).toLowerCase();

  /**
   * The question as the lab reads it, on live data and on this site, whatever source or site its text names.
   * The lab reads revenue unless a question says rev=0. Here it is read only when a question asks: rev=1, or a revenue
   * [removed when published: a note that named a real site or a private business detail]
   */
  const ask = (question) => {
    const p = new URLSearchParams(String(question ?? '').replace(/^[^?]*\?/, ''));
    p.set('src', 'live');
    p.set('ws', ws);
    if (p.get('rev') === '1') p.delete('rev');
    else p.set('rev', '0');
    return toHash(parse(`?${p}`));
  };
  /**
   * CVL-1070: with a limit at the pool's cap two clocks end a slow read, and the pool's is the one that rings (pg's
   * "Query read timeout", which has no code). It is the read stopped for time all the same, so it is refused as
   * ./lab/db.js refuses that one, with the cap's seconds, and a door answers both alike. A driver that names no cap
   * cannot say how long that was: its error goes on as it is.
   */
  const inTime = (read) => (...asked) => read(...asked).catch((e) => {
    throw driver?.queryCapMs > 0 && String(e?.message).includes('Query read timeout')
      ? oops(504, `This took longer than ${driver.queryCapMs / 1000} seconds for these dates. Try fewer days.`) : e;
  });
  /**
   * One read of a question. Two things around it are this module's own:
   *   - the text an answer gives back is the lab's, where revenue is read unless the text says rev=0. Given back from
   *     here that text says rev=1, so an answer's own question, asked again, is the same answer;
   *   - a question that asks for revenue on a login that may not read purchases (0613 grants them to the workbench's
   *     reader only) is answered without it, counted by users, and says so: revenue "unavailable", and why. Any other
   *     failure is thrown, and so is this one when the question did not ask for revenue.
   */
  const reading = (read) => inTime(async (question, ...more) => {
    const q = ask(question);
    try {
      const got = await read(q, ...more);
      return typeof got?.question === 'string' && !/[?&]rev=0(&|$)/.test(got.question) ? { ...got, question: `${got.question}&rev=1` } : got;
    } catch (e) {
      const st = parse(q);
      const dry = toHash({ ...st, rev: false, measure: money(st.measure) ? 'users' : st.measure, sort: money(st.sort?.key) ? null : st.sort });
      if (dry === q || !/permission denied/i.test(String(e?.message))) throw e;
      return { ...(await read(dry, ...more)), revenue: 'unavailable', revenue_reason: NO_REVENUE };
    }
  });

  /** This site's row, by its id: what the lab takes from its list of every site. */
  const place = async () => {
    const [r] = (await bounded(driver, under(driver, SHORT_MS), 'select id, name, site_url from workspaces where id = $1', [ws])).rows;
    const site = r ? { id: r.id, name: r.name || r.site_url || r.id.slice(0, 8), url: r.site_url || '' } : null;
    return { site, sites: site ? [site] : [] };
  };

  // ponytail: the lab's modules are made anew for each read, so nothing they keep in memory outlives a call or is
  // shared between two callers. The lab keeps an answer for a minute; add that per site when a screen shows it needs it.
  const lab = (ms) => {
    const db = boundDb(driver, ws, under(driver, ms));
    const live = { ...createLive(db, { now }), place, listSites: async () => (await place()).sites };
    return { heat: createHeat(db, live.window, live.windowFor), answers: createAnswers({ live }), place, live };
  };
  /** An answer that must have numbers (serve.mjs:122-126): without the site's row there are none. */
  const numbers = async (answers, question, offset = 0) => {
    const a = await answers.answer(question, offset);
    if (a.needsSite) throw oops(404, 'This site was not found.');
    return a;
  };
  const recordedOf = (rec, id) => ({ recorded: rec.get(id)?.recorded ?? 0, recording: rec.get(id)?.link ?? null });
  /** One of the page reads (serve.mjs:380-388): the question's dates, this site, and the answer named with the site. */
  const page = (ms, read) => reading(async (q, opts = {}) => {
    const { heat, answers, place: where } = lab(ms), view = answers.check(q).view;
    const got = await read(heat, view, opts);
    return { site: (await where()).site?.name ?? null, ...got };
  });

  return {
    /** The fields and measures a question can be asked with: fixed lists, no read. serve.mjs:390 */
    fields: (question) => lab(SHORT_MS).answers.fields(ask(question)),

    /**
     * The headline of a question: totals, the period before, and the table. serve.mjs:341
     * `groups` is the product's own: each row's group values, in the order of the question's fields (null with none).
     * The lab's plain form has them by field name in each row (group_values); the MCP tools read this list.
     * `money` is the product's own too: the lab's plain form keeps a currency's amount and drops its orders. Here each
     * currency is [currency, amount, orders], for the total, the days before and each row, and `rest` marks the lab's
     * row of purchases that no counted visit made. Null when revenue was not read.
     */
    answer: reading(async (q) => {
      const a = await numbers(lab(LONG_MS).answers, q);
      const money = a.revenueRead ? { total: a.total.byCurrency, before: a.prev ? a.prev.byCurrency : null,
        rows: a.table.map((r) => ({ rest: !!r.gap, now: r.m.byCurrency, before: r.prev ? r.prev.byCurrency : null })) } : null;
      return { ...plain(a), groups: a.view.group.length ? a.table.map((r) => r.values) : null, money };
    }),

    /**
     * The whole of an answer, as the lab's screen reads it: the chart's series, the table and, with a number open, its
     * users from `offset` on. The headline above is cut from this. `sites` holds this site and no other. serve.mjs:340
     */
    model: reading((q, opts) => numbers(lab(LONG_MS).answers, q, offsetOf(opts))),

    /**
     * The product's own: the days a question means on this site, before anything is counted. Where they begin and end
     * (milliseconds), and the zone when the site counts its own days (null: whole UTC days). One small read, the same
     * one every counting read begins with (live.js windowFor).
     */
    days: reading(async (q) => {
      const { live, answers } = lab(SHORT_MS), w = await live.windowFor(answers.check(q).view);
      return { from: w.from, to: w.to, zone: w.zone ?? null };
    }),

    /** One field's values among the question's users. serve.mjs:342-346 */
    values: reading((q, field) => lab(LONG_MS).answers.values(q, String(field ?? ''))),

    /** A funnel on the question's users, with the newest people who dropped at each step and their recordings. serve.mjs:347-353 */
    funnel: reading(async (q, steps) => {
      const { heat, answers } = lab(LONG_MS);
      const f = await answers.funnel(q, steps);
      const rec = f.dropped ? await heat.recordedFor(answers.check(q).view, f.dropped.flat(), null, { from: f.from, to: f.to }) : null;
      return { ...f, dropped: rec ? f.dropped.map((ids) => ids.map((id) => ({ id, ...recordedOf(rec, id) }))) : null, recordings: rec ? 'read' : 'unavailable' };
    }),

    /**
     * The users behind the question, or behind the number open in it, each with their recorded visits. With
     * `recorded` on a question that has no filter and no open number: the people behind the newest recordings. serve.mjs:356-368
     */
    users: reading(async (q, opts) => {
      const { heat, answers, place: where } = lab(LONG_MS), st = parse(q);
      const name = async () => (await where()).site?.name ?? null;
      if (opts?.recorded && !st.filters.length && !st.open) {
        const view = answers.check(toHash(st)).view, got = await heat.recorded(view);
        return { question: toHash(view), source: 'live', sample: false, open: false, clicked: null, users: got.users, looked: got.looked, look_cap: got.cap, people_cap: got.people, recordings: 'read', site: await name() };
      }
      const a = await numbers(answers, toHash(st.open ? st : { ...st, open: { filters: [], t: null, n: null, who: null } }), offsetOf(opts));
      const rec = await heat.recordedFor(a.view, a.drill.rows.map((u) => u.id), null, { from: a.drill.from, to: a.drill.to });
      const users = rec ? a.drill.rows.map((u) => ({ ...u, ...recordedOf(rec, u.id) })) : a.drill.rows;
      return { question: toHash({ ...a.view, open: null }), source: a.source, sample: false, open: !!st.open, clicked: st.open?.n ?? null, matched: a.drill.count, users, recordings: rec ? 'read' : 'unavailable', site: await name() };
    }),

    /** What one user did in the question's dates: their visits, each with its recording, then their events. Null: no such user here. serve.mjs:370-377 */
    user: reading(async (q, id) => {
      const { heat, answers } = lab(SHORT_MS);
      const found = await answers.story(q, id);
      if (!found) return null;
      const view = answers.check(q).view, rec = found.visits ? await heat.recordedVisits(view, found.visits.map((v) => v.session)) : null;
      const visits = found.visits && rec ? found.visits.map((v) => ({ ...v, recording: rec.get(v.session) ?? null })) : found.visits;
      return { ...found, visits, recordings: rec ? 'read' : 'unavailable', source: view.src };
    }),

    /** The pages with the most clicks. */
    pages: page(SHORT_MS, (heat, view) => heat.pages(view)),
    /** One page's elements by clicks, with rage and dead clicks. Reads two days of raw clicks for the elements' names. */
    clicks: page(LONG_MS, (heat, view, { path = null, device = null }) => heat.clicks(view, { path, device })),
    /** How far one page was scrolled. Reads raw events. */
    scroll: page(LONG_MS, (heat, view, { path = null, device = null }) => heat.scroll(view, { path, device })),
    /** Where outbound clicks went: the host only. */
    outbound: page(SHORT_MS, (heat, view, { path = null }) => heat.outbound(view, { path })),
    /** Rage and dead clicks per page. */
    friction: page(SHORT_MS, (heat, view, { device = null }) => heat.friction(view, { device })),
  };
}
