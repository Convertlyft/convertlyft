// CVL-695 (owner Q51, 2026-11-01): our crawler's name in our own words (/bot: ConvertlyftBot/1.0). Imported for its
// effect by the app's entry (src/main.jsx, first) and by scripts/sync-scan-fixes.mjs (the free scan's fixes); NEVER by
// the report, whose white-label bundle must hold no mark of ours (apps/web/tests/seo-white-label-build.test.ts).
import { setCrawlerName } from './audit-issues';

setCrawlerName('ConvertlyftBot');
