/**
 * CVL-463 #4 (owner, 2026-10-31, in the Orchestrator's session): the words of the "Google may not recognise your brand
 * yet" to-do, one table, as the owner approved them. The rule (rules-seo.ts) and the check line (check-line.ts) read it.
 */
export const BRAND_COPY = {
  title: 'Google may not recognise your brand yet',
  why: (brand: string, date: string): string =>
    `On ${date} a Google search for "${brand}" did not show your site in the top 10, and none of its "People also ask" questions name you.`,
  example: (question: string): string => `Google asked about: "${question}".`,
  steps: [
    'Write your name the same way everywhere on your site: page titles, footer and about page.',
    'Add Organization structured data with your name, logo and links to your profiles (sameAs).',
    'Use the same name on the profiles and listings that link back to you.',
  ],
  check: 'searches for your own name that do not show your site',
  // Review L1 of #1915: the to-do's impact note and evidence labels live here too, so one table holds every word of it.
  // These four are new words, beyond the set the owner approved on 31 Oct (the metric's name is the check line's).
  // CVL-846 S20: the stake line says "<count> <impactNote>", so this names the count's word first.
  impactNote: "tracked searches for the site's own name",
  evidence: { search: 'Search', checkedOn: 'Checked on', question: 'A question Google asked' },
} as const;
