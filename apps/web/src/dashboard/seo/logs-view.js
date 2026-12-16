/**
 * PAGES › SERVER LOGS, AS THE SCREEN SAYS IT (seo-pages mockup, state "logs").
 *
 * GET /seo/logs (seo-logs-view.mjs) sends the stored counts and, where it
 * could not answer, a reason instead of a number. This module turns that into
 * the screen's sentences, tiles and rows, and computes nothing a reader could
 * not compute from the payload: every figure is one of its fields, a sum of
 * them, or one over the verified Googlebot total it already carries.
 *
 * MISSING FILES ARE NOT MISSING PAGES. The service files every 4xx/5xx Google
 * got under one "error" kind, and on a Next.js site most of those are build
 * chunks that went away with the last deploy — a different fix, and a smaller
 * worry, than a page people search for answering 404. So the addresses are
 * split by file extension here. The split is only made when every address of
 * the kind is in the list the service sent (it sends the 50 most requested);
 * past that, the rest cannot be sorted and nothing is split.
 */
import { rateText } from '../../../../../packages/db/src/rate-text';

const count = (n) => Number(n).toLocaleString('en-US');
const pct = (share) => rateText(Number(share));
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

/** Extension → kind of file. Everything not here is a page (a PDF included:
 *  Google can show a PDF in its results, so a missing one is a missing page). */
const FILE_KINDS = [
  ['script', /\.(?:m?js|map)$/i],
  ['stylesheet', /\.css$/i],
  ['feed', /(?:^|\/)(?:rss|atom|feed)(?:\.xml)?\/?$|\.(?:rss|atom)$/i],
  ['sitemap', /sitemap[^/]*\.xml(?:\.gz)?$/i],
  ['xml', /\.xml(?:\.gz)?$/i],
  ['data', /\.(?:json|webmanifest)$/i],
  ['image', /\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/i],
  ['font', /\.(?:woff2?|ttf|otf|eot)$/i],
  ['media', /\.(?:mp4|webm|mp3)$/i],
  ['text', /\.txt$/i],
];

/** How each kind is named in a count ("4 script files, 1 feed") and on a row. */
const KIND_WORDS = {
  script: ['script file', 'script files', 'script'],
  stylesheet: ['stylesheet', 'stylesheets', 'stylesheet'],
  feed: ['feed', 'feeds', 'feed'],
  sitemap: ['sitemap', 'sitemaps', 'sitemap'],
  xml: ['XML file', 'XML files', 'XML file'],
  data: ['data file', 'data files', 'data file'],
  image: ['image', 'images', 'image'],
  font: ['font file', 'font files', 'font'],
  media: ['video or audio file', 'video or audio files', 'video or audio'],
  text: ['text file', 'text files', 'text file'],
};

