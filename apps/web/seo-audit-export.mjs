// [removed when published: a note that named a real site or a private business detail]
//
// GET /seo/audit/export?ws=&run=<seo_audit_runs.id> answers one .xlsx, a sheet
// per question an SEO professional asks of a crawl (seo-export-sheets.mjs says
// what each holds): About · All pages · Inlinks · Outlinks · Anchors · Images ·
// Redirects and chains · Redirect hops · Issues by page.
//
// BUILT FROM THE CRAWLER'S ROWS, A PAGE AT A TIME, IN FLAT MEMORY. A run whose
// rows stay on the crawler (S50) is paged through GET /api/crawl/rows (500 a
// page, the crawler's ceiling) under this workspace's tenant; a run stored
// with its rows is read from that blob. Two passes: the first keeps one small
// entry per address (its status and indexability) so the second can say them
// beside every link; the second feeds every sheet and drops each page of rows
// as soon as it is written. Sheets are written to temporary files as they
// grow (seo-xlsx.mjs), never held, and a sheet that fills continues in the next
// one. The anchors rollup is the one thing that grows with the crawl, and it is
// capped (ANCHOR_PAIRS_MAX) and said so. Which pages a finding is on is the
// crawler's to say: paged through its `issue` filter; a crawler that no longer
// holds the run leaves the examples the crawl kept, and the file says so.
//
// THE ROOM'S GATE, ON THE SERVER. A finding is named only when the room shows
// it (copy-table.js rendersInRoom, read through seo-room-findings.mjs); the
// rest are counted in About and never named — exactly what Findings says.
//
// NOTHING IS WRITTEN UNTIL EVERYTHING IS READ. A crawler that does not answer
// is a 502 with a sentence, never a file that reads as a site with no links.
// Nothing here is bought: the crawler is ours and its reads are free.

import { trustLine } from './seo-trust-line.mjs';
import { auditTruth } from './seo-full-crawl.mjs';
import { SpiderError, hasSpiderCredentials, spiderRowsPage } from './seo-spider-client.mjs';
import { listCrawlSize } from './seo-url-list.mjs';
import { offendingValue } from './src/dashboard/seo/issue-values.js';
import { roomShows, roomTitle } from './seo-room-findings.mjs';
import { auditDecisions } from './seo-audit-issue-types.mjs';
import { MAX_CELL, createWorkbook } from './seo-xlsx.mjs';
import { ANCHOR_PAIRS_MAX, GAPS, knownOf, ledgerPillars, pillarOf, rowSheets, siteOf } from './seo-export-sheets.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Rows per crawler request: the crawler's own ceiling (ROWS_PAGE_MAX). */
const PAGE = 500;

const SHEETS = [
  ['All pages', 'One row per address the crawl stored, with every column the room’s All pages grid shows, and whether the page can be indexed as the crawl read it.'],
  ['Inlinks', 'Every link from a page the crawl read to another page it read: the page, the page linking to it, the link’s text, follow and rel, where it sits, and the linking page’s status and indexability.'],
  ['Outlinks', 'Every link on every page the crawl read, to this site or another: its type, the status and indexability the crawl read for the target, its text, follow and rel.'],
  ['Anchors', 'Each link text, rolled up by the address it links to: how many times it is used, on how many pages, and how many of those are nofollow.'],
  ['Images', 'Every image the crawl found on a page. Status and size are empty where the crawl did not check the image.'],
  ['Redirects and chains', 'Every address that answered with a redirect, where it ended, and the whole chain.'],
  ['Redirect hops', 'Every step of every redirect chain, one row per hop.'],
  ['Issues by page', 'Each issue the room shows, once for every page it is on, with its severity, the part of the score it counts against, and what the crawler found there.'],
];

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
};

/** A crawler that did not answer: said, never an empty file. */
class Unanswered extends Error {}

const stamp = (at) => (at ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : null);
const capitalised = (s) => (typeof s === 'string' && s !== '' ? s[0].toUpperCase() + s.slice(1) : null);
const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The value the room prints beside a page: the crawler's own first, then the stored row's field. */
function valueOn(issue, id, row, url) {
  return text(row?.evidence?.[id]) ?? text(issue?.evidence?.[url]) ?? offendingValue(id, row);
}

/** Every page of a crawler read, one request at a time, following its cursor. */
async function pages(env, ws, runId, extra, each) {
  let after = null;
  for (;;) {
    const query = new URLSearchParams({ limit: String(PAGE), ...extra });
    if (after) query.set('after', after);
    const page = await spiderRowsPage(env, { ws, runId, query });
    const batch = Array.isArray(page?.rows) ? page.rows : [];
    for (const row of batch) each(row);
    after = typeof page?.next === 'string' && page.next !== '' ? page.next : null;
    if (!after || batch.length === 0) return;
  }
}

