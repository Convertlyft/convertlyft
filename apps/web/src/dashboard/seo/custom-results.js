/**
 * WHAT THE OWNER'S CUSTOM RULES FOUND ON ONE CRAWL (S25).
 *
 * Two inputs, both stored with the crawl by the poll and neither read live:
 *
 *   THE RULES THE CRAWL RAN WITH — `summary.run.config.customExtract` and
 *   `.customSearch`, the crawler's own record of what it was started with. Not
 *   the rules saved today: a rule added after this crawl did not run on it,
 *   and a column for it here would be a column of nothing that reads as
 *   "found nothing".
 *
 *   WHAT EACH ROW FOUND — `extractions` / `searches` on each native row, which
 * [removed when published: a note that named a real site or a private business detail]
 *   kept apart: `null` (the rules never ran on this row: a redirect, an error,
 *   a file), a result (found, or found nothing), and an error (the rule could
 *   not be read on that page) — plus "not recorded" (`count: null`) and
 *   "nothing in the part of a long page that was read" (`count 0, partial`).
 *   This keeps them apart all the way to the screen; none of the others is
 *   ever counted as "nothing found".
 *
 * Values are a PREVIEW: the crawler sends the first few per rule per page,
 * each cut short, with the true count beside them, and that count is what is
 * said — "first 10 of 37" — never the length of the preview.
 *
 * Null for a crawl started with no rules, which is most of them: nothing to
 * show is not a finding.
 */

const nameOf = (rule) => String(rule?.name ?? '').trim();

function rulesOf(config) {
  const extract = Array.isArray(config?.customExtract) ? config.customExtract : [];
  const search = Array.isArray(config?.customSearch) ? config.customSearch : [];
  return [
    ...extract.map((r) => ({ purpose: 'extract', name: nameOf(r), kind: r?.kind ?? null, expression: String(r?.expression ?? ''), negate: false })),
    ...search.map((r) => ({ purpose: 'search', name: nameOf(r), kind: r?.kind ?? null, expression: String(r?.expression ?? ''), negate: r?.negate === true })),
  ].map((r) => ({ ...r, key: `${r.purpose}:${r.name}` }));
}

function extractCell(entry) {
  // No entry, or the crawler's "count: null": nothing was recorded for this
  // page. Not a result either way.
  if (!entry || entry.count == null) return { state: 'unrecorded' };
  if (typeof entry.error === 'string' && entry.error !== '') return { state: 'failed', error: entry.error };
  const count = Number(entry.count);
  // Nothing found in PART of a page: a pattern reads only the first part of a
  // very long page, and the crawler says so with `partial`. Not "nothing found".
  if (count === 0 && entry.partial === true) return { state: 'partial' };
  if (count === 0) return { state: 'empty' };
  return {
    state: 'found',
    values: Array.isArray(entry.values) ? entry.values.map(String) : [],
    count,
    // "At least": the match cap cut the list, or only part of the page was read.
    truncated: entry.truncated === true || entry.partial === true,
    // The crawler cut at least one of these values short for the room.
    shortened: entry.shortened === true,
  };
}

function searchCell(entry) {
  if (!entry || entry.count == null) return { state: 'unrecorded' };
  if ((typeof entry.error === 'string' && entry.error !== '') || entry.matched == null) {
    return { state: 'failed', error: typeof entry.error === 'string' ? entry.error : null };
  }
  return {
    state: entry.matched === true ? 'yes' : 'no',
    count: Number(entry.count ?? 0),
    // "At least", never exact: the count hit the crawler's match cap, or the
    // pattern read only part of a long page (the match there is still a match).
    truncated: entry.truncated === true || entry.partial === true,
  };
}

