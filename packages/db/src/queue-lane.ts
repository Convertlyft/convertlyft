/**
 * [removed when published: a note that named a real site or a private business detail]
 * the public crawl API and MCP, `background` for rival and page-type crawls; the owner's own crawls send none (the
 * crawler reads none as an owner's). Sent only while runtime flag seo_queue_lanes is on: the crawler before S16 refuses
 * a key it does not know.
 */
import type { PgDriver } from './driver';
import { isFlagOn } from './runtime-flags';

export type QueueLane = 'api' | 'background';
export const QUEUE_LANES_FLAG = 'seo_queue_lanes';

/** `{ lane }` for the crawl start's body while the flag is on, `{}` otherwise. */
export async function queueLaneBody<L extends QueueLane>(db: PgDriver, lane: L): Promise<{ lane?: L }> {
  return (await isFlagOn(db as never, QUEUE_LANES_FLAG)) ? { lane } : {};
}
