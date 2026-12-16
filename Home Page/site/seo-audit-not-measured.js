/**
 * THE CRAWLER'S "NOT MEASURED" IDS, IN WORDS, for the free scan's result (seo-audit-result.js reads them).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * is left out of the sentence rather than printed raw. Split out of seo-audit-result.js (CVL-512) to keep that file
 * within the repo's 500-line cap; loaded just before it on /seo-audit.
 */
window.CvlNotMeasuredWords = {
  'broken-links': 'links to broken pages',
  'subresources': 'images, scripts and stylesheets that fail to load',
  'javascript-rendering': 'pages as a browser builds them',
  'accessibility-in-browser': 'accessibility checks that need a real browser, such as colour contrast',
  'sitemap-coverage': 'how much of your sitemap the scan reached',
  'robots-rules': 'your robots.txt rules',
  'lazy-load-scan': 'content that only loads as you scroll',
  'stylesheets': 'checks that need your stylesheets',
  'static-contrast': 'text colour contrast',
  'axe-unblinded': 'accessibility checks that need your page’s styles',
  'url-variant-probe': 'whether the www, non-www, http and https versions of your address lead to one place',
  'soft-404-probe': 'whether a missing page answers “not found”',
  'lastmod-credibility': 'whether your sitemap’s “last updated” dates are accurate',
  'path-family-coverage': 'which sections of your site the scan covered',
  'entity-references': 'whether the links in your structured data lead to real pages',
  'declared-language': 'whether each page’s declared language matches its text',
};
