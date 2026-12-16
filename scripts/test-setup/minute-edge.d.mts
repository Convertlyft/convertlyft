/** Wait out the last `marginMs` of a UTC minute before a rate-limit burst (scripts/test-setup/minute-edge.mjs). */
export function clearOfMinuteEdge(marginMs?: number): Promise<void>;
