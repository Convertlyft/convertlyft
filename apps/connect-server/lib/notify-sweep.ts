/**
 * #7 NOTIFICATIONS — THE WATCH SWEEP'S ONE CALL (scripts/watch-sweep.ts; app touch-ups 2026-10-11).
 *
 * Rides the existing 5-minute sweep: no new fleet or cron entry. Once per pass, across every site,
 * in this order and each in its own try so one failing never costs the others:
 *
 *   (stuck briefs no longer move here: since 2026-10-15 the Vercel /api/seo-flow job moves them —
 *    seo-flow-cron.mjs — because their last stage is the paid model write and this sweep has no
 *    model key. A brief that settles there is announced on this sweep's next pass.)
 *   1. finished jobs become bell items (notify-jobs.ts);
 *   2. items go to email / Telegram where their person asked (notify-deliver.ts), through the same
 *      transports the error notifications use (`sweepNotifyDeps`);
 *   3. items older than 90 days are pruned.
 */
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { pruneNotifications } from '../../../packages/db/src/notifications.ts';
import type { EnvMap } from './config.ts';
import { sweepNotifyDeps, type ErrorNotifyDeps } from './error-notify.ts';
import { deliverNotifications } from './notify-deliver.ts';
import { collectFinishedJobs } from './notify-jobs.ts';

export interface NotifySweepResult {
  created: number;
  delivered: number;
  failed: number;
  pruned: number;
}

export async function sweepNotifications(
  db: PgDriver,
  env: EnvMap,
  seams: { deliver?: ErrorNotifyDeps } = {},
): Promise<NotifySweepResult> {
  const out: NotifySweepResult = { created: 0, delivered: 0, failed: 0, pruned: 0 };
  try {
    out.created = (await collectFinishedJobs(db)).created;
  } catch (error) {
    console.error('notify sweep: finished jobs failed:', (error as Error).message);
  }
  try {
    const sent = await deliverNotifications(db, seams.deliver ?? sweepNotifyDeps(db, env));
    out.delivered = sent.delivered;
    out.failed = sent.failed;
  } catch (error) {
    console.error('notify sweep: delivery failed:', (error as Error).message);
  }
  try {
    out.pruned = await pruneNotifications(db);
  } catch (error) {
    console.error('notify sweep: retention failed:', (error as Error).message);
  }
  return out;
}
