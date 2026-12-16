// CVL-446 #7: the chain's own limits, in a module with no imports, so the MCP catalogue (bundled into connect-server
// for Ask) can read them without loading the chain (seo-room.ts: the chain is handed in by the doors, 0211).
/** New briefs one chain run makes per market, at most (seo-flow-briefs autoBriefs). */
export const AUTO_BRIEFS = 5;
