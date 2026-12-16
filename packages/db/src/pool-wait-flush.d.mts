// Hand-written declarations for pool-wait-flush.mjs (plain JS, bundled by staging; see its header).
import type { timeConnects } from './pool-wait.mjs';

export { timeConnects } from './pool-wait.mjs';
export declare const ROOM_BACKOFF_MS: number;
export declare function flushPoolWaits(connect: () => Promise<{ query: (sql: string, params: unknown[]) => Promise<unknown>; release: (e?: unknown) => void }>): Promise<void>;
export declare function timeAndWrite<P extends Parameters<typeof timeConnects>[0]>(pool: P, label: string): P;
