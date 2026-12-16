import type { PgDriver } from '../../driver';

export declare const LIMIT_MS: number;
export declare function lit(value: unknown): string;
export declare function ts(ms: number): string;
export declare function isUuid(value: unknown): boolean;
export declare function bounded<T = Record<string, unknown>>(driver: PgDriver, timeoutMs: number, sql: string, params: unknown[]): Promise<{ rows: T[]; ms: number }>;
export declare function boundDb(driver: PgDriver, workspaceId: string, timeoutMs: number): {
  query<T = Record<string, unknown>>(sql: string): Promise<{ rows: T[]; ms: number }>;
};
