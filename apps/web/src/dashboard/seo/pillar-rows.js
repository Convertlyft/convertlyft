/**
 * The copy-table classes the crawler's pillar slices keep beside their own
 * words, gathered here so copy-table.js imports one module rather than one per
 * slice: it sits at the folder's 500-line ceiling (tests/seo-layout-guard.test.ts).
 * A slice that classes its rows beside its words adds them here.
 */
import { AMP_WRITTEN } from './amp-issue-types';
import { INDEX_ROWS } from './index-issue-types';
import { INDEX_ADDRESS_ROWS } from './index-address-issue-types';
import { REACH_ROWS } from './reach-issue-types';
import { STRUCTURED_DATA_WRITTEN } from './structured-data-issue-types';
import { RENDER_WRITTEN } from './render-issue-types';
import { CONTENT_ROWS } from './content-issue-types';
import { WEBMCP_BROWSER_WRITTEN } from './webmcp-browser-issue-types';
import { EXPERIENCE_ROWS } from './experience-issue-types';
import { ACCESSIBILITY_ROWS } from './accessibility-issue-types';
import { CRAWL_NOTE_ROWS } from './crawl-note-issue-types';

export const PILLAR_ROWS = {
  ...AMP_WRITTEN, // crawler S12
  ...REACH_ROWS, // crawler S13: the 29 Reach ids that had no words
  ...STRUCTURED_DATA_WRITTEN, // crawler S11
  ...RENDER_WRITTEN, // crawler S19: raw versus rendered, and #! links
  ...CONTENT_ROWS, // crawler S48: the 33 Content ids that had no words
  ...WEBMCP_BROWSER_WRITTEN, // crawler S37: agent tools as the browser holds them
  ...INDEX_ROWS, // crawler S14: the page-level Index ids that had no words
  ...INDEX_ADDRESS_ROWS, // crawler S14: the address-level Index ids
  ...EXPERIENCE_ROWS, // crawler S49: the Experience ids that had no words,
  ...ACCESSIBILITY_ROWS, // the accessibility ones among them in a file of their own
  ...CRAWL_NOTE_ROWS, // CVL-890: the crawl's three notes about itself (no pillar)
};
