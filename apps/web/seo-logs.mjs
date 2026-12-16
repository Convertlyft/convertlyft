// SERVER LOGS IN THE SEO ROOM (SEO S29) — `/seo/logs`.
//
//   POST /seo/logs?ws=<id>   the owner uploads an access log (the raw file as
//                            the request body, plain or gzip)
//   GET  /seo/logs?ws=<id>   the room reads what was kept, against the latest
//                            finished crawl of the site
//
// THE WHOLE PROMISE IS ONE SENTENCE: what is kept is Google's requests,
// counted; a raw line is never stored. (CVL-461 S48, seo_log_bots: and Bing's
// and the AI vendors' crawlers', each checked its vendor's way — seo-logs-bots.mjs.) Concretely, for one upload:
//
//   - the body is read as a stream (seo-logs-parse.mjs) and never written to
//     disk, to a row, to the console or into an error message
//   - only this site's requests are read: a shared server's vhost log names
//     every site on the machine, and the others' lines are counted and dropped
//   - only requests whose user agent claims to be one of Google's crawlers are
//     looked at; everything else — the owner's visitors above all — is counted
//     as a number and dropped, and no DNS lookup is ever made for it. Their
//     addresses are remembered, in memory and for this upload only, for one
//     question: did an address that claimed to be Google also send ordinary
//     requests? If so a CDN or proxy in front of the server is in the log, and
//     no request in this upload is called 'fake' — only 'verified' or
//     'unverified'.
//   - each claimed-Google address is verified by Google's own method
//     (seo-logs-verify.mjs) and then dropped; the table has no column it
//     could go in
//   - what is stored is (site, UTC day, family, verified/unverified/fake,
//     status, url) -> hits, with the url kept for verified requests only, and
//     the stretch of each day the upload covered
//
// A SECOND UPLOAD OF THE SAME DAY replaces it, adds to it or leaves it alone,
// decided from the stretches the two uploads covered (migration 0179 has the
// three rules and why), in one transaction.
//
// THE DOOR: the staging wrapper (`staging/api/seo/[path].mjs`) has already
// required a session, this workspace, and a same-origin request before a POST
// reaches here; this file adds the same role check every other write on this
// service passes — "Funnels, alerts & tests", the right the free setup actions
// take — BEFORE a byte of the body is read. No plan gate and no credit: every
// workspace has this (owner ruling Q22).

import { LOG_LIMITS, LogLimitError, createLineParser, decodeBody, googleFamily, readLines } from './seo-logs-parse.mjs';
import { LOG_BOTS_FLAG, aggregate, botFamily } from './seo-logs-bots.mjs';
import { logsView } from './seo-logs-view.mjs';
import { crawlRows } from './seo-crawl-rows.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

