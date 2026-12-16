/**
 * THE CHECK PASS (spine PR4): runs ops-alerts-checks.ts's rules each alerter tick, after the
 * spine. State is the rules' own fires, as for the spine: a subject (`<rule>:<subject>`) is open
 * while its newest fire is not a recovery. A page opens with one message and recovers with one;
 * a digest writes the same fires as 'recorded' and the daily summary counts them.
 *
 * A rule whose read fails judges nothing this tick: it neither opens nor recovers. A rule with a cadence is tried
 * again after min(its cadence, FAILED_READ_RETRY_MINUTES), not on the next tick (CVL-843).
 */
import type { PgDriver } from './driver';
import { CHECK_RULES, SIGNAL_RULES, judgeSignals, type CheckHit, type CheckSeverity } from './ops-alerts-checks';
import { domainOf } from './ops-alerts';
import type { Delivery, OpsSender } from './ops-telegram';

const ADMIN_ALERTS_URL = 'https://admin.convertlyft.example/app/admin#/alerts';
const iso = (d: Date) => d.toISOString();
const minus = (d: Date, minutes: number) => new Date(d.getTime() - minutes * 60000);
const isoOf = (v: unknown) => new Date(v as string).toISOString();

/** One row of ops_alert_fires: what was decided and how it was delivered. */
export async function recordFire(
  db: PgDriver, now: Date, rule: string, kind: string, message: string, delivery: Delivery | 'recorded', dedupKey: string | null, incidentId: number | null,
) {
  await db.exec(
    `insert into ops_alert_fires (at, rule, kind, dedup_key, incident_id, message, delivery) values ($1, $2, $3, $4, $5, $6, $7)`,
    [iso(now), rule, kind, dedupKey, incidentId, message.slice(0, 4000), delivery],
  );
}

/** The names of every rule this pass owns (its fires are read back as its state). */
export const CHECK_RULE_IDS: readonly string[] = [...CHECK_RULES.map((r) => r.id), ...SIGNAL_RULES.map((r) => r.id)];

interface Judged {
  rule: string;
  name: string;
  severity: CheckSeverity;
  hits: CheckHit[];
}

/**
 * CVL-843: a rule with `everyMinutes` whose read failed is tried again after this long (or its own cadence, if
 * shorter), not on every tick: forms_guard's 7-day read timed out and was re-run every 5 minutes, 12 times an hour.
 */
export const FAILED_READ_RETRY_MINUTES = 15;

/**
 * Whether a rule with `everyMinutes` is due: its cursor (`check:<rule>`) is that old or absent, and its last failed
 * read (`retry:<rule>`) is at least min(everyMinutes, FAILED_READ_RETRY_MINUTES) old or absent.
 */
async function due(db: PgDriver, rule: string, everyMinutes: number | undefined, now: Date): Promise<boolean> {
  if (!everyMinutes) return true;
  const rows = await db.query<{ rule: string; cursor_at: string }>(
    'select rule, cursor_at from ops_alert_cursors where rule = any($1::text[])', [[`check:${rule}`, `retry:${rule}`]]);
  const age = (key: string) => {
    const row = rows.find((r) => r.rule === key);
    return row ? now.getTime() - Date.parse(isoOf(row.cursor_at)) : Infinity;
  };
  return age(`check:${rule}`) >= everyMinutes * 60000 && age(`retry:${rule}`) >= Math.min(everyMinutes, FAILED_READ_RETRY_MINUTES) * 60000;
}

/** `check:<rule>` moves only after a read succeeded; `retry:<rule>` marks a failed one (CVL-843). */
const advance = (db: PgDriver, key: string, now: Date) => db.exec(
  `insert into ops_alert_cursors (rule, cursor_at, updated_at) values ($1, $2, $2)
   on conflict (rule) do update set cursor_at = excluded.cursor_at, updated_at = excluded.updated_at`,
  [key, iso(now)],
);

/**
 * CVL-863 B4: read_refused pages only for a site whose rollup is ready (`read.refused.<room>.<id prefix>`); a site
 * still building refuses by design. A kept hit carries its site's domain for Telegram (B3).
 */
async function readyOnly(db: PgDriver, judged: ReturnType<typeof judgeSignals>): Promise<ReturnType<typeof judgeSignals>> {
  if (!judged.some((j) => j.rule.id === 'read_refused')) return judged;
  const ready = new Map((await db.query<{ id: string; site_url: string | null }>(
    `select w.id::text id, w.site_url from workspaces w join rollup_state r on r.workspace_id = w.id where r.status = 'ready'`,
  )).map((r) => [r.id.slice(0, 8).toLowerCase(), domainOf(r.site_url)]));
  return judged.flatMap((j) => {
    if (j.rule.id !== 'read_refused') return [j];
    const prefix = j.hit.subject.split('.').pop()!.toLowerCase();
    if (!ready.has(prefix)) return [];
    const domain = ready.get(prefix);
    return [domain ? { ...j, hit: { ...j.hit, names: { [prefix]: domain } } } : j];
  });
}

