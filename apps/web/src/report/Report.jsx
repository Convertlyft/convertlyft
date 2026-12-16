import * as React from 'react';
import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import AppTheme from '../shared-theme/AppTheme';
import SeoReportPage from '../dashboard/seo/SeoReportPage';
import { REPORT_TYPOGRAPHY } from '../dashboard/seo/report-page';

// THE REPORT PAGE — the third Vite entry (SEO-1 story 30), what `/r/<token>`
// opens and what the room's "Open the report" opens. Light only: it is read
// on paper as often as on a screen, and a stranger's remembered dark mode is
// not ours to read. No dashboard shell, no sign-in gate, no error reporter:
// a stranger's visit sends nothing anywhere but the one report read.
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppTheme forceLight themeComponents={REPORT_TYPOGRAPHY}>
      <CssBaseline enableColorScheme />
      <SeoReportPage />
    </AppTheme>
  </React.StrictMode>,
);
