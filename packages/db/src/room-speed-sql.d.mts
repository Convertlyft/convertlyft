// Hand-written declarations for room-speed-sql.mjs (plain JS so scripts/room-speed.mjs imports it too; see its header).

export declare const ROOM_SLOW_MS: number;
export declare const ROOM_SLOW_MIN_N: number;
export declare const ROOM_LINE_MAX: number;
export declare const ROOM_DAY_SQL: string;
export declare const ROOM_SLOW_SQL: string;
export declare const BIG_SITES_SQL: string;
export interface RoomDayRow { room: string; ws: string | null; big?: boolean; n: number; max_ms?: number; p50: string | null; p95: string | null; slow: boolean }
export declare function roomLines(rows: RoomDayRow[], max?: number): string[];
