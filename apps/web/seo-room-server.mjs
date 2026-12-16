// SEO room rebuild (PRD 2026-10-07) — the room's routes on createSeoServer.
// GET reads (stored rows only), server-side Export, the room's actions and the
// automatic chain, in one place so seo-server.mjs stays under its ceiling.
import { readFlow, readKeywords, readKeyword, readCompetitors, readCompetitorPages, readCompetitorCompare, readOpportunities, readBrief, readDrafts, marketOf } from './seo-room-reads.mjs';
import { readDashboard, readRankRoom, readAgencyMatrix, readRoom } from './seo-room-dashboard.mjs';
import { readAuditLineRoom } from './seo-room-audit-line.mjs'; // CVL-500 B
import { readOverview } from './seo-overview.mjs';
import { readBriefList, topBriefOf } from './seo-briefs-list.mjs';
import { readBriefFacts } from './seo-brief-facts.mjs';
import { readBriefLocked } from './seo-brief-page.mjs'; // CVL-482 1.1
import { createRoomActions, ROOM_PAID_ACTIONS } from './seo-room-actions.mjs';
import { createFlowChain } from './seo-flow-chain.mjs';
import { createWorkbook } from './seo-xlsx.mjs';
import { CHANGE_WORDS, missWords } from './seo-rank-carry.mjs';
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';
import { readCompetitorAudit, readCompetitorAudits, COMPETITOR_AUDIT_FLAG } from './seo-competitor-audit.mjs';
import { readSeoReports, readSeoReport, readSeoReportPages } from './seo-reports.mjs';
import { readBriefRead, BRIEF_READ_FLAG } from './seo-brief-read.mjs';

export { ROOM_PAID_ACTIONS };

const params = (sp) => Object.fromEntries(sp.entries());

/** Reads keyed by path. `room=1` selects the room shape on the three extended names. */
export const ROOM_READS = {
  '/seo/flow': (db, ws) => readFlow(db, ws),
  '/seo/keyword': readKeyword,
  '/seo/opportunities': readOpportunities,
  // CVL-388 S26: why, searches, benchmark; CVL-482 1.1: `page` reads the brief locked to that page, with what it lost.
  '/seo/brief': async (db, ws, p) => readBriefFacts(db, ws, await readBriefLocked(db, ws, p, readBrief)),
  '/seo/drafts': readDrafts,
  '/seo/competitor-pages': readCompetitorPages,
  '/seo/competitor-compare': readCompetitorCompare,
  '/seo/dashboard': readDashboard,
  // CVL-388 S25. Review g: with no move and Search Console set up, the top Content brief rides along (topBrief, a slim
  // read), so the Overview never reads the whole list for its one button.
  '/seo/overview': async (db, ws) => {
    const o = await readOverview(db, ws);
    const want = !o.moves?.length && ['connected', 'waiting'].includes(o.searchConsole);
    return { ...o, topBrief: want ? await topBriefOf(async (sql, p) => { const r = await db.query(sql, p); return Array.isArray(r) ? r : r?.rows ?? []; }, ws, await marketOf(db, ws)) : null };
  },
  '/seo/briefs': async (db, ws, p) => readBriefList(db, ws, { market: await marketOf(db, ws, p?.market) }), // CVL-388 S26
  '/seo/room': readRoom,
  '/seo/audit-line': readAuditLineRoom, // CVL-500 B: the line on Home, What to do and setup, without the rest of the room
};
export const ROOM_EXTENDED = { '/seo/keywords': readKeywords, '/seo/competitors': readCompetitors, '/seo/rank': readRankRoom };

