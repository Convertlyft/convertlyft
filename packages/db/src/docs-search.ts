/**
 * cvl_docs_search (Agent Surface S5, D6) — a plain search over the public docs
 * written for agents: /llms.txt and /llms-full.txt, as the site serves them.
 *
 * Kept simple on purpose: the files are read from the live site (so the search
 * answers from exactly what any agent can fetch), split at their `##`
 * headings, and ranked by how often the query's words appear — a heading match
 * counts more. Sections come back quoted, never summarised, with where each
 * came from. There is no index to drift and no model in the loop.
 */

export const DOCS_SITE = 'https://convertlyft.example';
const FILES = ['/llms.txt', '/llms-full.txt'];
const TTL_MS = 10 * 60_000;
const EXCERPT = 600;
const RESULTS = 5;

export interface DocSection {
  title: string;
  text: string;
  source: string;
  /** The first convertlyft.example page the section links, else its source file. */
  url: string;
}

let cache: { at: number; sections: DocSection[]; unread: string[] } | null = null;

export function clearDocsCache(): void {
  cache = null;
}

export function sectionsOf(text: string, source: string): DocSection[] {
  const out: DocSection[] = [];
  let title = /^# (.+)$/m.exec(text)?.[1]?.trim() ?? source;
  let body: string[] = [];
  const flush = () => {
    const joined = body.join('\n').trim();
    if (joined || out.length === 0) {
      const link = /https:\/\/convertlyft\.example\/[^\s)"'>]*/.exec(joined)?.[0];
      out.push({ title, text: joined, source, url: link ?? source });
    }
  };
  for (const line of text.split(/\r?\n/)) {
    const heading = /^##+ (.+)$/.exec(line);
    if (heading) {
      flush();
      title = heading[1]!.trim();
      body = [];
    } else if (!(out.length === 0 && body.length === 0 && /^# /.test(line) && line.slice(2).trim() === title)) {
      body.push(line);
    }
  }
  flush();
  return out;
}

async function load(fetchImpl: typeof fetch, site: string): Promise<{ sections: DocSection[]; unread: string[] }> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache;
  const sections: DocSection[] = [];
  const unread: string[] = [];
  for (const file of FILES) {
    const source = `${site}${file}`;
    try {
      const res = await fetchImpl(source, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(String(res.status));
      sections.push(...sectionsOf(await res.text(), source));
    } catch {
      unread.push(source);
    }
  }
  // A half-read is not cached: the next call tries the missing file again.
  if (unread.length === 0) cache = { at: Date.now(), sections, unread };
  return { sections, unread };
}

/** Words that say nothing about a section: "what counts as a conversion" is about counts and conversion. */
const STOP = new Set(['a', 'an', 'as', 'the', 'is', 'are', 'what', 'how', 'do', 'does', 'my', 'of', 'to', 'for', 'in', 'on', 'and', 'or', 'can', 'i', 'it', 'be']);
const words = (q: string) => [...new Set(q.toLowerCase().split(/[^a-z0-9_./-]+/).filter((w) => w.length >= 2 && !STOP.has(w)))];
/** A long section repeating a word is not more about it than a short one naming it: body counts stop at 3. */
const BODY_CAP = 3;

function count(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n += 1;
  return n;
}

/** `extra`: sections the caller holds in code (backlog 24, 111: skills, install guides, metric definitions). */
export async function searchDocs(query: string, opts: { fetchImpl?: typeof fetch; site?: string; extra?: readonly DocSection[] } = {}) {
  const site = opts.site ?? DOCS_SITE;
  const loaded = await load(opts.fetchImpl ?? fetch, site);
  const sections = [...loaded.sections, ...(opts.extra ?? [])];
  const unread = loaded.unread;
  const terms = words(query);
  const ranked = sections
    .map((s) => {
      const title = s.title.toLowerCase();
      const text = s.text.toLowerCase();
      const hits = terms.filter((t) => title.includes(t) || text.includes(t));
      const score = terms.reduce((sum, t) => sum + 3 * count(title, t) + Math.min(BODY_CAP, count(text, t)), 0) * hits.length;
      return { s, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, RESULTS);
  const results = ranked.map(({ s }) => ({
    title: s.title,
    url: s.url,
    source: s.source,
    excerpt: s.text.length > EXCERPT ? `${s.text.slice(0, EXCERPT)}…` : s.text,
  }));
  return {
    query,
    results,
    sources: FILES.map((f) => `${site}${f}`),
    ...(unread.length ? { unread } : {}),
    ...(results.length === 0 ? { note: 'Nothing in the public docs matched those words. Try fewer or plainer words, or read https://convertlyft.example/llms.txt.' } : {}),
    evidence: 'indexed' as const,
  };
}
