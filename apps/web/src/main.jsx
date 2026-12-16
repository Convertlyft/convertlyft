import './dashboard/seo/crawler-name-ours';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import AuthShell from './shell/AuthShell';
import { installStaleChunkReload } from './shell/stale-chunk';
import { installErrorReporting } from './dashboard/internals/report-error';

installErrorReporting();
installStaleChunkReload();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthShell />
  </React.StrictMode>,
);
