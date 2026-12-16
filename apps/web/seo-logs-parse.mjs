// READING AN UPLOADED SERVER LOG (SEO S29) — the only code that ever holds a
// raw line.
//
// WHAT LEAVES THIS FILE IS FIVE FIELDS: the client address, the UTC day, the
// path that was asked for, the status code and the user agent. The line they
// came from goes out of scope the moment it is parsed. Nothing here writes to
// disk, to a log or to an error message: every refusal below carries a fixed
// reason code, never the bytes that caused it, because an error message is the
// one place a stray line would travel furthest — into a console, a platform log
// and an error tracker, none of which the owner ever agreed to.
//
// THE FILE IS A STREAM, START TO FINISH. The upload is read as it arrives,
// unzipped as it arrives and split into lines as it arrives. Nothing ever
// holds the whole file, so the bounds below are the whole of the memory story:
//
//   uploadBytes   4 MiB on the wire. Vercel refuses a function request body
//                 over 4.5 MB before our code runs; this says so in our own
//                 words, with room under the platform's number.
//   decodedBytes  256 MiB once unzipped. Access logs compress roughly ten to
//                 twenty times, so 4 MiB of gzip is a month of a busy small
//                 site; a file that inflates past this is a gzip bomb or not
//                 a log, and either way it is refused rather than read.
//   lineBytes     16 KiB per line. Apache's own request-line limit is 8 KiB;
//                 a line longer than twice that is not a request line, and a
//                 line with no end must not grow without bound while we wait
//                 for one.
//
// FORMATS, chosen by what owners can actually download: the combined format
// (Apache's and nginx's default, with any extra fields nginx appends), Apache's
// vhost_combined, the common format (read, but it has no user agent, so nothing
// in it can be picked out as Google), and IIS's W3C extended format, read from
// its own `#Fields:` directive.

import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';

export const LOG_LIMITS = Object.freeze({
  uploadBytes: 4 * 1024 * 1024,
  decodedBytes: 256 * 1024 * 1024,
  lineBytes: 16 * 1024,
});

/** The longest path the aggregate table keeps — its own check constraint. */
export const MAX_URL_LENGTH = 2048;

/**
 * A refused upload. `limit` names which rule refused it and is the ONLY thing
 * the message carries: 'uploadBytes', 'decodedBytes', 'notText', 'badGzip'.
 */
export class LogLimitError extends Error {
  constructor(limit) {
    super(`log upload refused: ${limit}`);
    this.name = 'LogLimitError';
    this.limit = limit;
  }
}

async function* countBytes(source, max) {
  let seen = 0;
  for await (const chunk of source) {
    seen += chunk.length;
    if (seen > max) throw new LogLimitError('uploadBytes');
    yield chunk;
  }
}

/**
 * Gunzip as a stream. A zlib error is replaced by a reason code: its message
 * is zlib's own and carries no content today, but "today" is not a guarantee
 * this file can make about another library.
 */
async function* gunzip(source) {
  const input = Readable.from(source);
  const inflate = createGunzip();
  input.on('error', (err) => inflate.destroy(err));
  input.pipe(inflate);
  try {
    for await (const chunk of inflate) yield chunk;
  } catch (err) {
    if (err instanceof LogLimitError) throw err;
    throw new LogLimitError('badGzip');
  } finally {
    input.destroy();
    inflate.destroy();
  }
}

/**
 * THE UPLOAD, AS TEXT. Gzip is recognised by its magic bytes rather than by a
 * file name or a content type, because neither is something the sender has to
 * tell the truth about. Anything else must look like text: a NUL byte in the
 * first 4 KiB, or a zip archive's signature, is a binary file and is refused.
 */
