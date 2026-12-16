import { categoryLabel } from './audit-native';

/**
 * CVL-602 slice 2 (card: "all to-dos with filters (severity, page)"; the SEO v2 Lead's ruling, 7 Nov: the crawler's
 * categories filter the issues, with counts). What CrawlReport's filter bar offers, and the issues one choice keeps.
 *
 * A page's issues come from each finding's example pages (`samples`), which can be fewer than the pages it is on
 * (`pageCount`): then `pagesAreExamples`, and the bar says so, never "this page has nothing else".
 */
const SEVERITIES = [['critical', 'Critical'], ['error', 'Error'], ['warning', 'Warning'], ['info', 'Info']];
const severityOf = (i) => (SEVERITIES.some(([s]) => s === i?.severity) ? i.severity : 'info');
const categoryOf = (i) => (categoryLabel(i?.category) === 'Other' ? 'other' : String(i.category));
const pagesOf = (i) => (Array.isArray(i?.samples) ? i.samples : []).map((u) => (typeof u === 'string' ? u : u?.url)).filter(Boolean);

export function filterOptions(issues) {
  const list = Array.isArray(issues) ? issues : [];
  const count = (keyOf) => list.reduce((m, i) => m.set(keyOf(i), (m.get(keyOf(i)) ?? 0) + 1), new Map());
  const sev = count(severityOf);
  const cat = count(categoryOf);
  const pages = new Map();
  for (const i of list) for (const u of new Set(pagesOf(i))) pages.set(u, (pages.get(u) ?? 0) + 1);
  return {
    severity: SEVERITIES.filter(([k]) => sev.get(k)).map(([key, label]) => ({ key, label, n: sev.get(key) })),
    category: [...cat.entries()]
      .map(([key, n]) => ({ key, label: key === 'other' ? 'Other' : categoryLabel(key), n }))
      .sort((a, b) => (a.key === 'other') - (b.key === 'other') || a.label.localeCompare(b.label)),
    page: [...pages.entries()].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key)),
    pagesAreExamples: list.some((i) => pagesOf(i).length < Number(i?.pageCount ?? 0)),
  };
}

/** The issues every given choice keeps (null or absent: any). */
export function filterIssues(issues, { severity = null, category = null, page = null } = {}) {
  return (Array.isArray(issues) ? issues : []).filter((i) => (!severity || severityOf(i) === severity)
    && (!category || categoryOf(i) === category)
    && (!page || pagesOf(i).includes(page)));
}
