// CVL-1019: what gsc_capture_coverage.last_error holds for a Search Console property Google refuses for permission (the
// connected account has no sufficient permission on it). A fixed text, never Google's words: they name the property.
// The capture writes it (packages/operator/src/gsc-capture.ts); the SEO room (apps/web seo-overview.mjs, seo-room-reads.mjs)
// and the MCP (seo-room.ts) read it with isGscRefused, so the room and an assistant say the same thing.
export const GSC_REFUSED_ERROR = 'permission refused: Pipedream proxy responded 403';

/** Whether a coverage row's last_error is a permission refusal (GSC_REFUSED_ERROR), not any other failure. */
export function isGscRefused(lastError) {
  return lastError === GSC_REFUSED_ERROR;
}
