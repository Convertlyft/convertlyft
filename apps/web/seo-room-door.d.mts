// Hand-written declarations for seo-room-door.mjs (Agent Surface S11, D26).
import type { PgShapedPool } from './seo-research-door.mjs';

export declare function doorRoomActions(deps: {
  pool: PgShapedPool;
  env: Record<string, string | undefined>;
  /** CVL-461 S16/S8: the door's runtime flag reader (none reads every flag off). */
  isFlagOn?: (pool: unknown, name: string) => Promise<boolean>;
}): Record<string, (ws: string, body: Record<string, unknown>) => Promise<unknown>>;