export function customResults(summary, rows) {
  const rules = rulesOf(summary?.run?.config);
  if (rules.length === 0) return null;
  const all = Array.isArray(rows) ? rows : [];
  const ran = all.filter((r) => Array.isArray(r?.extractions) || Array.isArray(r?.searches));
  // A crawler from before S25 ran the rules and sent nothing about them: no
  // row carries either key at all. Said as that, never as "nothing found".
  const unreported = all.length > 0
    && all.every((r) => !(r && typeof r === 'object' && ('extractions' in r || 'searches' in r)));

  const tally = new Map(rules.map((r) => [r.key, { found: 0, empty: 0, partial: 0, yes: 0, no: 0, failed: 0, unrecorded: 0, firstError: null }]));
  const table = ran.map((row) => {
    /** @type {Record<string, { state: string, values?: string[], count?: number, truncated?: boolean, shortened?: boolean, error?: string | null }>} */
    const cells = {};
    for (const rule of rules) {
      const list = rule.purpose === 'extract' ? row.extractions : row.searches;
      const entry = Array.isArray(list) ? list.find((e) => String(e?.name ?? '').trim() === rule.name) : undefined;
      const cell = rule.purpose === 'extract' ? extractCell(entry) : searchCell(entry);
      const t = tally.get(rule.key);
      t[cell.state] += 1;
      if (cell.state === 'failed' && t.firstError === null && cell.error) t.firstError = cell.error;
      cells[rule.key] = cell;
    }
    return { url: String(row?.url ?? ''), cells };
  });

  return {
    rules: rules.map((r) => ({ ...r, tally: tally.get(r.key) })),
    read: ran.length,
    notRun: all.length - ran.length,
    unreported,
    rows: table,
  };
}

/** One cell, as the table shows it and the CSV carries it. */
export function cellText(rule, cell) {
  switch (cell?.state) {
    case 'found': {
      const total = `${cell.count}${cell.truncated ? ' or more' : ''}`;
      // The crawler's per-page budget can leave a rule with a count and no
      // values to show; said as that, never as an empty cell.
      if (cell.values.length === 0) return `${total} found, too many on this page to show here`;
      const notes = [];
      if (cell.values.length < cell.count || cell.truncated) notes.push(`first ${cell.values.length} of ${total}`);
      if (cell.shortened) notes.push('long values shortened');
      const shown = cell.values.join(' · ');
      return notes.length > 0 ? `${shown} (${notes.join('; ')})` : shown;
    }
    case 'empty': return 'nothing found';
    case 'partial': return 'only part of the page was read, and nothing found in it';
    case 'yes': return rule.negate ? 'missing' : `found (${cell.count}${cell.truncated ? ' or more' : ''})`;
    case 'no': return rule.negate ? `present (${cell.count}${cell.truncated ? ' or more' : ''})` : 'not found';
    case 'failed': return 'could not be read';
    default: return 'not recorded';
  }
}

/** How long the first value may be ON SCREEN. The export carries the preview
 *  whole; a table cell holding ten values of five hundred characters is a
 *  table nobody can read. */
const SHORT_CHARS = 120;

/** One cell, as the table SHOWS it: the first value, and how many more. */
export function cellShort(rule, cell) {
  if (cell?.state !== 'found' || cell.values.length === 0) return cellText(rule, cell);
  const first = cell.values[0];
  const clipped = first.length > SHORT_CHARS ? `${first.slice(0, SHORT_CHARS)}…` : first;
  // A count that is a floor (the match cap, or part of a page) is said as one
  // — "(and 0 or more more)" is what the arithmetic would print otherwise.
  if (cell.truncated) return `${clipped} (${cell.count} or more in all)`;
  const more = cell.count - 1;
  return more > 0 ? `${clipped} (and ${more} more)` : clipped;
}

/** The rule's one sentence over every page it ran on. */
export function ruleLine(rule, read) {
  const t = rule.tally;
  const of = `of ${read} page${read === 1 ? '' : 's'} read`;
  let line;
  if (rule.purpose === 'extract') {
    line = `A value on ${t.found} ${of}; nothing found on ${t.empty}.`;
  } else if (rule.negate) {
    line = `Missing from ${t.yes} ${of}; present on ${t.no}.`;
  } else {
    line = `Found on ${t.yes} ${of}; not found on ${t.no}.`;
  }
  if (t.failed > 0) {
    // NOT "nothing found": the rule could not be evaluated on these pages.
    line += ` Could not be read on ${t.failed}${t.firstError ? ` (${t.firstError})` : ''}, so those pages are not counted either way.`;
  }
  if (t.partial > 0) {
    line += ` On ${t.partial} the page was too long to read whole and nothing was found in the part that was read, `
      + 'so those pages are not counted either way.';
  }
  if (t.unrecorded > 0) line += ` No result was recorded for ${t.unrecorded}.`;
  return line;
}

export const KIND_LABEL = { css: 'CSS selector', xpath: 'XPath', regex: 'Pattern' };
