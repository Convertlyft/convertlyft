import * as React from 'react';

// CVL-500 B (bundle budget C4/L2): the site audit's line loads with the screen that shows it, not in the dashboard's
// entry chunk; nothing is drawn until it has loaded (the line itself says nothing until its read answers, too).
const FirstAuditLine = React.lazy(() => import('./FirstAuditLine'));

/** FirstAuditLine, loaded on demand: same props. */
export default function LazyFirstAuditLine(props) {
  return (
    <React.Suspense fallback={null}>
      <FirstAuditLine {...props} />
    </React.Suspense>
  );
}
