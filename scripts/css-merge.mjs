// CVL-849: a page's run of render-blocking stylesheets, merged at build time into one file.
//
// The CVL-795 rework gave /seo-audit six <link rel="stylesheet">s. On slow 4G each costs a round trip before the first
// paint, and in the lab one request with the same bytes took its LCP from 1.94 s back to 1.63 s (cutting 14.7 KB and
// keeping six requests did nothing). The source pages keep their links, so a page still works served as it is.
//
// Only a run of two or more plain links (`<link rel="stylesheet" href="/name.css">`, top-level, nothing between them
// but whitespace) is merged, so the rules arrive in the same order and the cascade is unchanged. Every sheet sits at
// the top level, so a relative url() inside one resolves the same from the merged file. The merged file is named by
// its content: pages with the same run share one file, and a changed sheet is a new name.
import { createHash } from 'node:crypto';

const RUN = /<link rel="stylesheet" href="\/[\w.-]+\.css">(?:\s*<link rel="stylesheet" href="\/[\w.-]+\.css">)+/g;
const HREF = /href="\/([\w.-]+\.css)"/g;

/**
 * @param {string} html
 * @param {(name: string) => string} read  a top-level sheet's text, by file name
 * @returns {{ html: string, sheets: Map<string, string> }}  the page, and each merged file's name and text
 */
export function mergeStylesheets(html, read) {
  const sheets = new Map();
  const out = html.replace(RUN, (run) => {
    const css = [...run.matchAll(HREF)].map((m) => read(m[1])).join('\n');
    const name = `s-${createHash('sha256').update(css).digest('hex').slice(0, 10)}.css`;
    sheets.set(name, css);
    return `<link rel="stylesheet" href="/${name}">`;
  });
  return { html: out, sheets };
}
