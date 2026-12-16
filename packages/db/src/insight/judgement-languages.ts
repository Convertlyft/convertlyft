/**
 * CVL-444 S3 (D26, owner 10-23): the languages whose Jev answers have a MEASURED accuracy bar. The crawler's own
 * `judgements.<lang>` verified field is not that: `judgements.ar` was verified on 2 replies from 1 page. On a page in
 * any other language the answer is still shown, marked "may be wrong", and it never hides, demotes or pre-marks a
 * finding. A language joins this list only when its non-Jev-labelled set passes the D20 bar.
 */
export const MEASURED_JUDGEMENT_LANGUAGES: ReadonlySet<string> = new Set(['en']);

/** A page's language: its declared lang (the crawler's pageFacts.lang) first, then a locale in its path, then English. */
export function pageLanguage(declared: string | null | undefined, pathLocale: string | null | undefined): string {
  const primary = (s: string | null | undefined) => (typeof s === 'string' && s.trim() ? s.trim().split(/[-_]/)[0]!.toLowerCase() : null);
  return primary(declared) ?? primary(pathLocale) ?? 'en';
}

/** Whether a Jev answer on a page in this language may act (set aside, hide, demote, pre-mark). */
export function judgementMayAct(lang: string): boolean {
  return MEASURED_JUDGEMENT_LANGUAGES.has(lang);
}
