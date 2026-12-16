// Hand-written declarations for seo-room-actions.mjs (SEO room rebuild).
export declare const ROOM_PAID_ACTIONS: readonly string[];
/** CVL-446 #7b: the in-process preview flag (a Symbol.for key no JSON body can carry). */
export declare const DRY_RUN: unique symbol;
export declare function createRoomActions(ctx: unknown): Record<string, (ws: string, body: Record<string, unknown>) => Promise<unknown>>;