/** The kind of file an address is, or null for a page. */
export function fileKind(address) {
  const path = String(address ?? '').split(/[?#]/)[0];
  for (const [kind, pattern] of FILE_KINDS) if (pattern.test(path)) return kind;
  return null;
}

const bucket = (view, key) => (view?.waste?.buckets ?? []).find((b) => b.key === key) ?? null;
const codesFrom = (view, test) => (view?.statusMix ?? []).map((s) => Number(s.status)).filter(test);
const isMissingCode = (c) => c === 404 || c === 410;

/**
 * The error kind, split into files and pages — only when the list holds every
 * address of the kind.
 */
export function splitErrors(errorBucket) {
  const urls = Array.isArray(errorBucket?.urls) ? errorBucket.urls : [];
  const complete = errorBucket?.assessed === true && Number(errorBucket.count) === urls.length;
  const files = { addresses: 0, hits: 0 };
  const pages = { addresses: 0, hits: 0 };
  const kinds = new Map();
  for (const u of urls) {
    const kind = fileKind(u.url);
    const side = kind ? files : pages;
    side.addresses += 1;
    side.hits += Number(u.hits) || 0;
    if (kind) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const named = [...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, n]) => plural(n, KIND_WORDS[kind][0], KIND_WORDS[kind][1])).join(', ');
  return { complete, files: { ...files, kinds: named }, pages };
}

/** "a, b or c" */
function joinOr(parts) {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

/** The words for the error kind, from the codes Google actually got. */
function errorWords(view) {
  const codes = codesFrom(view, (c) => c >= 400);
  const missing = codes.length > 0 && codes.every(isMissingCode);
  return {
    codes,
    file: missing ? 'a missing file' : 'an error on a file',
    page: missing ? 'a missing page' : 'an error on a page',
    fileRow: missing ? 'Missing file' : 'File answered with an error',
    pageRow: missing ? 'Missing page' : 'Page answered with an error',
  };
}

/** What Google got that it could not use, as the parts of one sentence. */
function wasteParts(view) {
  const redirect = bucket(view, 'redirect');
  const error = bucket(view, 'error');
  const words = errorWords(view);
  const split = splitErrors(error);
  const parts = [];
  if (Number(redirect?.hits) > 0) parts.push('a redirect');
  if (Number(error?.hits) > 0) {
    if (split.complete) {
      if (split.files.hits > 0) parts.push(words.file);
      if (split.pages.hits > 0) parts.push(words.page);
    } else {
      parts.push('an error');
    }
  }
  return { parts, split, error, words };
}

/**
 * ONE SENTENCE: how much of what Googlebot asked for went to something it
 * could not use. `leak` is true when any did (the amber dot).
 */
export function logsVerdict(view) {
  const total = Number(view?.waste?.total) || 0;
  if (total === 0) return { text: 'No request in these days was verified as Googlebot.', leak: false };
  const { parts, split, error, words } = wasteParts(view);
  const nonIndexable = bucket(view, 'non-indexable');
  const parameter = bucket(view, 'parameter');
  if (nonIndexable?.assessed && Number(nonIndexable.hits) > 0) parts.push('a page that asks not to be indexed');
  if (parameter?.assessed && Number(parameter.hits) > 0) parts.push('a copy of a page made by address parameters');
  if (parts.length === 0) {
    return { text: `None of Googlebot’s ${count(total)} requests got a redirect or an error.`, leak: false };
  }
  let text = `${count(view.waste.hits)} of Googlebot’s ${count(total)} requests (${pct(view.waste.share)}) got ${joinOr(parts)}.`;
  if (Number(error?.hits) > 0 && split.complete && split.files.hits > 0 && split.pages.hits === 0) {
    text += words.page === 'a missing page' ? ' None got a missing page.' : ' No page got an error.';
  }
  return { text, leak: true };
}

/** The three tiles. Values and captions are strings, ready to print. */
export function logsTiles(view) {
  const total = Number(view?.waste?.total) || 0;
  const gb = view?.requests?.googlebot ?? { verified: 0, unverified: 0, fake: 0 };
  const claimed = Number(gb.verified) + Number(gb.unverified) + Number(gb.fake);
  const servedHits = (view?.statusMix ?? [])
    .filter((s) => (s.status >= 200 && s.status < 300) || s.status === 304)
    .reduce((a, s) => a + Number(s.hits), 0);
  const { parts } = wasteParts(view);
  const wasted = Number(bucket(view, 'redirect')?.hits ?? 0) + Number(bucket(view, 'error')?.hits ?? 0);
  return [
    {
      key: 'requests',
      label: 'Googlebot requests',
      value: count(gb.verified),
      caption: claimed === 0
        ? 'none in these days'
        : claimed === Number(gb.verified)
          ? `all ${count(claimed)} checked as really Google`
          : `${count(gb.verified)} of ${count(claimed)} checked as really Google`,
      leak: false,
    },
    { key: 'page', label: 'Got the page', value: count(servedHits), caption: total > 0 ? pct(servedHits / total) : '—', leak: false },
    {
      key: 'waste',
      label: parts.length > 0 ? `Got ${joinOr(parts)}` : 'Got a redirect or an error',
      value: count(wasted),
      caption: total > 0 ? pct(wasted / total) : '—',
      leak: wasted > 0,
    },
  ];
}

/** The service passes the crawler's own reason through; said in the room's
 *  words ("address", never "URLs"), its number unchanged. */
export function plainWhy(why) {
  if (typeof why !== 'string') return null;
  return why
    .replace(/\b(\d[\d,]*) URLs?\b/g, (_, n) => `${n} ${n === '1' ? 'address' : 'addresses'}`)
    .replace(/\bURLs\b/g, 'addresses')
    .replace(/\bURL\b/g, 'address');
}

const shareOf = (hits, total) => (total > 0 && hits > 0 ? pct(hits / total) : '—');

/**
 * WHERE THOSE REQUESTS WENT: the status mix and the waste kinds as one table.
 * A row the service could not work out carries `requests: null` and its
 * reason (`why`); `crawl` marks the reasons a fuller crawl would answer.
 */
export function wentRows(view) {
  const total = Number(view?.waste?.total) || 0;
  const rows = [];
  for (const s of view?.statusMix ?? []) {
    const code = Number(s.status);
    if (!(code >= 200 && code < 300) && code !== 304) continue;
    rows.push({
      key: `status-${code}`,
      label: code === 304 ? 'Not changed since Google last asked (304)' : `Got the page (${code})`,
      requests: count(s.hits),
      share: pct(s.share),
      addresses: '—',
    });
  }
  const redirect = bucket(view, 'redirect');
  const redirectCodes = codesFrom(view, (c) => c >= 300 && c < 400 && c !== 304);
  if (redirect) {
    rows.push({
      key: 'redirect',
      label: redirectCodes.length > 0 ? `Redirected (${redirectCodes.join(', ')})` : 'Redirected',
      requests: count(redirect.hits ?? 0),
      share: redirect.share == null ? '—' : pct(redirect.share),
      addresses: count(redirect.count ?? 0),
    });
  }
  const { split, error, words } = wasteParts(view);
  if (error) {
    const codes = words.codes.join(', ');
    if (split.complete) {
      rows.push({
        key: 'error-files',
        label: split.files.hits > 0 ? `${words.fileRow} (${codes})` : words.fileRow,
        requests: count(split.files.hits),
        share: shareOf(split.files.hits, total),
        addresses: count(split.files.addresses),
        caption: split.files.kinds || null,
      });
      rows.push({
        key: 'error-pages',
        label: split.pages.hits > 0 ? `${words.pageRow} (${codes})` : words.pageRow,
        requests: count(split.pages.hits),
        share: shareOf(split.pages.hits, total),
        addresses: count(split.pages.addresses),
      });
    } else {
      rows.push({
        key: 'error',
        label: codes ? `Answered with an error (${codes})` : 'Answered with an error',
        requests: count(error.hits ?? 0),
        share: error.share == null ? '—' : pct(error.share),
        addresses: count(error.count ?? 0),
        caption: Number(error.count) > 0
          ? `Only the ${count(error.urls?.length ?? 0)} most requested addresses are listed, so they are not split into files and pages.`
          : null,
      });
    }
  }
  for (const [key, label] of [
    ['non-indexable', 'Pages that ask not to be indexed'],
    ['parameter', 'Copies of a page made by address parameters'],
  ]) {
    const b = bucket(view, key);
    if (!b) continue;
    rows.push(b.assessed
      ? { key, label, requests: count(b.hits ?? 0), share: b.share == null ? '—' : pct(b.share), addresses: count(b.count ?? 0) }
      : { key, label, requests: null, share: null, addresses: null, why: plainWhy(b.why), crawl: true });
  }
  return rows;
}

/**
 * The addresses the service listed, with what Google got, and a chip per kind
 * for the filter. The counts are of the LISTED addresses; a kind with more
 * than the list holds says so beside the table (`more`).
 */
export function addressRows(view) {
  const rows = [];
  const words = errorWords(view);
  const missing = words.fileRow === 'Missing file';
  for (const u of bucket(view, 'redirect')?.urls ?? []) rows.push({ url: u.url, hits: u.hits, group: 'redirect', got: 'Redirected' });
  for (const u of bucket(view, 'error')?.urls ?? []) {
    const kind = fileKind(u.url);
    rows.push(kind
      ? { url: u.url, hits: u.hits, group: 'file', got: `${missing ? 'Missing file' : 'Error on a file'} (${KIND_WORDS[kind][2]})` }
      : { url: u.url, hits: u.hits, group: 'page', got: missing ? 'Missing page' : 'Error on a page' });
  }
  for (const u of bucket(view, 'non-indexable')?.urls ?? []) rows.push({ url: u.url, hits: u.hits, group: 'non-indexable', got: 'Asks not to be indexed' });
  for (const u of bucket(view, 'parameter')?.urls ?? []) rows.push({ url: u.url, hits: u.hits, group: 'parameter', got: 'Copy made by address parameters' });
  const n = (group) => rows.filter((r) => r.group === group).length;
  const chips = [{ key: 'all', label: `All ${count(rows.length)}` }];
  for (const [group, label] of [
    ['redirect', 'Redirected'],
    ['file', missing ? 'Missing files' : 'Files with an error'],
    ['page', missing ? 'Missing pages' : 'Pages with an error'],
    ['non-indexable', 'Not to be indexed'],
    ['parameter', 'Parameter copies'],
  ]) {
    if (n(group) > 0) chips.push({ key: group, label: `${label} ${count(n(group))}` });
  }
  const more = (view?.waste?.buckets ?? [])
    .filter((b) => b.assessed && Number(b.count) > (b.urls?.length ?? 0))
    .map((b) => `${{ error: 'Errors', redirect: 'Redirected', 'non-indexable': 'Not to be indexed', parameter: 'Parameter copies' }[b.key] ?? b.key}: `
      + `${count(b.count)} addresses; the ${count(b.urls.length)} most requested are listed below and in the export.`);
  return { rows, chips, more };
}

/** "Oct 2", with the year when it is not this year's. UTC: the logs count UTC days. */
export function dayLabel(iso, now = new Date()) {
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? `${iso}T00:00:00Z` : String(iso));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const opts = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (d.getUTCFullYear() !== now.getUTCFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}

/** The header's sentence: whose logs, which days, and the crawl compared. */
export function coverageLine(view, now = new Date()) {
  const c = view?.coverage;
  if (!c) return null;
  const from = dayLabel(c.from, now);
  const to = dayLabel(c.to, now);
  const range = c.from === c.to ? from : `${from} – ${to}`;
  const crawled = view?.crawl?.finishedAt ? dayLabel(view.crawl.finishedAt, now) : null;
  // The one owner-facing "UTC" the display-times rule allows (Orchestrator, pp1007): the uploaded access logs
  // are counted in UTC days, so the range says so; it is the logs' zone, not a time shown on the site's clock.
  return `From the access logs you uploaded for ${view.site}: ${range} (${plural(c.days, 'day', 'days')}, UTC).`
    + (crawled ? ` Compared with the crawl of ${crawled}.` : '');
}

/** The Google check, in one line; the method and the table fold under it. */
export function googleCheckLine(view) {
  const clause = (r, noun) => {
    const claimed = Number(r?.verified ?? 0) + Number(r?.unverified ?? 0) + Number(r?.fake ?? 0);
    let s = `${count(r?.verified ?? 0)} of ${count(claimed)} ${noun}`;
    if (Number(r?.unverified) > 0) s += `, ${count(r.unverified)} could not be checked`;
    if (Number(r?.fake) > 0) s += `, ${count(r.fake)} ${Number(r.fake) === 1 ? 'was' : 'were'} not Google`;
    return s;
  };
  return `How we know it was Google — ${clause(view?.requests?.googlebot, 'Googlebot requests checked as really Google')}; `
    + `${clause(view?.requests?.['google-other'], 'from other Google crawlers')}.`;
}
