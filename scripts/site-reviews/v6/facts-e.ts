/**
 * CVL-583 v6 — the facts of part E (will people find you): Search Console for the review's own days and the days
 * before, rankings, the site's newest crawl and its audit, rivals, links, AI answers and the SEO to-dos. Pages in a
 * language folder (/ar/, /fr/ …) are counted per language: they are the site's real pages in that language (owner,
 * 30 Oct), never "copies".
 */
import { answerRows, daysWords, fmt, path, type FactBook } from './facts';

const clicks = (v: number) => fmt.count(v, 'click', 'clicks');
const shown = (v: number) => fmt.count(v, 'time shown', 'times shown');
const place = (v: number) => `position ${fmt.n(v, 1)}`;
const LANG = /^\/([a-z]{2})(?:\/|$)/;

export function partE(b: FactBook): void {
  const { W, B } = b.g.windows; const w = daysWords(W.from, W.to); const p = daysWords(B.from, B.to);
  for (const [k, days] of [['w', w], ['b', p]] as const) {
    const L = `gsc_totals_${k}`;
    b.read('e', `gsc_clicks_${k}`, L, 'rows[0].clicks', `Clicks from Google, ${days}`, 'indexed', clicks);
    b.read('e', `gsc_shown_${k}`, L, 'rows[0].impressions', `Times shown on Google (impressions), ${days}`, 'indexed', shown);
    b.read('e', `gsc_pos_${k}`, L, 'rows[0].position', `average position on Google, ${days}`, 'indexed', place);
    b.read('e', `gsc_days_${k}`, L, 'rows[0].days', `days Search Console has stored, ${days}`, 'indexed', (v) => fmt.count(v, 'day', 'days'));
    b.derive('e', `gsc_ctr_${k}`, [`gsc_clicks_${k}`, `gsc_shown_${k}`], 'Clicks ÷ times shown', (c, s) => (s > 0 ? c / s : null), (v) => `a ${fmt.pct(v, 1)} share who clicked`, `share of times shown that were clicked (say "share who clicked"), ${days}`);
  }
  answerRows(b.g, 'gsc_queries_w', 'rows').slice(0, 10).forEach((r, i) => {
    b.read('e', `q${i}`, 'gsc_queries_w', `rows[${i}].query`, 'a search the site was shown for', 'indexed');
    b.read('e', `q${i}_clicks`, 'gsc_queries_w', `rows[${i}].clicks`, `Clicks for it, ${w}`, 'indexed', clicks);
    b.read('e', `q${i}_shown`, 'gsc_queries_w', `rows[${i}].impressions`, `times shown for it, ${w}`, 'indexed', shown);
    b.read('e', `q${i}_pos`, 'gsc_queries_w', `rows[${i}].position`, `its average position, ${w}`, 'indexed', place);
  });
  answerRows(b.g, 'gsc_pages_w', 'rows').slice(0, 10).forEach((r, i) => {
    const gp = b.read('e', `gp${i}`, 'gsc_pages_w', `rows[${i}].page`, 'a page Google showed', 'indexed');
    // The page as its path: the site's address is on the cover.
    if (gp && typeof gp.value === 'string') { try { gp.display = new URL(gp.value).pathname; } catch { /* already a path */ } }
    b.read('e', `gp${i}_clicks`, 'gsc_pages_w', `rows[${i}].clicks`, `Clicks to it, ${w}`, 'indexed', clicks);
    b.read('e', `gp${i}_shown`, 'gsc_pages_w', `rows[${i}].impressions`, `times shown, ${w}`, 'indexed', shown);
    b.read('e', `gp${i}_pos`, 'gsc_pages_w', `rows[${i}].position`, `average position, ${w}`, 'indexed', place);
  });
  // The newest crawl: pages read, and pages per language folder when the site has them.
  const pages = Object.keys(b.g.answers).filter((l) => /^site_pages(_p\d+)?$/.test(l)).flatMap((l) => answerRows(b.g, l, 'pages'));
  b.read('e', 'crawl_at', 'site_pages', 'crawled_at', 'when the site’s newest crawl ran', 'indexed');
  if (pages.length) {
    const read = pages.filter((r) => r.status === 200);
    b.facts.set('crawl_pages_read', { id: 'crawl_pages_read', part: 'e', display: fmt.count(read.length, 'page', 'pages'), value: read.length, meaning: 'pages the newest crawl read (status 200)', cls: 'indexed', src: { label: 'site_pages', path: '' }, how: 'the crawl’s pages with status 200, counted' });
    const langs = new Map<string, number>();
    for (const r of read) { const m = String(r.path ?? '').match(LANG); const k = m ? m[1]! : 'main'; langs.set(k, (langs.get(k) ?? 0) + 1); }
    if (langs.size > 1) for (const [lang, count] of langs) {
      b.facts.set(`crawl_pages_${lang}`, { id: `crawl_pages_${lang}`, part: 'e', display: fmt.count(count, 'page', 'pages'), value: count, meaning: lang === 'main' ? 'pages read in the site’s main language' : `pages read under /${lang}/ (the site’s own pages in that language)`, cls: 'indexed', src: { label: 'site_pages', path: '' }, how: `the crawl’s pages with status 200 under /${lang}/, counted` });
    }
  }
  b.read('e', 'audit_score', 'seo_audit', 'past_runs[0].score', 'the site audit’s score', 'indexed', (v) => `${fmt.n(v)} of 100`);
  answerRows(b.g, 'seo_audit', 'findings').slice(0, 8).forEach((f, i) => {
    b.read('e', `audit${i}_title`, 'seo_audit', path('findings', i, 'title'), 'an issue the crawl found', 'indexed');
    b.read('e', `audit${i}_severity`, 'seo_audit', path('findings', i, 'severity'), 'how serious it is', 'indexed');
    b.read('e', `audit${i}_pages`, 'seo_audit', path('findings', i, 'pages'), 'pages it is on', 'indexed', (v) => fmt.count(v, 'page', 'pages'));
  });
  answerRows(b.g, 'seo_rank', 'positions').slice(0, 10).forEach((r, i) => {
    b.read('e', `rank${i}_kw`, 'seo_rank', `positions[${i}].keyword`, 'a search tracked weekly', 'indexed');
    b.read('e', `rank${i}_pos`, 'seo_rank', `positions[${i}].position`, 'its position at the last check', 'indexed', place);
    b.read('e', `rank${i}_status`, 'seo_rank', `positions[${i}].status`, 'the check’s status (not_seen: not in the results checked)', 'indexed');
  });
  answerRows(b.g, 'seo_competitors', 'rows').slice(0, 5).forEach((r, i) => {
    b.read('e', `rival${i}`, 'seo_competitors', `rows[${i}].domain`, 'a site that ranks for the same searches', 'indexed');
    b.read('e', `rival${i}_state`, 'seo_competitors', `rows[${i}].state`, 'whether it is a business rival, a directory or other', 'indexed');
    b.read('e', `rival${i}_pos`, 'seo_competitors', `rows[${i}].avgPosition`, 'its average position on the shared searches', 'estimated', place);
  });
  answerRows(b.g, 'seo_backlinks', 'snapshots').slice(0, 4).forEach((s, i) => {
    b.read('e', `links${i}_on`, 'seo_backlinks', `snapshots[${i}].takenOn`, 'the day links were counted', 'indexed');
    b.read('e', `links${i}_sites`, 'seo_backlinks', `snapshots[${i}].referringDomains`, 'sites linking to this one', 'estimated', (v) => fmt.count(v, 'site', 'sites'));
  });
  answerRows(b.g, 'seo_ai', 'history').slice(0, 3).forEach((h, i) => {
    b.read('e', `ai${i}_on`, 'seo_ai', `history[${i}].takenOn`, 'the day AI answers were checked', 'indexed');
    b.read('e', `ai${i}_asked`, 'seo_ai', `history[${i}].total`, 'questions asked of AI assistants', 'indexed', (v) => fmt.count(v, 'question', 'questions'));
    b.read('e', `ai${i}_named`, 'seo_ai', `history[${i}].mentioned`, 'answers that named the site', 'indexed', (v) => fmt.count(v, 'answer', 'answers'));
  });
  for (const action of ['improve', 'create'] as const) answerRows(b.g, `seo_opps_${action}`, 'rows').slice(0, 5).forEach((r, i) => {
    b.read('e', `todo_${action}${i}_kw`, `seo_opps_${action}`, `rows[${i}].keyword`, action === 'improve' ? 'a search an existing page could rank better for' : 'a search with no page yet', 'indexed');
    b.read('e', `todo_${action}${i}_pos`, `seo_opps_${action}`, `rows[${i}].position`, 'the site’s position for it now', 'indexed', place);
    b.read('e', `todo_${action}${i}_volume`, `seo_opps_${action}`, `rows[${i}].volume`, 'searches a month (Estimate, from the data source)', 'estimated', (v) => fmt.n(v));
  });
  b.facts.set('agent_readiness', { id: 'agent_readiness', part: 'e', display: 'Not measured: run the free check at convertlyft.example/agent-readiness', value: 'not measured', meaning: 'whether AI agents can use the site (a review never starts a public scan)', cls: 'indexed', how: 'owner ruling 29 Oct: a review never starts a public scan, so this is not measured' });
}
