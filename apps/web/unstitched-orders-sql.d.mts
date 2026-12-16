export declare const DRAFT_PATH: string;
export declare const unstitchedJson: (rows: string) => string;
export declare const unstitchedRows: (ws: string, stage: string, from: string, to: string) => string;
export declare const ORDERS_RANGE_SQL: string;
/** purchaseWords(siteType)'s part these say (owner-words.ts). */
type OrderWords = { unit: { one: string; many: string }; drafts: boolean };
export declare function unstitchedNote(u: { orders: number; draft: number }, words: OrderWords): string | null;
export declare function readOrders(
  q: (sql: string, params: unknown[]) => Promise<any[]>, workspaceId: string, purchaseStageId: string | null, fromAt: string, toAt: string,
  words: OrderWords,
): Promise<{ total: number; visits: number; without_visit: { orders: number; draft: number }; note: string | null } | null>;
