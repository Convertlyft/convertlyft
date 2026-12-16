// Hand-written declarations for vendor-calls.mjs (see seo-meter.d.mts). The
// types themselves live in packages/db/src/vendor-calls.ts so every TypeScript
// caller shares one shape.
import type { ActionKind, Vendor, VendorCall } from '../../packages/db/src/vendor-calls';

export type { ActionKind, Vendor, VendorCall, VendorCallFacts, VendorCallHook } from '../../packages/db/src/vendor-calls';

/** Anything with query(sql, params): pg.Pool or the db package's PgDriver. */
export interface VendorCallPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export declare const VENDORS: readonly Vendor[];
export declare const ACTION_KINDS: readonly ActionKind[];
/** Jev run types are Typesafe; every other metered run type is DataForSEO. */
export declare function vendorOfRunType(runType: string): Vendor;
/** Writes one vendor_calls row (the credit charge, unless `billedTo` is 'convertlyft', 0314). Never throws for a database failure: one retry, then an UNMETERED log line. */
export declare function recordVendorCall(pool: VendorCallPool, call: VendorCall): Promise<void>;