export async function* decodeBody(source, limits = LOG_LIMITS) {
  const it = countBytes(source, limits.uploadBytes)[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  let ended = false;
  // Two bytes decide gzip. A first chunk of one byte is legal, so wait for two.
  while (head.length < 2) {
    const next = await it.next();
    if (next.done) { ended = true; break; }
    head = Buffer.concat([head, next.value]);
  }
  if (head.length === 0) return;
  if (head.length >= 4 && head.readUInt32BE(0) === 0x504b0304) throw new LogLimitError('notText');
  const rest = (async function* () {
    yield head;
    if (ended) return;
    for (;;) {
      const next = await it.next();
      if (next.done) return;
      yield next.value;
    }
  })();
  const text = head[0] === 0x1f && head[1] === 0x8b ? gunzip(rest) : rest;
  let decoded = 0;
  for await (const chunk of text) {
    if (decoded < 4096 && chunk.subarray(0, 4096 - decoded).includes(0)) throw new LogLimitError('notText');
    decoded += chunk.length;
    if (decoded > limits.decodedBytes) throw new LogLimitError('decodedBytes');
    yield chunk;
  }
}

function toLine(buf) {
  const line = buf.toString('utf8');
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Split a byte stream into lines, holding at most `lineBytes` of any one line.
 *
 * AN OVERLONG LINE IS ANSWERED AS `null`, ONCE, and discarded whole: the
 * caller counts it as unreadable, and the bytes up to its newline are dropped
 * as they arrive rather than kept in the hope that the line ends soon.
 */
export async function* readLines(source, limits = LOG_LIMITS) {
  let carry = null;
  let skipping = false;
  for await (const chunk of source) {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) break;
      let piece = chunk.subarray(start, nl);
      start = nl + 1;
      if (skipping) {
        skipping = false;
        yield null;
        continue;
      }
      if (carry) {
        piece = Buffer.concat([carry, piece]);
        carry = null;
      }
      yield piece.length > limits.lineBytes ? null : toLine(piece);
    }
    if (start < chunk.length && !skipping) {
      const tail = chunk.subarray(start);
      // Copied, not viewed: a view would pin the whole chunk in memory.
      carry = carry ? Buffer.concat([carry, tail]) : Buffer.from(tail);
      if (carry.length > limits.lineBytes) {
        carry = null;
        skipping = true;
      }
    }
  }
  if (skipping) yield null;
  else if (carry && carry.length > 0) yield toLine(carry);
}

// ── One line ────────────────────────────────────────────────────────────────

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const CLF_TIME = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** `10/Oct/2026:13:55:36 -0700` → the instant, in epoch milliseconds, or
 *  null for a date that is not one. Every log timestamp carries its own
 *  offset, so this is the same instant whatever the server's clock zone. */
function utcTime(stamp) {
  const m = CLF_TIME.exec(stamp);
  if (!m) return null;
  const month = MONTHS[m[2]];
  if (month === undefined) return null;
  const [day, year, hh, mm, ss] = [m[1], m[3], m[4], m[5], m[6]].map(Number);
  if (year < 2000 || year > 2100 || hh > 23 || mm > 59 || ss > 60) return null;
  const local = Date.UTC(year, month, day, hh, mm, ss);
  // 31/Feb rolls into March in Date.UTC; a day that does not survive the
  // round trip was never a day.
  if (new Date(local).getUTCDate() !== day) return null;
  const offset = (Number(m[8]) * 60 + Number(m[9])) * (m[7] === '-' ? -1 : 1);
  return local - offset * 60_000;
}

/** The UTC day of a log timestamp. The day is bucketed in UTC so two servers
 *  in two timezones count the same request on the same day. */
export function utcDay(stamp) {
  const ms = utcTime(stamp);
  return ms === null ? null : isoDay(ms);
}

/**
 * The site a line names, when the format names one: lowercased, without a
 * [removed when published: a note that named a real site or a private business detail]
 * shared server's vhost log holds every site on the machine and only this
 * one's requests belong to this workspace.
 */
function hostOf(raw) {
  if (typeof raw !== 'string' || raw === '' || raw === '-') return null;
  const host = raw.trim().toLowerCase();
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1) || null;
  return host.replace(/:\d+$/, '') || null;
}

/**
 * The path and query a request asked for, normalised the way the crawl's own
 * URLs are (the WHATWG parser on both sides, so the two compare), or null.
 * The fragment is never kept; neither is a path the table could not hold.
 */
