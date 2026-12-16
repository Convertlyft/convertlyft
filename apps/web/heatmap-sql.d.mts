// Hand-written declarations for heatmap-sql.mjs, so the MCP server's heatmap
// tool (Agent Surface S7) runs the Heatmaps page's own statement without
// pulling checkJs over the .mjs surface.
export declare const HEATMAP_LIST_LIMIT: number;
export declare const HEATMAP_LIST_SQL: string;
/** $1 ws, $2 path, $3 from, $4 to (days in the site’s report zone, K2). One `blob` row, keyed by device: phone | computer | no_device. */
export declare const HEATMAP_EVIDENCE_SQL: string;
export declare function heatmapSearch(q: unknown): string;
export declare function heatmapPath(p: unknown): string;