// Export columns per list (what the table shows), all rows matching the filters.
const EXPORTS = {
  keywords: [readKeywords, ['Keyword', 'Page', 'Source', 'Volume', 'Difficulty', 'Intent', 'Position', 'Search Console avg. position (28d)', 'Money'],
    (r) => [r.keyword, r.pageUrl, r.sources.join(' '), r.volume ?? 'no data', r.difficulty, r.intent, keywordPositionWords(r), r.gscAvgPosition, r.money ? 'yes' : 'no']],
  competitors: [readCompetitors, ['Domain', 'Label', 'Score', 'Shared money keywords', 'Of', 'Top 3', 'State', 'Why'],
    (r) => [r.domain, r.label, r.score, r.sharedMoney, r.ofMoney, r.top3, r.state, r.reason]],
  opportunities: [readOpportunities, ['Keyword', 'Page', 'Action', 'Priority', 'Volume', 'Difficulty', 'Why', 'Evidence date', 'Brief'],
    (r) => [r.keyword, r.pageUrl ?? 'new page', r.action, r.priority, r.volume ?? 'no data', r.difficulty, r.reason, r.evidenceDate, r.briefStatus ?? '']],
  // CVL-482 3.6 (inventory: Rank Export): the competitor columns the screen shows, from the same check.
  rank: [readRankRoom, (rivals) => ['Keyword', 'Position', 'Checked by', 'Change', 'URL', 'Volume', 'Difficulty', 'Checked on', ...rivals],
    (r, rivals) => [r.keyword, rankPositionWords(r), r.pending ? '' : r.from === 'weekly' || r.checkedTo ? '2-week check' : 'daily check', r.change ? CHANGE_WORDS[r.change] : r.delta === 0 ? 'no change' : r.delta, r.url, r.volume ?? 'no data', r.difficulty, r.checkedOn,
      ...rivals.map((d) => r.rivals?.[d] ?? '')]],
};
const EXPORT_MAX = 5000;

/** CVL-482 1.7: the Keywords export's position as the screen says it: the stored 101 reads as deep as the check that missed it. */
export const keywordPositionWords = (r) => missWords(r);

