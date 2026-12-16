// Hand-written declarations for room-speed.mjs (plain JS so it runs with node alone; see its header).
import type { RoomDayRow } from '../packages/db/src/room-speed-sql.mjs';

export declare function dayArg(argv: string[], now?: Date): string;
export declare function inlined(day: string): string;
export declare function report(day: string, rows: RoomDayRow[]): string;
