import * as React from 'react';
import { hydrateRoot } from 'react-dom/client';
import FreeScanReport from './free-scan-report';
import { mountLive } from './free-scan-report-live';

// /seo-audit-report.js (scripts/build-public-tools.mjs, CVL-602 R2): the finished free scan's report came from the
// server (staging/api/scan/page.mjs); this adopts it, so its issues open their drawers. Loaded deferred, after the
// page has painted. The data is the page's own JSON block, never fetched again. Without both, it does nothing.
const data = document.getElementById('cvl-scan-report');
const slot = document.getElementById('scanReport');
if (data && slot) {
  try {
    hydrateRoot(slot, <FreeScanReport native1={JSON.parse(data.textContent).native1} />);
  } catch {
    // ponytail: the server's HTML stays readable without its drawers; nothing to show the visitor here.
  }
} else if (slot && !window.CvlScanReport) {
  // CVL-604 S4 core: no server report, so a pressed scan loaded this (seo-audit.js loadReport): the live report, fed the
  // crawler's frames by the page, the ones that came before it first, in order.
  const live = mountLive(slot);
  window.CvlScanReport = live;
  const queued = window.CvlScanReportQueue || [];
  for (const [method, arg] of queued.splice(0)) live[method](arg);
  // Pages that came before the bundle mounted it just now: the page's live state shows it (hand.css html.scan-live).
  if (live.mounted()) document.documentElement.classList.add('scan-live');
}