/** The findings, from the crawler's issue filter, or the kept examples when it cannot say. */
async function writeFindings(sheet, { env, ws, run, shown, blobByUrl, crawlerReady, leftOut = {} }) {
  const start = run.run?.startUrl ?? null;
  const ledger = ledgerPillars(run.score);
  // CVL-461 S25: the "How sure" cell only when the sheet has the column (the crawl carries real-page measures).
  const sureCell = (sure) => (sure === null ? [] : [sure]);
  let fallback = crawlerReady ? null : 'not-configured';
  for (const issue of shown) {
    const id = String(issue.issueId ?? issue.id);
    const title = roomTitle(id, issue.proof);
    const level = capitalised(issue.severity);
    const severity = level && issue.proof === 'not-yet-proven' ? `${level} · not yet proven` : level;
    const pillar = pillarOf(issue, ledger);
    const sure = trustLine(id, run.crawler); // CVL-461 S25: the issue card's own line
    // CVL-463 item 27: the pages Site audit's count leaves out of this finding (marked Not a problem, noindex expected).
    const gone = new Set(leftOut[id]?.urls ?? []);
    if (issue.scope === 'run') {
      const kept = text(issue.evidence?.[issue.subject ?? '']);
      sheet.row([title, severity, pillar, issue.subject ?? start, `About the crawl, not one page.${kept ? ` What the crawler found: ${kept}` : ''}`, ...sureCell(sure)]);
      continue;
    }
    if (!fallback) {
      try {
        await pages(env, ws, run.task_id, { issue: id }, (row) => {
          if (gone.has(String(row?.url ?? ''))) return;
          sheet.row([title, severity, pillar, String(row?.url ?? ''), valueOn(issue, id, row, row?.url), ...sureCell(sure)]);
        });
        continue;
      } catch (error) {
        if (!(error instanceof SpiderError) || error.status !== 404) throw new Unanswered();
        // The crawler no longer holds this run (or it is a claimed scan, held
        // under the public tenant): what the crawl kept is all there is.
        fallback = 'not-held';
      }
    }
    for (const url of Array.isArray(issue.samples) ? issue.samples.map(String) : []) {
      if (gone.has(url)) continue;
      sheet.row([title, severity, pillar, url, valueOn(issue, id, blobByUrl.get(url), url), ...sureCell(sure)]);
    }
  }
  return fallback;
}

/** The About sheet: the crawl, each sheet's count, and every note. */
function writeAbout(about, { run, counts, notes }) {
  about.row(['Site', run.run?.startUrl ?? null]);
  about.row(['Crawl started', stamp(run.started_at)]);
  about.row(['Crawl finished', stamp(run.finished_at)]);
  about.row(['Pages read', 'Pages the crawl opened and read.', count(run.documents)]);
  about.row(['Addresses stored', 'Everything the crawl fetched: pages, redirects, files.', count(run.rows_stored)]);
  for (const [name, what] of SHEETS) about.row([name, what, counts[name]]);
  for (const note of notes) about.row(['Note', note]);
}

/**
 * GET /seo/audit/export?ws=&run=<seo_audit_runs.id>
 *
 * -> 200 the .xlsx, `<host>-crawl-<YYYY-MM-DD>.xlsx`, no-store.
 * 400 a run id that is not one; 404 a run that is not this workspace's; 409 a
 * crawl in the old provider's vocabulary, or not finished; 503 rows on a
 * crawler not configured here; 502 the crawler did not answer. Each with a
 * sentence, and never a partial file.
 */
/** The crawl's issues the export lists: the same truth as the room (auditTruth), with the newest later
 *  list re-check applied. `run` as the export's own read: { issues, run, started_at }. */
export async function exportIssues(pool, ws, run) {
  const { rows: [recheck] } = await pool.query(RECHECK_AFTER_SQL, [ws, run.started_at]);
  return auditTruth({ summary: { issues: Array.isArray(run.issues) ? run.issues : [], run: run.run } }, recheck ?? null).summary.issues;
}

/** The newest list re-check that finished after a crawl (withRecheck clears what it no longer finds). */
export const RECHECK_AFTER_SQL = `select source, status, finished_at, summary from seo_audit_runs
  where workspace_id = $1 and source = 'list' and status = 'done' and started_at > $2::timestamptz
  order by started_at desc limit 1`;