async function judgeAll(db: PgDriver, now: Date, errors: string[]): Promise<Judged[]> {
  const out: Judged[] = [];
  for (const rule of CHECK_RULES) {
    try {
      if (!(await due(db, rule.id, rule.everyMinutes, now))) continue;
      const hits = await rule.read(db, now);
      if (rule.everyMinutes) await advance(db, `check:${rule.id}`, now);
      out.push({ rule: rule.id, name: rule.name, severity: rule.severity, hits });
    } catch (error) {
      errors.push(`check_${rule.id}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      // The run stays failed (owner's call via Orch, CVL-843): only the retry waits.
      if (rule.everyMinutes) await advance(db, `retry:${rule.id}`, now).catch(() => undefined);
    }
  }
  try {
    const longest = Math.max(...SIGNAL_RULES.map((r) => r.windowMinutes));
    const rows = (await db.query<{ signal: string; fingerprint: string; first_seen: string; last_seen: string; count: number }>(
      `select last_context->>'signal' as signal, fingerprint, first_seen, last_seen, count::int as count
         from platform_errors where last_context ? 'signal' and last_seen > $1`,
      [iso(minus(now, longest))])).map((r) => ({
      signal: r.signal, fingerprint: r.fingerprint, firstSeen: isoOf(r.first_seen), lastSeen: isoOf(r.last_seen), count: Number(r.count),
    }));
    const snapshots = rows.length
      ? (await db.query<{ fingerprint: string; at: string; count: number }>(
        `select fingerprint, at, count::int as count from ops_alert_error_counts where fingerprint = any($1::text[]) and at <= $2`,
        [rows.map((r) => r.fingerprint), iso(now)])).map((s) => ({ fingerprint: s.fingerprint, at: isoOf(s.at), count: Number(s.count) }))
      : [];
    const judged = await readyOnly(db, judgeSignals(rows, snapshots, now));
    for (const rule of SIGNAL_RULES) {
      out.push({ rule: rule.id, name: rule.name, severity: 'page', hits: judged.filter((j) => j.rule.id === rule.id).map((j) => j.hit) });
    }
  } catch (error) {
    errors.push(`check_signals: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
  return out;
}

export async function checkRules(db: PgDriver, sender: OpsSender, now: Date, tally: Record<Delivery, number>, errors: string[]) {
  let fires: Array<{ dedup_key: string; kind: string; at: string }>;
  let quietly: Set<string>;
  try {
    // open/recover only: an 'event' row is a suppressed onset (below), never a state.
    fires = await db.query<{ dedup_key: string; kind: string; at: string }>(
      `select distinct on (dedup_key) dedup_key, kind, at from ops_alert_fires
        where rule = any($1::text[]) and kind in ('open', 'recover') and delivery <> 'failed' and at > $2 and at <= $3 order by dedup_key, at desc`,
      [CHECK_RULE_IDS, iso(minus(now, 7 * 1440)), iso(now)]);
    // Subjects whose onset inside a cooldown was already recorded after their last RECOVERED.
    quietly = new Set((await db.query<{ dedup_key: string }>(
      `select e.dedup_key from ops_alert_fires e
        where e.rule = any($1::text[]) and e.kind = 'event' and e.at > $2 and e.at <= $3
          and e.at > (select max(r.at) from ops_alert_fires r where r.dedup_key = e.dedup_key and r.kind = 'recover')
        group by e.dedup_key`,
      [CHECK_RULE_IDS, iso(minus(now, 7 * 1440)), iso(now)])).map((r) => r.dedup_key));
  } catch (error) {
    errors.push(`check_fires: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return;
  }
  const open = new Set(fires.filter((f) => f.kind !== 'recover').map((f) => f.dedup_key));
  // CVL-400: a rule with a cooldown does not re-open a subject it RECOVERED less than that long ago.
  const recovered = new Map(fires.filter((f) => f.kind === 'recover').map((f) => [f.dedup_key, Date.parse(isoOf(f.at))]));
  const cooling = (rule: string, key: string) => {
    const hours = SIGNAL_RULES.find((r) => r.id === rule)?.cooldownHours;
    const at = recovered.get(key);
    return hours !== undefined && at !== undefined && now.getTime() - at < hours * 3600000;
  };
  const emit = async (j: Judged, kind: 'open' | 'recover', key: string, text: string, names?: Record<string, string>) => {
    let d: Delivery | 'recorded' = 'recorded';
    if (j.severity === 'page') {
      d = await sender.send(text, { rule: j.rule, kind, dedupKey: key, group: key, incidentId: null, at: iso(now), names });
      tally[d] += 1;
    }
    try {
      await recordFire(db, now, j.rule, kind, text, d, key, null);
    } catch (error) {
      errors.push(`check_fire: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  };
  for (const j of await judgeAll(db, now, errors)) {
    const keys = new Set<string>();
    for (const hit of j.hits) {
      const key = `${j.rule}:${hit.subject}`.slice(0, 1000);
      keys.add(key);
      if (open.has(key)) continue;
      if (cooling(j.rule, key)) {
        // Silent, not lost: the onset is kept once (recorded, never sent) so the daily summary shows it.
        if (!quietly.has(key)) {
          try {
            await recordFire(db, now, j.rule, 'event', `SUPPRESSED (cooldown) · ${j.name}\n${hit.text}`, 'recorded', key, null);
          } catch (error) {
            errors.push(`check_fire: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
          }
        }
        continue;
      }
      await emit(j, 'open', key, `${j.severity === 'page' ? 'PAGE' : 'DIGEST'} · ${j.name}\n${hit.text}\n${ADMIN_ALERTS_URL}`, hit.names);
    }
    for (const key of open) {
      if (!key.startsWith(`${j.rule}:`) || keys.has(key)) continue;
      await emit(j, 'recover', key, `RECOVERED · ${j.name} · ${key.slice(j.rule.length + 1)}\nNo longer true.\n${ADMIN_ALERTS_URL}`);
    }
  }
}
