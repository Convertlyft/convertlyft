/**
 * COST OF ACTIONS — THE TWO ALARMS (SEO marginal gains S2c; owner ruling 2026-10-15, grill Q15).
 *
 * Run once per ops-alerter pass (ops-alerter.ts), each at most once per UTC day:
 *
 *   action_cost_over_label  the dearest 1 in 10 briefs of the last 24 hours cost more credits than
 *                           the "Up to N credits" the owner is shown before pressing — the label
 *                           is lying. Needs at least MIN_ACTIONS briefs.
 *   absorbed_cost_high      we paid more than ABSORBED_DAILY_USD in the last 24 hours for work
 *                           nobody was charged for (billed_to 'convertlyft': background checks),
 *                           Jev calibration left out: it has its own line (CVL-938).
 *   jev_calibration_cost_high  Jev calibration (insight-weekly, Mondays) cost more than JEV_RUN_USD
 *                           in the last 24 hours (owner Q-208 A, 16 Nov: one run is about $1.30).
 *   jev_calibration_off_day    Jev calibration ran on a UTC day other than Monday.
 *
 * Read from vendor_calls rows tied to an action (0330). A failure is the caller's to record.
 */
import type { PgDriver } from './driver';
import type { Delivery, OpsSender } from './ops-telegram';

/** The brief's "Up to N credits" (packages/tools seo-room-tool-specs SEO_CHAIN_MAX_CREDITS.perBrief; a test pins them equal). */
export const PLAN_LABEL_CREDITS = 330;
export const MIN_ACTIONS = 5;
export const ABSORBED_DAILY_USD = 2;
/** CVL-938: one Jev calibration run's bar. A run is the last 24 hours' spend: it runs once a week. */
export const JEV_RUN_USD = 3;
const JEV = 'jev-calibration';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CREDITS_PER_USD = 3000;

export interface CostAlertFire {
  rule: 'action_cost_over_label' | 'absorbed_cost_high' | 'jev_calibration_cost_high' | 'jev_calibration_off_day';
  text: string;
  delivery: Delivery;
  key: string;
}

export async function costAlerts(db: PgDriver, sender: OpsSender, now: Date): Promise<CostAlertFire[]> {
  const day = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const fired: CostAlertFire[] = [];
  // CVL-938 review F1: a Jev rule keys by its run's UTC day, so a run seen twice in the rolling 24 hours pages once.
  const once = async (rule: CostAlertFire['rule'], text: string, keyDay = day) => {
    const key = `${rule}:${keyDay}`;
    if ((await db.query('select 1 from ops_alert_fires where dedup_key = $1 limit 1', [key])).length) return;
    fired.push({ rule, text, key, delivery: await sender.send(text, { rule, kind: 'event', dedupKey: key, group: null, incidentId: null, at: now.toISOString() }) });
  };

  const [plan] = await db.query<{ n: number; p90: number | null }>(
    `select count(*)::int as n, percentile_cont(0.9) within group (order by usd) as p90
       from (select sum(cost_usd) as usd from vendor_calls
              where action_kind = 'plan' and action_id is not null and created_at > $1 and created_at <= $2
              group by action_id) a`, [since, now.toISOString()]);
  if (plan && plan.n >= MIN_ACTIONS && plan.p90 !== null) {
    const p90Credits = Math.ceil(Number(plan.p90) * CREDITS_PER_USD);
    if (p90Credits > PLAN_LABEL_CREDITS) {
      await once('action_cost_over_label',
        `Cost of actions: 1 in 10 briefs in the last 24 hours cost over ${p90Credits} credits, above the "Up to ${PLAN_LABEL_CREDITS} credits" owners are shown (${plan.n} briefs).`);
    }
  }

  const [absorbed] = await db.query<{ usd: number | null }>(
    `select sum(cost_usd) as usd from vendor_calls
      where billed_to = 'convertlyft' and feature is distinct from $3 and created_at > $1 and created_at <= $2`,
    [since, now.toISOString(), JEV]);
  const usd = Number(absorbed?.usd ?? 0);
  if (usd > ABSORBED_DAILY_USD) {
    await once('absorbed_cost_high',
      `Cost of actions: we absorbed $${usd.toFixed(2)} of background work in the last 24 hours (over $${ABSORBED_DAILY_USD}).`);
  }

  // CVL-938: Jev calibration's own line.
  const days = await db.query<{ day: string; usd: number }>(
    `select to_char((created_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, sum(cost_usd) as usd from vendor_calls
      where feature = $3 and created_at > $1 and created_at <= $2 group by 1 order by 1`,
    [since, now.toISOString(), JEV]);
  const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const jevUsd = days.reduce((t, d) => t + Number(d.usd ?? 0), 0);
  if (jevUsd > JEV_RUN_USD) {
    await once('jev_calibration_cost_high',
      `Jev calibration cost $${jevUsd.toFixed(2)} in the last 24 hours (over $${JEV_RUN_USD} for one run).`, days[days.length - 1]!.day);
  }
  const offDay = days.find((d) => dow(d.day) !== 1);
  if (offDay) {
    await once('jev_calibration_off_day',
      `Jev calibration ran on ${DAYS[dow(offDay.day)]} (it runs on Mondays only): $${jevUsd.toFixed(2)} in the last 24 hours.`, offDay.day);
  }
  return fired;
}
