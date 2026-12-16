// "Write the fix" (SEO marginal gains S3d, 2026-10-15): which Site audit issues a new title, meta
// description or main heading fixes, and which field fixes each. Pure, so the room's screen and the
// server's writer (seo-fix-draft.mjs) read one list. The room's subset of copy-table.js WRITABLE —
// the body-text ones (thin-content, hard-to-read) need a writing plan, not a three-field fix.
export const FIXABLE = Object.freeze({
  'missing-title': ['title'], 'title-too-long': ['title'], 'title-too-short': ['title'], 'title-duplicate': ['title'], 'title-same-as-h1': ['title'],
  'missing-meta-description': ['meta'], 'meta-description-too-long': ['meta'], 'meta-description-too-short': ['meta'], 'duplicate-description': ['meta'],
  'missing-h1': ['h1'], 'h1-too-long': ['h1'], 'h1-duplicate': ['h1'],
});
export const FIX_IDS = new Set(Object.keys(FIXABLE));
export const isFixable = (issueId) => FIX_IDS.has(String(issueId ?? ''));
