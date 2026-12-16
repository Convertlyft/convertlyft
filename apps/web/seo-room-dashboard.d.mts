// Hand-written declarations for seo-room-dashboard.mjs (SEO room rebuild).
type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };
type Out = Promise<Record<string, unknown>>;
export declare function readDashboard(db: Db, ws: string, p?: Record<string, unknown>, opts?: { isFlagOn?: (db: any, name: string) => Promise<boolean> }): Out;
export declare function readRankRoom(db: Db, ws: string, p?: Record<string, unknown>, opts?: { now?: Date | string }): Out;
export declare function readAgencyMatrix(db: Db, userId: string | null, p?: Record<string, unknown>, opts?: { onlyWorkspaceId?: string | null }): Out;
export declare function readRoom(db: Db, ws: string, p?: Record<string, unknown>, opts?: { isFlagOn?: (db: any, name: string) => Promise<boolean> }): Out;
export declare function bandOf(position: number | null): string;
