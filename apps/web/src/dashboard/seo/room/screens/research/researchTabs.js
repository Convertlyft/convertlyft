// Touch-ups #12 #13 — what each Keyword research tab reads, and how the rows are
// filtered. Pure, so a test can hold it without a browser.
import { isQuestion } from './shared';

export const RESEARCH_TABS = [
  { value: 'ideas', label: 'Ideas' },
  { value: 'related', label: 'Related' },
  { value: 'questions', label: 'Questions' },
];
/** Each tab asks its own question of the provider (seo-research-modes.mjs). */
export const MODE_FOR_TAB = { ideas: 'ideas', related: 'related', questions: 'suggestions' };

/**
 * The rows a tab shows out of ONE stored pull, narrowed to an intent when one is
 * picked. Questions are the question-shaped searches of the phrase-match pull.
 */
export function researchRows(pull, tab, intent = '') {
  let rows = (pull?.results ?? []).filter((r) => r?.keyword);
  if (tab === 'questions') rows = rows.filter((r) => isQuestion(r.keyword));
  if (intent) rows = rows.filter((r) => r.intent === intent);
  return rows;
}

/** The newest pull of every mode, from the read. An older server sends only `latest`. */
export function pullsByMode(data) {
  if (data?.byMode) return data.byMode;
  const latest = data?.latest;
  return latest ? { [latest.mode ?? 'ideas']: latest } : {};
}

/** Whether a pull answers the question on screen: the same search, in the same country. */
const sameSearch = (pull, latest) => pull && latest && pull.seed === latest.seed && pull.locationCode === latest.locationCode;

/** The pull a tab reads: its own mode's, for the search on screen — else null ("not fetched"). */
export function tabPull(data, tab) {
  const pull = pullsByMode(data)[MODE_FOR_TAB[tab]];
  return sameSearch(pull, data?.latest) ? pull : null;
}

/**
 * The searched phrase's own row, merged across every pull of it we hold: a
 * figure any pull carries is shown, a figure none carries stays null (never 0).
 */
export function seedRow(data) {
  const latest = data?.latest;
  if (!latest) return null;
  const hits = Object.values(pullsByMode(data))
    .filter((p) => sameSearch(p, latest))
    .flatMap((p) => (p.results ?? []).filter((r) => r?.keyword === latest.seed));
  if (hits.length === 0) return null;
  const first = (key) => hits.map((r) => r[key]).find((v) => v != null) ?? null;
  return { keyword: latest.seed, volume: first('volume'), kd: first('kd'), intent: first('intent') };
}
