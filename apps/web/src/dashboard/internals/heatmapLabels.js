/**
 * HOW AN ELEMENT IS NAMED on the Heatmaps page (redesign, app audit 2026-09-30,
 * 04-understand/heatmaps): ONE function for both lists, the taps list and the
 * movement list. Pure: pinned by apps/web/tests/heatmap-redesign.test.ts.
 *
 * The server sends each element's three most common texts by count (never
 * max(), which picked the text that sorts last, so Arabic seen on 3 of 994
 * samples beat the English most people saw), how many distinct texts it had,
 * and for taps where its links went. Element text is page copy the site
 * published; the tracker never reads a field, so nothing anyone typed is here.
 */

/** The element's own selector: the chain is target-first, "a.cta<main<body". */
export const ownSel = (chain) => String(chain ?? '').split('<')[0];
const ownTag = (chain) => ownSel(chain).split(/[.#]/)[0].toLowerCase();

/** Clip to `n` characters at a word edge, with "…". */
export function clip(s, n) {
  const t = String(s ?? '').trim();
  if (t.length <= n) return t;
  let cut = t.slice(0, n);
  if (t[n] !== ' ') {
    const sp = cut.lastIndexOf(' ');
    if (sp > n * 0.5) cut = cut.slice(0, sp);
  }
  return `${cut.replace(/[\s,]+$/, '')}…`;
}

/**
 * { text, main, more, full, link, none, section } for one element.
 * - Text containing "{" or "}" is stylesheet code a theme printed, not copy: dropped.
 * - With text: the most common one, clipped at 48, plus " and N more".
 * - Movement list only: 60+ characters on an element that is not a link or a
 *   button is a block of the page, read as Section: "<first 32>…".
 * - No text: where its links went, else an image, else part of the page.
 */
export function labelOf(el, movement = false) {
  const all = el?.labels ?? [];
  const texts = all.filter((l) => l && l.text && !/[{}]/.test(l.text));
  const nLabels = Math.max(0, Number(el?.nLabels ?? 0) - (all.length - texts.length));
  const tag = ownTag(el?.chain);
  if (texts.length) {
    const t = String(texts[0].text).trim();
    if (movement && t.length >= 60 && tag !== 'a' && tag !== 'button') {
      return { text: `Section: “${clip(t, 32)}”`, section: true, full: t };
    }
    const main = clip(t, 48);
    const more = nLabels > 1 ? `and ${nLabels - 1} more` : '';
    return { text: more ? `${main} ${more}` : main, main, more, full: t };
  }
  if (el?.oneLink) return { text: `Link to ${el.oneLink}`, link: 'one' };
  if (el?.nLinks > 1 && el?.nSections === 1 && el?.section) {
    return { text: `Links to ${el.nLinks} pages in /${el.section}/`, link: 'many' };
  }
  if (el?.nLinks > 1) return { text: `Links to ${el.nLinks} pages`, link: 'many' };
  if (tag === 'img') return { text: 'An image (no text)', none: 'img' };
  return { text: 'Part of the page (no text)', none: 'part' };
}

/**
 * The movement list: rows whose Section: labels read the same are one block
 * of the page, so they merge (their counts add, their selectors join). Rows
 * with no text never merge: two images are two images. Top 10, by count.
 */
export function moveRows(elements, limit = 10) {
  const rows = [];
  for (const el of elements ?? []) {
    const label = labelOf(el, true);
    const same = label.section ? rows.find((r) => r.label.section && r.label.text === label.text) : null;
    if (same) {
      same.n += Number(el.n) || 0;
      same.chains.push(el.chain);
    } else {
      rows.push({ label, n: Number(el.n) || 0, chains: [el.chain] });
    }
  }
  return rows.sort((a, b) => b.n - a.n).slice(0, limit);
}

/** The most-tapped element, as the summary names it. */
export function tapClause(el) {
  const label = labelOf(el, false);
  if (label.link === 'one') return `a link to ${el.oneLink}`;
  if (label.link === 'many') {
    return el.nSections === 1 && el.section
      ? `a link to one of ${el.nLinks} pages in /${el.section}/`
      : `a link to one of ${el.nLinks} pages`;
  }
  if (label.none) return label.none === 'img' ? 'an image with no text' : 'a part of the page with no text';
  return `“${clip(label.full, 48)}”`;
}