/** S50 — a crawler row cut to the fields the read SQL takes from a blob row. */
const logRowOf = (p) => ({
  url: p?.url, depth: p?.depth, finalUrl: p?.finalUrl, redirectChain: p?.redirectChain, links: p?.links, statusCode: p?.statusCode,
  blockedByRobots: p?.blockedByRobots,
  checks: { blocked_by_meta_robots: p?.checks?.blocked_by_meta_robots, canonicalised: p?.checks?.canonicalised },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the body may say it is. A browser sends a `.log` file with no type at
 * all and a `.gz` as one of the gzip types; the room's own upload always sends
 * application/octet-stream. JSON, a form, HTML — anything else — is not a log
 * file, and is refused before it is read. What the bytes really are is decided
 * by the bytes (decodeBody), never by this header.
 */
const ACCEPTED_TYPES = new Set(['', 'application/octet-stream', 'text/plain', 'text/x-log', 'application/gzip', 'application/x-gzip']);

/**
 * WHAT ONE UPLOAD MAY HOLD IN MEMORY before verification collapses it: the
 * distinct (address, day, family, status, url) keys, by count and by size. A
 * month of a busy small site is a few thousand keys; a crafted file of long,
 * [removed when published: a note that named a real site or a private business detail]
 * would be a gigabyte, and this process may be serving other people's
 * requests at the same time.
 */
const MAX_DISTINCT_REQUESTS = 500_000;
const MAX_KEY_BYTES = 64 * 1024 * 1024;
/** How many non-Google addresses one upload remembers to spot a proxy in
 *  front of the server: a few megabytes at most. */
const MAX_OTHER_AGENT_ADDRESSES = 200_000;

/** The counts shown are the last 90 days the uploads cover — the span
 *  Google's own Crawl Stats report shows. */
export const WINDOW_DAYS = 90;

const INSERT_BATCH = 2_000;

const REFUSALS = {
  uploadBytes: [413, 'too_large', 'That file is larger than 4 MB. Compress it with gzip (a .gz file), or upload it in parts, one after another. Nothing was stored.'],
  decodedBytes: [413, 'too_large', 'That file unpacks to more than 256 MB. Upload it in parts, one after another. Nothing was stored.'],
  distinctRequests: [413, 'too_large', 'That file holds more distinct requests from Google than one upload can count. Upload it in parts, one after another. Nothing was stored.'],
  notText: [415, 'not_a_log', 'That file is not a text log or a gzip of one. Nothing was stored.'],
  badGzip: [415, 'not_a_log', 'That file starts like a gzip file but could not be unpacked. Nothing was stored.'],
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
}

/** A refusal sent before the body is read: the connection closes after it, so
 *  the unread upload is dropped rather than drained into memory. */
function refuse(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
  res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
}

/** A host as the counts and the crawl compare it: lowercased, no `www.`. */
function bareHost(host) {
  return String(host ?? '').toLowerCase().replace(/^www\./, '');
}

/** The site the counts belong to: the workspace's own address, as a host. */
async function siteOf(pool, ws) {
  const { rows } = await pool.query('select site_url from workspaces where id = $1', [ws]);
  try {
    return bareHost(new URL(String(rows[0]?.site_url ?? '').trim()).hostname) || null;
  } catch {
    return null;
  }
}

/**
 * Read the upload into per-address counts, and the stretch of each day it
 * covers. The address is held only until verification, keyed so it can be
 * dropped in one step; the line itself is out of scope as soon as `parse`
 * returns.
 */
async function countRequests(req, limits, site, bots = false) {
  const parse = createLineParser();
  const lines = { read: 0, unreadable: 0, otherSites: 0, google: 0, otherAgents: 0, withoutAgent: 0, ...(bots ? { otherBots: 0 } : {}) };
  const spans = new Map();
  const byAddress = new Map();
  // Addresses that sent a request with any other agent. Google's crawlers
  // never browse as Chrome, so an address in both sets is something in FRONT
  // of the server — a CDN or a proxy that the log records instead of the
  // caller (see `aggregate` for what that changes). Held in memory for this
  // upload only, never looked up for being here, never stored; capped.
  const otherAgentAddresses = new Set();
  let distinct = 0;
  let keyBytes = 0;
  for await (const line of readLines(decodeBody(req, limits), limits)) {
    const rec = line === null ? null : parse(line);
    if (rec === 'directive') continue;
    lines.read += 1;
    if (rec === null) {
      lines.unreadable += 1;
      continue;
    }
    if (rec.host && bareHost(rec.host) !== site) {
      lines.otherSites += 1;
      continue;
    }
    const span = spans.get(rec.day);
    if (!span) spans.set(rec.day, { first: rec.ts, last: rec.ts });
    else {
      if (rec.ts < span.first) span.first = rec.ts;
      if (rec.ts > span.last) span.last = rec.ts;
    }
    if (rec.agent === null) {
      lines.withoutAgent += 1;
      continue;
    }
    const family = (bots ? botFamily : googleFamily)(rec.agent); // CVL-461 S48 (seo_log_bots): Bing's and the AI crawlers too
    if (!family) {
      lines.otherAgents += 1;
      if (otherAgentAddresses.size < MAX_OTHER_AGENT_ADDRESSES) otherAgentAddresses.add(rec.ip);
      continue;
    }
    if (family.startsWith('google')) lines.google += 1;
    else lines.otherBots += 1;
    let counts = byAddress.get(rec.ip);
    if (!counts) byAddress.set(rec.ip, (counts = new Map()));
    const key = `${rec.day}\t${family}\t${rec.status}\t${rec.url}`;
    const prev = counts.get(key);
    if (prev === undefined) {
      distinct += 1;
      keyBytes += (key.length + rec.ip.length) * 2;
      if (distinct > (limits.maxDistinctRequests ?? MAX_DISTINCT_REQUESTS) || keyBytes > (limits.maxKeyBytes ?? MAX_KEY_BYTES)) {
        throw new LogLimitError('distinctRequests');
      }
    }
    counts.set(key, (prev ?? 0) + 1);
  }
  const shared = new Set([...byAddress.keys()].filter((address) => otherAgentAddresses.has(address)));
  otherAgentAddresses.clear();
  return { lines, spans, byAddress, shared };
}

// aggregate (verify, collapse, drop every address) lives in seo-logs-bots.mjs since CVL-461 S48.

/**
 * What this upload does to one day, given the stretches already stored for
 * it (migration 0179). Each stored stretch is either CONTAINED by the new one
 * (dropped, with its counts) or APART from it (kept); one that is neither
 * means the whole day is skipped. Answers { plan, drop }: 'new', 'replace'
 * (every stored stretch dropped), 'add' (none), 'merge' (some), or 'skip'.
 *
 * SHARING ONE SECOND IS NOT APART. Two rotated files can both hold a request
 * in the second the rotation happened, and so can a stray re-upload of one
 * line that is already counted; the timestamps cannot tell those apart. The
 * first case read as an overlap costs a day the owner is told about; the
 * second read as "apart" would count a request twice and say nothing.
 */
export function planDay(span, stored) {
  if (stored.length === 0) return { plan: 'new', drop: [] };
  const contained = (s) => s.first >= span.first && s.last <= span.last;
  const apart = (s) => s.last < span.first || s.first > span.last;
  if (!stored.every((s) => contained(s) || apart(s))) return { plan: 'skip', drop: [] };
  const drop = stored.filter(contained);
  return { plan: drop.length === stored.length ? 'replace' : drop.length === 0 ? 'add' : 'merge', drop };
}

const iso = (ms) => new Date(ms).toISOString();

/** Write the upload's days, each by its plan, in one transaction. */
async function storeDays(pool, ws, site, spans, rows) {
  const days = [...spans.keys()].sort();
  const client = await pool.connect();
  let broken;
  try {
    await client.query('begin');
    // One upload per site at a time: two uploads planning the same day
    // against the same stored stretches would both decide 'new'.
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [`seo-logs|${ws}|${site}`]);
    const { rows: stored } = await client.query(
      `select to_char(day, 'YYYY-MM-DD') as day,
              to_char(first_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as first_at,
              to_char(last_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_at
         from seo_log_coverage where workspace_id = $1 and site = $2 and day = any($3::date[])`,
      [ws, site, days],
    );
    const plans = new Map(days.map((day) => [day, planDay(
      spans.get(day),
      stored.filter((s) => s.day === day)
        .map((s) => ({ first: Date.parse(s.first_at), last: Date.parse(s.last_at), firstAt: s.first_at })),
    )]));
    const by = (plan) => days.filter((d) => plans.get(d).plan === plan);
    const written = days.filter((d) => plans.get(d).plan !== 'skip');
    // THE REPLACE IS THE FOREIGN KEY: dropping a stretch drops its counts.
    const dropped = written.flatMap((d) => plans.get(d).drop.map((s) => [d, s.firstAt]));
    if (dropped.length > 0) {
      await client.query(
        `delete from seo_log_coverage c
          using unnest($3::date[], $4::timestamptz[]) as d(day, first_at)
          where c.workspace_id = $1 and c.site = $2 and c.day = d.day and c.first_at = d.first_at`,
        [ws, site, dropped.map((x) => x[0]), dropped.map((x) => x[1])],
      );
    }
    if (written.length > 0) {
      await client.query(
        `insert into seo_log_coverage (workspace_id, site, day, first_at, last_at)
         select $1, $2, t.day, t.first_at, t.last_at
           from unnest($3::date[], $4::timestamptz[], $5::timestamptz[]) as t(day, first_at, last_at)`,
        [ws, site, written, written.map((d) => iso(spans.get(d).first)), written.map((d) => iso(spans.get(d).last))],
      );
    }
    const writable = new Set(written);
    const all = [...rows.entries()].map(([key, hits]) => [...key.split('\t'), hits]).filter((r) => writable.has(r[0]));
    for (let i = 0; i < all.length; i += INSERT_BATCH) {
      const batch = all.slice(i, i + INSERT_BATCH);
      // Each count under this upload's own stretch of its day: a stretch kept
      // beside it holds its own rows, and the room sums them.
      await client.query(
        `insert into seo_log_hits_daily (workspace_id, site, day, stretch_from, agent_family, verification, status, url, hits)
         select $1, $2, t.day, t.stretch_from, t.family, t.verification, t.status, t.url, t.hits
           from unnest($3::date[], $4::timestamptz[], $5::text[], $6::text[], $7::int[], $8::text[], $9::int[])
                as t(day, stretch_from, family, verification, status, url, hits)`,
        [
          ws, site,
          batch.map((r) => r[0]), batch.map((r) => iso(spans.get(r[0]).first)), batch.map((r) => r[1]), batch.map((r) => r[2]),
          batch.map((r) => Number(r[3])), batch.map((r) => r[4]), batch.map((r) => r[5]),
        ],
      );
    }
    await client.query('commit');
    return {
      written,
      plans: { new: by('new').length, replaced: by('replace').length, added: by('add').length, merged: by('merge').length, skipped: by('skip') },
    };
  } catch (err) {
    broken = err;
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release(broken);
  }
}

/** The counts of what was written, by family and verification. */
function requestsOf(rows, written) {
  const requests = {
    googlebot: { verified: 0, unverified: 0, fake: 0 },
    'google-other': { verified: 0, unverified: 0, fake: 0 },
  };
  const days = new Set(written);
  for (const [key, n] of rows) {
    const [day, family, verification] = key.split('\t');
    if (days.has(day)) (requests[family] ??= { verified: 0, unverified: 0, fake: 0 })[verification] += n;
  }
  return requests;
}

/**
 * THE ROOM'S READ OF THE STORED COUNTS (GET /seo/logs), against the latest crawl. Exported so the MCP answer
 * (cvl_seo_server_logs, CVL-461 S49) reads exactly what the screen reads. `isFlagOn(pool, name)` is the flag reader.
 */
export async function readLogs(pool, ws, { env = {}, isFlagOn } = {}) {
  const site = await siteOf(pool, ws);
  if (!site) return logsView({ site: null, days: [], hits: [], crawl: null });
  // ANCHORED ON TODAY AT THE LATEST: a stored day can never be in the
  // future (the parser refuses one), but the window must not depend on that.
  const { rows: dayRows } = await pool.query(
    `select distinct to_char(day, 'YYYY-MM-DD') as day from seo_log_coverage
      where workspace_id = $1 and site = $2 and day <= current_date
        and day > least((select max(day) from seo_log_coverage where workspace_id = $1 and site = $2), current_date) - $3::int
      order by day`,
    [ws, site, WINDOW_DAYS],
  );
  const days = dayRows.map((r) => r.day);
  const { rows: hits } = days.length === 0 ? { rows: [] } : await pool.query(
    // Summed over the stretches of a day that separate uploads contributed.
    `select to_char(day, 'YYYY-MM-DD') as day, agent_family, verification, status, url, sum(hits)::int as hits
       from seo_log_hits_daily
      where workspace_id = $1 and site = $2 and day >= $3::date and day <= $4::date
      group by day, agent_family, verification, status, url`,
    [ws, site, days[0], days[days.length - 1]],
  );
  // THE LATEST FINISHED CRAWL, through the contract the room already
  // stores (S7's native-1 rows on `seo_audit_runs`). Only the fields the
  // view reads are projected out of each page, so a crawl's headers,
  // checks and timings never cross the wire for this.
  const { rows: crawls } = days.length === 0 ? { rows: [] } : await pool.query(
    `select r.task_id as run_id,
            to_char(r.finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as finished_at,
            r.summary -> 'links' -> 'orphanEvidence' as orphan_evidence,
            (r.summary ->> 'truncated') = 'true' as truncated,
            (select coalesce(jsonb_agg(jsonb_build_object(
                      'url', p -> 'url', 'depth', p -> 'depth', 'finalUrl', p -> 'finalUrl',
                      'redirectChain', p -> 'redirectChain', 'links', p -> 'links', 'statusCode', p -> 'statusCode',
                      'blockedByRobots', p -> 'blockedByRobots',
                      'checks', jsonb_build_object(
                        'blocked_by_meta_robots', p -> 'checks' -> 'blocked_by_meta_robots',
                        'canonicalised', p -> 'checks' -> 'canonicalised'))), '[]'::jsonb)
               from jsonb_array_elements(case when jsonb_typeof(r.pages) = 'array' then r.pages else '[]'::jsonb end) p
            ) as pages,
            r.pages is null as rows_elsewhere
       from seo_audit_runs r
      where r.workspace_id = $1 and r.provider = 'spider' and r.status = 'done'
        and r.summary ->> 'contract' = 'native-1'
        -- S26: the site's crawl, never a list crawl of a few of its pages.
        and r.source <> 'list'
      order by r.started_at desc
      limit 1`,
    [ws],
  );
  const c = crawls[0];
  // S50 — A CRAWL STORED FROM S50 ON KEEPS ITS ROWS ON THE CRAWLER: read
  // there a page at a time (bounded, and said when cut), projected to the
  // same few fields the SQL above takes out of a stored blob.
  let rows = c?.pages ?? [];
  let truncated = c?.truncated === true;
  let unread = false;
  if (c?.rows_elsewhere) {
    try {
      const read = await crawlRows(env, ws, { task_id: c.run_id, provider: 'spider', pages: null });
      rows = read.rows.map(logRowOf);
      truncated = read.truncated;
    } catch {
      unread = true;
    }
  }
  const crawl = c
    ? {
      runId: c.run_id,
      finishedAt: c.finished_at,
      links: c.orphan_evidence ? { orphanEvidence: c.orphan_evidence } : null,
      truncated,
      unread,
      rows,
    }
    : null;
  const bots = isFlagOn ? await isFlagOn(pool, LOG_BOTS_FLAG) : false;
  return logsView({ site, days, hits, crawl, bots });
}

/**
 * @param deps { pool, requireRole, resolver?, limits?, verifyLimits? }
 *   `resolver` and the two limit objects are test seams; production passes
 *   none and gets the machine's resolver and the stated bounds.
 */
export function createLogRoutes(deps) {
  const { pool, requireRole } = deps;
  const limits = { ...LOG_LIMITS, ...(deps.limits ?? {}) };

  async function upload(req, res, ws) {
    const authz = await requireRole(req, ws, 'experiments');
    if (!authz.ok) return refuse(res, authz.status, { error: authz.error });
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!ACCEPTED_TYPES.has(type)) {
      return refuse(res, 415, { error: 'not_a_log', reason: 'Upload the log file itself (.log, .txt or .gz). Nothing was stored.' });
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limits.uploadBytes) {
      const [status, error, reason] = REFUSALS.uploadBytes;
      return refuse(res, status, { error, reason });
    }
    const site = await siteOf(pool, ws);
    if (!site) {
      return refuse(res, 409, {
        error: 'no_site',
        reason: 'This workspace has no site address on record, so the log has no site to belong to. Set it in Settings first. Nothing was stored.',
      });
    }

    let counted;
    const bots = deps.isFlagOn ? await deps.isFlagOn(pool, LOG_BOTS_FLAG) : false;
    try {
      counted = await countRequests(req, limits, site, bots);
    } catch (err) {
      if (err instanceof LogLimitError && REFUSALS[err.limit]) {
        const [status, error, reason] = REFUSALS[err.limit];
        return refuse(res, status, { error, reason });
      }
      throw err;
    }
    const { lines, spans, byAddress, shared } = counted;
    if (spans.size === 0 && lines.otherSites > 0) {
      return json(res, 422, { error: 'other_site', reason: `Every request in that file is for a different site than ${site}. Nothing was stored.` });
    }
    if (spans.size === 0) {
      return json(res, 422, { error: 'not_a_log', reason: 'Nothing in that file reads as a request in a server access log. Nothing was stored.' });
    }
    // THE COMMON FORMAT HAS NO USER AGENT, so not one of its requests can be
    // told to be Google's. Storing its days would say "Google asked for
    // nothing" about them — a claim this file cannot support. So nothing is
    // written, and nothing is replaced.
    if (lines.google === 0 && !lines.otherBots && lines.otherAgents === 0) {
      return json(res, 422, {
        error: 'no_user_agent',
        reason: 'That log has no user agent on its lines, so Google’s requests cannot be picked out. Upload a log in the combined format (Apache’s and nginx’s default). Nothing was stored.',
      });
    }
    const rows = await aggregate(byAddress, shared, { resolver: deps.resolver, verifyLimits: deps.verifyLimits, lists: deps.lists });
    const { written, plans } = await storeDays(pool, ws, site, spans, rows);
    if (written.length === 0) {
      return json(res, 200, {
        status: 'unchanged',
        site,
        lines,
        days: plans,
        reason: 'Every day in that file overlaps part of an earlier upload without containing it, so those days were left as they were. To replace a day, upload a file that holds the whole of it.',
      });
    }
    return json(res, 200, {
      status: 'stored',
      site,
      coverage: { from: written[0], to: written[written.length - 1], days: written.length },
      days: plans,
      lines,
      requests: requestsOf(rows, written),
    });
  }


  return async function handleLogs(req, res, ws) {
    if (!UUID_RE.test(ws)) return refuse(res, 400, { error: 'bad_workspace' });
    try {
      if (req.method === 'GET') return json(res, 200, await readLogs(pool, ws, { env: deps.env ?? {}, isFlagOn: deps.isFlagOn }));
      if (req.method === 'POST') return await upload(req, res, ws);
      return refuse(res, 405, { error: 'method_not_allowed' });
    } catch (err) {
      // THE CODE, NEVER THE MESSAGE. A database or stream error message can
      // quote the value it choked on, and here that value came out of the
      // owner's log.
      console.error(`seo logs ${req.method === 'POST' ? 'upload' : 'read'} failed:`, err?.code ?? err?.name ?? 'error');
      if (!res.headersSent) {
        refuse(res, 500, { error: 'failed', reason: 'The log could not be processed just now, so nothing was stored.' });
      }
    }
  };
}
