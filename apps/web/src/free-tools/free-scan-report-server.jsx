import * as React from 'react';
import { renderToString } from 'react-dom/server';
import FreeScanReport from './free-scan-report';

/** The report's HTML for the page function (CVL-602 R2). Emotion writes each style next to its markup, so the HTML
 *  carries its own CSS (style-src 'unsafe-inline') and needs no script to paint. React escapes every crawler string. */
export function renderFreeScanReport(native1) {
  return renderToString(<FreeScanReport native1={native1} />);
}
