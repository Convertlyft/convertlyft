// Hand-written declarations for seo-meter.mjs (see page-flow-sql.d.mts).
/** Anything with query(sql, params): pg.Pool or the db package's PgDriver. */
export interface MeterPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}
export declare const JEV_CRAWL_RUN_TYPE: 'jev_crawl';
export declare const JEV_ERROR_OWNER_RUN_TYPE: 'error_owner_jev';
import type { VendorCall, VendorCallFacts } from './vendor-calls.mjs';
/** Records the call on vendor_calls (0265, the credit charge), then adds `costUsd` to today's (workspace, run_type)
 *  row of operator_runs; a non-positive cost lands nothing. `facts` is what the caller knows beyond the cost. */
export declare function meterRunCost(pool: MeterPool, ws: string, runType: string, costUsd: number, facts?: Partial<VendorCallFacts> & Pick<VendorCall, 'actionId' | 'actionKind' | 'billedTo'>): Promise<void>;
export declare function meterJevCost(pool: MeterPool, ws: string, usd: number, runType?: string, facts?: Partial<VendorCallFacts> & Pick<VendorCall, 'actionId' | 'actionKind' | 'billedTo'>): Promise<void>;
/** The crawler's `jev.costUsd`, or 0 when absent or not a positive finite number. */
export declare function jevCostOf(status: unknown): number;
/** 0265: the crawler's token and call counts plus its run id, for the ledger row. */
export declare function jevFactsOf(status: unknown, runId: unknown): Partial<VendorCallFacts>;
/** C18: credits per vendor dollar, mirrored from packages/db/src/plans.ts. */
export declare const CREDITS_PER_VENDOR_USD: number;
/** usage.ts creditsFor, mirrored: ceil(usd x CREDITS_PER_VENDOR_USD). */
export declare function creditsForUsd(usd: number): number;