/** pp975: the export says what the Rankings screen says (RankTracking.jsx, the You column). */
// Owner 2026-10-19: never a bare "waiting": checking now, or the day its first check runs (the screens add the time).
export const rankPositionWords = (r) => (r.pending ? (r.checking ? 'checking now' : r.nextCheckAt ? `first check ${String(r.nextCheckAt).slice(0, 10)}` : 'waiting for first check')
  : r.position == null && r.checkedTo ? `not in top ${r.checkedTo}`
  : r.position == null ? 'beyond top 10' : r.position);

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function createRoomRoutes(deps) {
  const { pool, requireRole } = deps;
  // Test seams: flowProvider / flowSpider / flowFetch (production passes none).
  const chain = createFlowChain({ ...deps, provider: deps.flowProvider, spider: deps.flowSpider, fetchImpl: deps.flowFetch });
  const actions = createRoomActions({ pool, bust: deps.bust, chain });
  // CVL-446 #7b: the room's reads leave scrubbed as seo-server.mjs's writer: credits always, dollars under Pricing v2.
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(scrubMoney(body, pricingV2On()))); };

  async function exportList(res, ws, list, sp) {
    const spec = EXPORTS[list];
    if (!spec) return json(res, 404, { error: 'not_found' });
    const [read, head, line] = spec;
    const p = params(sp);
    const rows = [];
    let rivals = [];
    for (let cursor = null; rows.length < EXPORT_MAX;) {
      const out = await read(pool, ws, { ...p, cursor });
      if (!cursor) rivals = out.rivals ?? [];
      rows.push(...(out.rows ?? []));
      if (!out.next) break;
      cursor = out.next;
    }
    // A list whose columns follow the read (Rankings' competitors) names them from its first page.
    const header = typeof head === 'function' ? head(rivals) : head;
    const row = (r) => line(r, rivals);
    const name = `seo-${list}-${new Date().toISOString().slice(0, 10)}`;
    if (p.format === 'xlsx') {
      const book = createWorkbook();
      const sheet = book.addSheet(list[0].toUpperCase() + list.slice(1), header, {});
      for (const r of rows) sheet.row(row(r));
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"`, 'Content-Length': String(book.size()), 'Cache-Control': 'no-store' });
      await book.writeTo({ write: (b) => res.write(b), once: (e, fn) => { res.once(e, fn); res.once('close', fn); } });
      return res.end();
    }
    const body = [header, ...rows.map(row)].map((r) => r.map(csvCell).join(',')).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"`, 'Cache-Control': 'no-store' });
    return res.end(body);
  }

  /** Answers the request when it is a room read; returns false otherwise. */
  async function handle(req, res, url, ws) {
    const path = url.pathname;
    const sp = url.searchParams;
    const m = /^\/seo\/(keywords|competitors|opportunities|rank)\/export$/.exec(path);
    if (m) { await exportList(res, ws, m[1], sp); return true; }
    if (path === '/seo/agency-matrix') {
      // Crosses workspaces, so the user's own memberships are read HERE, server-side.
      const authz = await requireRole(req, ws, 'member');
      if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
      json(res, 200, await readAgencyMatrix(pool, authz.account?.userId ?? null, params(sp)));
      return true;
    }
    // CVL-461 S52 (seo_competitor_audit): one competitor audit, its findings once done; off, a 404.
    if (path === '/seo/competitor-audit') {
      const { _status, ...body } = await readCompetitorAudit({ pool, env: deps.env, isFlagOn: deps.isFlagOn }, ws, sp.get('id'));
      json(res, _status ?? 200, body);
      return true;
    }
    // CVL-540 (seo_reports): the reports page and one report; off, a 404. CVL-616: a report's pages, a page at a time.
    if (path === '/seo/report/pages') {
      const { _status, ...body } = await readSeoReportPages({ pool, env: deps.env, isFlagOn: deps.isFlagOn }, ws, sp.get('id'), sp.get('after'));
      json(res, _status ?? 200, body);
      return true;
    }
    if (path === '/seo/reports' || path === '/seo/report') {
      const c = { pool, env: deps.env, isFlagOn: deps.isFlagOn };
      const { _status, ...body } = path === '/seo/reports' ? await readSeoReports(c, ws, { probe: sp.get('probe') === '1' }) : await readSeoReport(c, ws, sp.get('id'));
      // Owner, 2026-10-27 (GLOSSARY D33): this page sells credits, so its balance and pack are NOT scrubbed (CVL-448
      // keeps them off every other SEO screen). The one report read goes through the usual scrub.
      if (path === '/seo/reports') { res.writeHead(_status ?? 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
      else json(res, _status ?? 200, body);
      return true;
    }
    const read = ROOM_READS[path] ?? (sp.get('room') === '1' ? ROOM_EXTENDED[path] : null);
    if (!read) return false;
    // #7: the brief says whether THIS viewer will be told when it ends. The viewer is the verified
    // account, set last so a `viewer` in the query is overwritten, never trusted.
    let viewer = null;
    if (path === '/seo/brief') {
      const authz = await requireRole(req, ws, 'member');
      viewer = authz.ok ? authz.account?.userId ?? null : null;
    }
    // CVL-461 S29: the reads take the door's flag reader too (the dashboard counts the page reader's pre-mark with it).
    const { _status, ...body } = (await read(pool, ws, { ...params(sp), viewer }, { isFlagOn: deps.isFlagOn })) ?? {};
    // CVL-461 S52: the competitor rows' audits, only while the flag is on; off, the key is left out.
    if (path === '/seo/competitors' && await deps.isFlagOn?.(pool, COMPETITOR_AUDIT_FLAG)) body.competitorAudits = await readCompetitorAudits(pool, ws);
    // CVL-461 S16/S8: the brief's read — its wait for a crawler slot and its length — only while the flag is on.
    if (path === '/seo/brief' && body.briefId && await deps.isFlagOn?.(pool, BRIEF_READ_FLAG)) body.readTime = await readBriefRead(pool, ws, body.briefId);
    json(res, _status ?? 200, body);
    return true;
  }

  return { handle, actions, chain };
}
