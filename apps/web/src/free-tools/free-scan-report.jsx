import * as React from 'react';
import PropTypes from 'prop-types';
import AppTheme from '../shared-theme/AppTheme';
import CrawlReport from '../dashboard/seo/CrawlReport';

// CVL-836: the page around the report holds its h1 ("Free SEO audit") and h2 ("What we found"), so a card's h6 title
// ("Site score") is the next level down: h3. REPORT_TYPOGRAPHY does the same under the white-label report's h1 (h2).
const FREE_TYPOGRAPHY = Object.freeze({ MuiTypography: { defaultProps: { variantMapping: { h6: 'h3' } } } });

/**
 * CVL-602 R2 (owner 2026-10-30: the free result is rendered on the server, then hydrated; it shows all findings):
 * THE FINISHED FREE SCAN'S REPORT, as one tree for both sides. The page function renders it to HTML
 * (free-scan-report-server.jsx), the browser hydrates the same tree (seo-audit-report.js, built from
 * free-scan-report-hydrate.jsx), so the markup the server sent is the markup React adopts.
 *
 * CVL-616's CrawlReport, read-only, fed by the scan's stored native-1 (crawlJobSummary: no link graph), in the light
 * scheme the marketing site wears (AppTheme forceLight: no remembered dark mode, no storage).
 */
export default function FreeScanReport({ native1, soFar = null }) {
  return (
    <AppTheme forceLight themeComponents={FREE_TYPOGRAPHY}>
      {/* CVL-793 Q2 (Orch): a free scan's full audit is an account's crawl of the whole site. */}
      {/* CVL-604 (the owner's 1667 ask): the score first, so it is on a phone's first screen once the run folds. */}
      <CrawlReport summary={native1} fullAudit="/start" soFar={soFar} scoreFirst />
    </AppTheme>
  );
}

FreeScanReport.propTypes = {
  /** The finished scan's native-1 (apps/web/free-scan-report.mjs readFinishedScan). */
  native1: PropTypes.object.isRequired,
  /** CVL-604: while the scan runs, the "so far" line ({ label, announce }, free-scan-live.js); null when finished. */
  soFar: PropTypes.shape({ label: PropTypes.string.isRequired, announce: PropTypes.string.isRequired }),
};
