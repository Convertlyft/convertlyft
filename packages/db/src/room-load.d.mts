// Hand-written declarations for room-load.mjs (plain JS so the stats service and staging can bundle it; see its header).

export declare const ROOM_EDGES_MS: readonly number[];
export declare const ROOM_REFUSED: unique symbol;
export declare const ROOM_OUTCOMES: readonly string[];
export declare const ROOM_WINDOWS: readonly string[];
interface RoomLoadCell { n: number; max: number; b: number[] }
export declare const ROOM_CELLS_MAX: number;
export declare function roomStore(): { cells: Map<string, RoomLoadCell>; failed: number; dropped: number; pausedUntil?: number };
export declare function roomBucketOf(ms: number): number;
export declare function windowClass(from: string | null | undefined, to: string | null | undefined): string;
export declare function noteRoom(room: string, ws: string | null | undefined, win: string, outcome: string, ms: number, now?: number): void;
export declare function resetRoomLoadsForTesting(): void;
