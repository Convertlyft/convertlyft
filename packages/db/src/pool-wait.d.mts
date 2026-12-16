// Hand-written declarations for pool-wait.mjs (plain JS so the stats service and staging can bundle it; see its header).

export declare const WAIT_EDGES_MS: readonly number[];
export declare const FLUSH_EVERY_MS: number;
export declare const KIND_KEY: string;
export declare const KIND_ALS_KEY: string;

interface PoolLike { connect: (...args: never[]) => unknown; waitingCount?: number; totalCount?: number; idleCount?: number; options?: { max?: number } }
interface PoolWaitCell { n: number; busy: number; max: number; b: number[] }

export declare function bucketOf(ms: number): number;
export declare function note(label: string, ms: number, error?: unknown, now?: number, kind?: string): void;
export declare function timeConnects<P extends PoolLike>(pool: P, label: string, opts?: { write?: (connect: () => Promise<unknown>) => Promise<void> }): P;
export declare function store(): { cells: Map<string, PoolWaitCell>; failed: number; lastFlush: number; inFlight: boolean };
export declare function resetPoolWaitsForTesting(now?: number): void;
export declare function poolWaitStoreForTesting(): { cells: Map<string, PoolWaitCell>; failed: number; lastFlush: number; inFlight: boolean };
