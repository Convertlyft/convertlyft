import { REPORT_SECTIONS, reportSections } from '../../../seo-share-report.mjs';

/**
 * A SHARED REPORT'S SECTIONS, IN WORDS (SEO wave 3, unit D): the names the
 * templates screen and the share card use, and the report's opening sentence.
 * Which sections exist, and how a list is cleaned, is seo-share-report.mjs's.
 */

/** Each section's name on the room's screens. */
export const SECTION_LABELS = Object.freeze({
  score: 'The score',
  findings: 'What the crawl found',
  'not-assessed': 'Checks it could not run',
});

/** The same, inside a sentence. */
const IN_A_SENTENCE = {
  score: 'the score',
  findings: 'what the crawl found',
  'not-assessed': 'the checks it could not run',
};

/** A list of sections as one line: "The score · Checks it could not run". */
export function sectionsLine(sections) {
  return reportSections(sections).map((key) => SECTION_LABELS[key]).join(' · ');
}

const joined = (parts) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/**
 * THE REPORT'S OPENING SENTENCE. The whole report keeps the words it always
 * had. A report with a section left out SAYS which, because a report without
 * its "could not run" list would otherwise read as one where every check ran,
 * and one without its findings as a site with none.
 */
export function reportOutline(sections) {
  const keep = reportSections(sections);
  if (keep.length === REPORT_SECTIONS.length) {
    return 'The score first, then the problems the crawl found that we can show, with how to fix each, then the '
      + 'checks it could not run. A check that could not run is listed as that, never as a pass.';
  }
  const left = REPORT_SECTIONS.filter((key) => !keep.includes(key));
  return `This report shows ${joined(keep.map((key) => IN_A_SENTENCE[key]))}. The person who shared it left out `
    + `${joined(left.map((key) => IN_A_SENTENCE[key]))}, so ${left.length === 1 ? 'its' : 'their'} absence says nothing `
    + 'about the site.';
}
