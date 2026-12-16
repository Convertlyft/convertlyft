// Split out of audit-map.js (touch-ups #3, the 500-line ceiling); audit-map
// re-exports `urlCriteriaFailed`, so every importer is unchanged.

/**
 * Which of the four seo_friendly_url criteria actually failed. The sub-checks
 * are not redundant with the parent — the parent says "one of four failed" and
 * these say which, which is the difference between a finding and a shrug.
 */
const URL_CRITERIA = {
  seo_friendly_url_characters_check: 'it contains special characters',
  seo_friendly_url_dynamic_check: 'it carries query parameters',
  seo_friendly_url_keywords_check: 'it does not use words from the page',
  seo_friendly_url_relative_length_check: 'the path is over 120 characters',
};

/** The failed criteria for one page, in the provider's own terms. */
export function urlCriteriaFailed(page) {
  return Object.entries(URL_CRITERIA)
    .filter(([key]) => page?.checks?.[key] === false)
    .map(([, why]) => why);
}