export function createAuditExportRoute({ pool, env, isFlagOn = undefined }) {
  return async function handleAuditExport(res, ws, params) {
    const runId = params.get('run') ?? '';
    if (!UUID_RE.test(runId)) return json(res, 400, { error: 'bad_run' });
    const { rows } = await pool.query(
      `select task_id, provider, status, started_at, finished_at,
              summary ->> 'contract' as contract, summary -> 'run' as run, summary -> 'issues' as issues,
              summary -> 'crawler' as crawler, summary -> 'documents' as documents,
              coalesce(summary -> 'rowsStored', summary -> 'rows') as rows_stored, summary -> 'truncated' as truncated,
              summary -> 'score' as score,
              -- The crawler's own count of links between pages, worked out in the
              -- database: the graph itself never leaves it (a large crawl's is large).
              (select sum(case jsonb_typeof(v) when 'array' then jsonb_array_length(v) else (v #>> '{}')::numeric end) -- CVL-872 S6: or counts
                 from jsonb_each(case when jsonb_typeof(summary -> 'links' -> 'inlinks') = 'object'
                 then summary -> 'links' -> 'inlinks' else '{}'::jsonb end) e(k, v) where jsonb_typeof(v) in ('array', 'number')) as graph_links,
              (pages is null) as rows_elsewhere,
              case when jsonb_typeof(pages) = 'array' and summary ->> 'contract' = 'native-1' then pages end as blob
         from seo_audit_runs where id = $1 and workspace_id = $2`,
      [runId, ws],
    );
    const run = rows[0];
    if (!run) return json(res, 404, { error: 'not_found' });
    if (run.contract !== 'native-1' || run.provider !== 'spider') {
      return json(res, 409, {
        error: 'not_exportable',
        reason: 'This crawl was stored in the words of the crawler this room used before, so it is not exported. The next crawl can be downloaded.',
      });
    }
    if (run.status !== 'done') {
      return json(res, 409, {
        error: 'not_finished',
        reason: run.status === 'posted'
          ? 'This crawl has not finished, so there is nothing settled to download yet.'
          : 'This crawl did not finish, so there is nothing settled to download.',
      });
    }
    const blob = Array.isArray(run.blob) ? run.blob : null;
    const crawlerReady = hasSpiderCredentials(env) && Boolean(run.task_id);
    if (!blob && !crawlerReady) {
      return json(res, 503, { error: 'not_configured', reason: 'The crawler is not configured here, so this crawl’s pages were not read and no file was made.' });
    }

    const home = siteOf(run.run?.startUrl);
    const book = createWorkbook();
    const about = book.addSheet('About', ['About', 'Detail', 'Count'], { widths: [22, 100, 10] });
    // PASS 1 learns what the crawl read for each address (status, indexability):
    // one small entry per address, so pass 2 can say it beside every link.
    const known = new Map();
    const { feed, finish, sheets } = rowSheets(book, { home, known });
    // CVL-461 S25: a "How sure" column only when the crawl carries the real-page measures (seo_trust_line).
    const sureCol = trustLine(null, run.crawler) !== null;
    const findings = book.addSeries('Issues by page', ['Issue', 'Severity', 'Part of the score', 'Address', 'What the crawler found on it', ...(sureCol ? ['How sure'] : [])],
      { widths: [40, 10, 22, 60, 60, ...(sureCol ? [50] : [])] });
    // CVL-388 S3 (pp972): the room's truth — noise off, bot walls not broken, and what a later re-check of
    // listed pages no longer finds is gone (seo-audit-noise.mjs trueRun, seo-full-crawl.mjs withRecheck).
    const issues = await exportIssues(pool, ws, run);
    // CVL-463 item 27 (#1482): the owner's decisions, as Site audit counts them: a finding marked on purpose is not
    // listed, and each finding's pages marked Not a problem or expected noindex are not rows (auditDecisions).
    const inRoom = issues.filter((i) => roomShows(String(i?.issueId ?? i?.id ?? ''), run.crawler));
    const decisions = await auditDecisions(pool, env, ws, run, inRoom.map((i) => String(i?.issueId ?? i?.id ?? '')), isFlagOn ? { isFlagOn } : {});
    const shown = inRoom.filter((i) => !decisions.onPurpose.includes(String(i?.issueId ?? i?.id ?? '')));

    let fallback;
    try {
      const learn = (row) => { if (typeof row?.url === 'string') known.set(row.url, knownOf(row)); };
      if (blob) {
        for (const row of blob) learn(row);
        for (const row of blob) feed(row);
      } else {
        await pages(env, ws, run.task_id, {}, learn);
        // PASS 2 feeds every sheet, a page of rows at a time.
        await pages(env, ws, run.task_id, {}, feed);
      }
      fallback = await writeFindings(findings, {
        env, ws, run, shown, crawlerReady, blobByUrl: new Map((blob ?? []).map((r) => [String(r?.url), r])), leftOut: decisions.leftOut,
      });
    } catch (error) {
      // Nothing was sent: the temporary sheets go now.
      book.dispose();
      if (!blob && error instanceof SpiderError && error.status === 404) {
        return json(res, 404, { error: 'not_on_crawler', reason: 'The crawler no longer keeps this crawl’s pages, so no file was made.' });
      }
      if (error instanceof SpiderError || error instanceof Unanswered) {
        return json(res, 502, {
          error: 'crawler_unavailable',
          reason: 'The crawler did not hand back this crawl’s pages just now, so no file was made. Nothing about the site was concluded from that.',
        });
      }
      throw error;
    }
    const { anchorsNotRolled } = finish();
    known.clear();

    const all = { ...sheets, 'Issues by page': findings };
    const notes = [];
    const graphLinks = run.graph_links == null ? null : Number(run.graph_links);
    if (graphLinks !== null && graphLinks !== sheets.Inlinks.rows) {
      notes.push(`The crawler’s own link graph counts ${graphLinks.toLocaleString('en-US')} links between pages; Inlinks lists `
        + `${sheets.Inlinks.rows.toLocaleString('en-US')}, read from the links on each page. The two can differ where an address is `
        + 'written two ways (a trailing slash, a capital letter) that the crawler treats as one page.');
    }
    if (anchorsNotRolled > 0) {
      notes.push(`Anchors rolls up the first ${ANCHOR_PAIRS_MAX.toLocaleString('en-US')} different pairs of link text and address; `
        + `${anchorsNotRolled.toLocaleString('en-US')} links beyond that are in Outlinks, with their text, but not rolled up.`);
    }
    for (const gap of GAPS) notes.push(gap);
    // Held back by the room's own gate only; a finding the owner marked on purpose is their decision, not a hold.
    const held = issues.length - inRoom.length;
    if (held > 0) {
      notes.push(`${held} more issue${held === 1 ? ' is' : 's are'} held back: we have not yet checked that their wording matches `
        + 'what the check measures, so they are counted here and not named.');
    }
    if (fallback) {
      notes.push('Issues by page lists only the examples the crawl kept for each issue, not every page it is on, because '
        + (fallback === 'not-held' ? 'the crawler no longer holds this crawl’s pages.' : 'the crawler is not configured on this deployment.'));
    }
    if (run.truncated === true) notes.push('The crawl was larger than we store, so this file covers the part of it that was stored.');
    const listed = listCrawlSize({ run: run.run });
    if (listed != null) notes.push(`This was a list crawl: it opened only the ${listed.toLocaleString('en-US')} addresses on its list and followed no links.`);
    for (const [name, sheet] of Object.entries(all)) {
      if (sheet.sheets.length > 1) {
        notes.push(`${name} is longer than a spreadsheet sheet holds, so it continues in ${sheet.sheets.slice(1).join(', ')}.`);
      }
    }
    const cut = Object.values(all).reduce((n, s) => n + s.cutCells, 0);
    if (cut > 0) notes.push(`${cut.toLocaleString('en-US')} cells were longer than the ${MAX_CELL.toLocaleString('en-US')} characters a spreadsheet cell holds, and were cut there.`);
    notes.push('A cell that would start a spreadsheet formula begins with an apostrophe, so it stays text.');
    writeAbout(about, { run, notes, counts: Object.fromEntries(Object.entries(all).map(([n, s]) => [n, s.rows])) });

    const host = (home ?? 'site').replace(/[^a-z0-9.-]/g, '');
    const day = run.started_at ? new Date(run.started_at).toISOString().slice(0, 10) : 'undated';
    res.writeHead(200, {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': `attachment; filename="${host}-crawl-${day}.xlsx"`,
      'Content-Length': String(book.size()),
      'Cache-Control': 'no-store',
    });
    // A reader who leaves mid-download must not leave this waiting on a drain
    // that never comes; the temporary files go either way (writeTo's finally).
    await book.writeTo({ write: (b) => res.write(b), once: (event, fn) => { res.once(event, fn); res.once('close', fn); } });
    res.end();
  };
}