export function requestPath(target) {
  if (typeof target !== 'string' || target.length === 0 || target.length > MAX_URL_LENGTH * 3) return null;
  let parsed;
  try {
    if (/^https?:\/\//i.test(target)) parsed = new URL(target);
    // Prefixed rather than resolved: `//other.host/x` is a PATH in a request
    // line, and `new URL('//other.host/x', base)` would read it as a host.
    else if (target.startsWith('/')) parsed = new URL(`http://log.invalid${target}`);
    else return null;
  } catch {
    return null;
  }
  const path = `${parsed.pathname}${parsed.search}`;
  return path.length <= MAX_URL_LENGTH ? path : null;
}

/** The path, and the host when the request line spelled one (absolute form,
 *  which proxies and some scanners send). */
function requestTarget(request) {
  const parts = request.split(' ');
  if (parts.length < 2 || parts.length > 3) return null;
  if (!/^[A-Z]{3,10}$/.test(parts[0])) return null;
  const path = requestPath(parts[1]);
  if (!path) return null;
  let host = null;
  if (/^https?:\/\//i.test(parts[1])) {
    try {
      host = hostOf(new URL(parts[1]).host);
    } catch {
      return null;
    }
  }
  return { path, host };
}

/**
 * WHICH OF GOOGLE'S CRAWLERS A REQUEST CLAIMS TO BE — a claim, not a fact.
 * Anyone can send these strings; `seo-logs-verify.mjs` decides whether Google
 * did. `googlebot` is the crawler that feeds Search (every Googlebot-* token);
 * `google-other` is the rest of Google's documented crawlers and fetchers.
 * Everything else, Bing included, is not kept at all.
 */
const GOOGLEBOT = /\bGooglebot\b/i;
const GOOGLE_OTHER =
  /\b(?:AdsBot-Google(?:-Mobile)?|Mediapartners-Google|Storebot-Google|Google-InspectionTool|GoogleOther(?:-Image|-Video)?|APIs-Google|FeedFetcher-Google|GoogleProducer|Google-Read-Aloud|Google-Site-Verification|Google-Safety|Google-CloudVertexBot)\b/i;

export function googleFamily(agent) {
  if (typeof agent !== 'string' || agent === '' || agent === '-') return null;
  if (GOOGLEBOT.test(agent)) return 'googlebot';
  if (GOOGLE_OTHER.test(agent)) return 'google-other';
  return null;
}

// The quoted fields escape `"` as `\"`, so a quoted field is a run of
// non-quote non-backslash characters or escape pairs: linear, no backtracking
// blow-up on a hostile line, and the line is length-bounded before it gets here.
const Q = '"((?:[^"\\\\]|\\\\.)*)"';
const TAIL = ` ${Q} (\\d{3}) \\S+(?: ${Q} ${Q})?`;
const COMBINED = new RegExp(`^(\\S+) \\S+ \\S+ \\[([^\\]]+)\\]${TAIL}`);
const VHOST_COMBINED = new RegExp(`^(\\S+) (\\S+) \\S+ \\S+ \\[([^\\]]+)\\]${TAIL}`);

function statusOf(raw) {
  const status = Number(raw);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

/** `fields` is [ip, time, request, status, referer, agent]; `vhost` is the
 *  leading site field of vhost_combined, or null. */
function fromClf(fields, vhost) {
  const [ip, time, request, rawStatus, , agent] = fields;
  const ts = utcTime(time);
  const target = requestTarget(request);
  const status = statusOf(rawStatus);
  if (ts === null || !target || !status) return null;
  return {
    ip,
    day: isoDay(ts),
    ts,
    host: hostOf(vhost) ?? target.host,
    url: target.path,
    status,
    // undefined for the common format: no agent FIELD, which is not the same
    // as an agent of "-".
    agent: agent === undefined ? null : agent,
  };
}

function fromW3c(line, fields) {
  const values = line.split(' ');
  if (values.length !== fields.length) return null;
  const at = (name) => {
    const i = fields.indexOf(name);
    return i === -1 ? undefined : values[i];
  };
  const date = at('date');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = at('time');
  // W3C extended logs in UTC. With no time column the instant is the start of
  // the day, which is all the coverage bookkeeping needs.
  const ts = Date.parse(`${date}T${time && /^\d{2}:\d{2}:\d{2}$/.test(time) ? time : '00:00:00'}Z`);
  if (Number.isNaN(ts) || isoDay(ts) !== date) return null;
  const query = at('cs-uri-query');
  const url = requestPath(`${at('cs-uri-stem') ?? ''}${query && query !== '-' ? `?${query}` : ''}`);
  const status = statusOf(at('sc-status'));
  const ip = at('c-ip');
  if (!url || !status || !ip) return null;
  const raw = at('cs(User-Agent)');
  // IIS writes a space in the agent as `+`.
  return { ip, day: date, ts, host: hostOf(at('cs-host')), url, status, agent: raw === undefined ? null : raw.replace(/\+/g, ' ') };
}

/**
 * One parser per upload: IIS declares its columns once in a `#Fields:` line
 * and every later line is read against it.
 *
 * Answers { ip, day, ts, host, url, status, agent }, 'directive' for a `#`
 * line, or null for a line that is not a request this file can read — which
 * includes a line dated after `latestDay` (default: tomorrow, UTC). A server
 * with a wrong clock would otherwise invent days of coverage in the future,
 * and the room's window is anchored on the newest day it holds.
 */
export function createLineParser({ latestDay = isoDay(Date.now() + 86_400_000) } = {}) {
  let w3cFields = null;
  const read = (line) => {
    const combined = COMBINED.exec(line);
    if (combined) return fromClf(combined.slice(1), null);
    const vhost = VHOST_COMBINED.exec(line);
    if (vhost) return fromClf(vhost.slice(2), vhost[1]);
    return w3cFields ? fromW3c(line, w3cFields) : null;
  };
  return function parse(line) {
    if (typeof line !== 'string' || line === '') return null;
    if (line.startsWith('#')) {
      if (line.startsWith('#Fields:')) w3cFields = line.slice('#Fields:'.length).trim().split(/\s+/);
      return 'directive';
    }
    const rec = read(line);
    return rec && rec.day <= latestDay ? rec : null;
  };
}
