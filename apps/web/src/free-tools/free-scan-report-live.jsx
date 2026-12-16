import * as React from 'react';
import { createRoot } from 'react-dom/client';
import FreeScanReport from './free-scan-report';
import { liveController } from './free-scan-live';

/**
 * CVL-604 S4 core (owner Q12=A, 29 Oct; Orch rulings 8 Nov): THE FREE SCAN'S REPORT, MOUNTED LIVE in the page's slot
 * (#scanReport), in the SAME component the server renders for a reopened link (free-scan-report-server.jsx).
 * - Hidden until the first page frame; then each frame fills it in place (free-scan-live.js liveController).
 * - At done, the finished native-1 from the page's own JSON route (GET /api/scan/report, the read the server page makes)
 *   goes into the SAME root: React updates the report where it stands, nothing is remounted, and "so far" goes.
 * - A failed read takes the live report away and resolves false: the page then shows its DOM result (Orch: never blank).
 */
export function mountLive(slot, { fetchImpl = (...args) => fetch(...args), now } = {}) {
  const live = liveController(now ? { now } : undefined);
  let root = null;
  const draw = () => {
    if (!root) { slot.hidden = false; root = createRoot(slot); }
    root.render(<FreeScanReport {...live.view()} />);
  };
  const drop = () => {
    if (root) { root.unmount(); root = null; }
    slot.hidden = true;
    slot.replaceChildren();
  };
  return {
    /** Whether the report is on screen (the page's live state follows it, seo-audit.js). */
    mounted: () => root !== null,
    page(frame) { live.page(frame); draw(); },
    progress(frame) { live.progress(frame); if (root) draw(); },
    reset() { live.reset(); drop(); },
    // A reconnect: the tally starts over and the report stays where it stands (dropping it would move the page); the
    // replayed frames redraw it.
    restart() { live.restart(); },
    async finish(scanId) {
      try {
        const res = await fetchImpl(`/api/scan/report?scan=${encodeURIComponent(scanId)}`);
        if (!res.ok) return (drop(), false);
        // The route answers { native1, target, scannedAt } (free-scan-report.mjs readFinishedScan): the report is native1.
        const body = await res.json();
        const native1 = body?.native1;
        if (native1?.contract !== 'native-1') return (drop(), false);
        live.finish(native1);
        draw();
        return true;
      } catch {
        drop();
        return false;
      }
    },
  };
}
