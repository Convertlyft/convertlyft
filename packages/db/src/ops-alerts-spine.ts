/**
 * THE SPINE RULES, as pure functions (PR1, owner-approved 2026-10-16). The registry entries and
 * the numbers live in ops-alerts.ts with every other rule; ops-alerter.ts reads the facts, sends
 * what this returns, and only then writes (the fire, the count snapshot).
 *
 * Why a separate pass: on 2026-10-16 01:28:55–02:04 UTC /api/ingest failed "cannot execute
 * INSERT in a read-only transaction", events fell to ~40% of normal for 20 minutes, and the
 * alerter's 01:30 and 01:35 runs left no marker (their writes were refused). One "NEW" message
 * went out at 01:40, with no route, no impact, no repeat and no recovery.
 *
 * STATE IS THE FIRES. A rule's subject is open when its newest delivered fire (dedup key
 * `<rule>:<subject>`) is not a recovery. Nothing else is kept, so a run whose writes are refused
 * pages again on the next tick rather than going quiet.
 *
 * WHAT A MESSAGE MAY CARRY (R21): counts, the class label (never the raw message), the route and
 * service names, fingerprints and workspace ids. Never a domain, an address or an IP.
 */
import {
  ADMIN_ALERTS_URL,
  DROP_MIN_PER_HOUR,
  DROP_SHARE,
  RATE_COOLDOWN_HOURS,
  RATE_MIN_GROWTH,
  RATE_WINDOW_MINUTES,
  RECENT_MINUTES,
  RULES,
  WRITE_PATH_REPAGE_DELTA,
  errorClass,
  errorSubject,
  listIds,
  type SpineRule,
} from './ops-alerts';
import { pagedSignal } from './ops-alerts-checks';

export const SPINE_RULES: readonly SpineRule[] = ['write_path_errors', 'error_rate', 'site_volume_drop'];

/** Ticks run every 5 minutes give or take a few seconds: a snapshot this much older still counts. */
export const SNAPSHOT_GRACE_MINUTES = 1;

export interface SpineError {
  fingerprint: string;
  service: string;
  type: string;
  message: string;
  method: string | null;
  route: string | null;
  firstSeen: string;
  lastSeen: string;
  count: number;
  /** last_context.level / .signal (server-errors.ts captureSignal); absent on ordinary errors. */
  level?: string | null;
  signal?: string | null;
}

export interface SpineFacts {
  now: Date;
  /** platform_errors seen in the last SNAPSHOT_KEEP_HOURS; null = could not read it. */
  errors: SpineError[] | null;
  /** ops_alert_error_counts inside the rate window (plus grace), any order. */
  snapshots: Array<{ fingerprint: string; at: string; count: number }>;
  /** The newest delivered spine fire per dedup key. */
  fires: Array<{ dedupKey: string; kind: string; at: string }>;
  /** Distinct visits per site per 5-minute bucket (events_v2, bot-filtered left out), k = 0 the newest, up to k = 14; null = could not read it. */
  buckets: Array<{ ws: string; k: number; n: number }> | null;
  /**
   * PR4: the same buckets 24 h earlier (k counted back from now - 24 h). A site whose trailing hour
   * then was under DROP_MIN_PER_HOUR has no history and is judged on the trailing mean alone, on
   * three ticks; absent or null = no history for anyone.
   */
  prior?: Array<{ ws: string; k: number; n: number }> | null;
}

export interface Page {
  rule: SpineRule;
  kind: 'open' | 'event' | 'recover';
  dedupKey: string;
  text: string;
}

const NAME = (id: SpineRule) => RULES.find((r) => r.id === id)!.name;
const tail = `\n${ADMIN_ALERTS_URL}`;

/** A site's reading at this tick (shift 0) or the one before (shift 1). */
/** PR4 (release coordinator, 2026-10-16): judged only when steady, i.e. events in at least this many of the trailing
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail] */
export const DROP_MIN_ACTIVE_BUCKETS = 10;

export function volumeAt(ns: readonly number[], shift: number) {
  const n = (k: number) => ns[k + shift] ?? 0;
  const latest = n(0) + n(1);
  let base = 0;
  for (let k = 2; k <= 13; k += 1) base += n(k);
  const mean = base / 6;
  let active = 0;
  for (let k = 2; k <= 13; k += 1) if (n(k) > 0) active += 1;
  const qualifies = base >= DROP_MIN_PER_HOUR && active >= DROP_MIN_ACTIVE_BUCKETS;
  return { latest, mean, qualifies, drop: qualifies && latest < DROP_SHARE * mean };
}

const pct = (latest: number, mean: number) => Math.round((latest / mean) * 100);

export function evaluateSpine(f: SpineFacts): Page[] {
  const now = f.now.getTime();
  const fire = new Map(f.fires.map((x) => [x.dedupKey, x]));
  const isOpen = (key: string) => { const x = fire.get(key); return Boolean(x && x.kind !== 'recover'); };
  const windowFrom = now - (RATE_WINDOW_MINUTES + SNAPSHOT_GRACE_MINUTES) * 60000;
  const snaps = (fp: string) => f.snapshots
    .filter((s) => s.fingerprint === fp && Date.parse(s.at) >= windowFrom && Date.parse(s.at) < now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  /** Hits inside the rate window: all of them if it was born inside it; null when unknown. */
  const growth = (e: SpineError): number | null => {
    if (Date.parse(e.firstSeen) >= windowFrom) return e.count;
    const s = snaps(e.fingerprint)[0];
    return s ? Math.max(0, e.count - s.count) : null;
  };
  /** Hits since the previous tick's snapshot; 0 when there is none. */
  const sincePrev = (e: SpineError) => { const s = snaps(e.fingerprint).at(-1); return s ? Math.max(0, e.count - s.count) : 0; };

  // Platform-wide visits, this tick: the impact line's "% of normal".
  const bySite = new Map<string, number[]>();
  for (const b of f.buckets ?? []) {
    const ns = bySite.get(b.ws) ?? [];
    ns[b.k] = (ns[b.k] ?? 0) + b.n;
    bySite.set(b.ws, ns);
  }
  const total: number[] = [];
  for (const ns of bySite.values()) ns.forEach((n, k) => { total[k] = (total[k] ?? 0) + (n ?? 0); });
  const platform = volumeAt(total, 0);
  const normal = f.buckets && platform.mean > 0
    ? `visits ${pct(platform.latest, platform.mean)}% of normal (last 10 min vs the trailing-60-min mean)`
    : 'visits: no baseline to compare with';
  const impact = (area: string, n: number | null) =>
    `Impact — ${area}: ${n === null ? 'an unknown number of' : n} error(s) in ${RATE_WINDOW_MINUTES} min / ${normal}.`;
  const area = (e: { route: string | null; service: string }) => (/ingest/.test(e.route ?? '') ? 'ingest' : e.route ?? e.service);

  const pages: Page[] = [];
  const errors = f.errors ?? [];
  const writePath = errors.filter((e) => errorClass(e.message) && (e.method === 'POST' || e.service.startsWith('job:')));

  // (a) write path: one subject per class + service + method + route.
  const groups = new Map<string, SpineError[]>();
  for (const e of writePath) {
    const key = `write_path_errors:${errorClass(e.message)}:${e.service}:${e.method ?? '-'}:${e.route ?? '-'}`.slice(0, 1000);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const [key, es] of groups) {
    const subject = errorSubject(es[0]!);
    const active = es.some((e) => now - Date.parse(e.lastSeen) < RECENT_MINUTES * 60000);
    const open = isOpen(key);
    if (open && !active) {
      pages.push({ rule: 'write_path_errors', kind: 'recover', dedupKey: key, text: `RECOVERED · ${NAME('write_path_errors')} · ${subject}\nNo new error for ${RECENT_MINUTES} min.${tail}` });
      continue;
    }
    if (!active) continue;
    const repeat = open && es.reduce((s, e) => s + sincePrev(e), 0) >= WRITE_PATH_REPAGE_DELTA;
    if (open && !repeat) continue;
    const gs = es.map(growth);
    const n = gs.some((g) => g === null) ? null : gs.reduce((s: number, g) => s + (g ?? 0), 0);
    const head = `PAGE · ${NAME('write_path_errors')}${repeat ? ' (still)' : ''}`;
    const count = n === null ? `${es.reduce((s, e) => s + e.count, 0)} error(s) in all` : `${n} error(s) in the last ${RATE_WINDOW_MINUTES} min`;
    pages.push({
      rule: 'write_path_errors', kind: repeat ? 'event' : 'open', dedupKey: key,
      text: `${head}\n${subject}: ${count}, ${es.length} fingerprint(s).\n${impact(area(es[0]!), n)}\nFingerprints: ${listIds(es.map((e) => e.fingerprint))}.${tail}`,
    });
  }

  // (b) a fingerprint's rate. Not a warning (digest only, PR4), nor a signal a check rule pages.
  // PR4: an incident — open, quiet while open, RECOVERED after RECENT_MINUTES without a hit. A
  // fire from before PR4 ('event') is history, not open. Re-opening waits out the 6 h cooldown.
  const rated = errors.filter((x) => x.level !== 'warning' && !pagedSignal(x.signal));
  const rateOpen = (key: string) => fire.get(key)?.kind === 'open';
  for (const [key] of [...fire.entries()].filter(([k]) => k.startsWith('error_rate:') && rateOpen(k))) {
    const e = rated.find((x) => `error_rate:${x.fingerprint}` === key);
    if (e && now - Date.parse(e.lastSeen) < RECENT_MINUTES * 60000) continue;
    const subject = e ? errorSubject(e) : key.slice('error_rate:'.length);
    pages.push({ rule: 'error_rate', kind: 'recover', dedupKey: key, text: `RECOVERED · ${NAME('error_rate')} · ${subject}\nNo new hit for ${RECENT_MINUTES} min.${tail}` });
  }
  for (const e of rated) {
    const g = growth(e);
    if (g === null || g < RATE_MIN_GROWTH) continue;
    const key = `error_rate:${e.fingerprint}`;
    const last = fire.get(key);
    if (rateOpen(key) || (last && now - Date.parse(last.at) < RATE_COOLDOWN_HOURS * 3600000)) continue;
    pages.push({
      rule: 'error_rate', kind: 'open', dedupKey: key,
      text: `PAGE · ${NAME('error_rate')}\n${errorSubject(e)}: +${g} in the last ${RATE_WINDOW_MINUTES} min (${e.count} in all). Fingerprint ${e.fingerprint}.\n${impact(area(e), g)}${tail}`,
    });
  }

  // (c) a busy site's volume. Unreadable events judge nothing, and recover nothing.
  // PR4 dual baseline (owner, 2026-10-16): under half the trailing-60-min mean AND under half the
  // same 10 min yesterday, two ticks in a row. Without yesterday (a quiet or new site) the trailing
  // mean alone must hold for three ticks. On the 10-15/16 data the trailing mean alone paged twice
  // outside the incident (2026-10-15 21:05 and 2026-10-16 01:00, ops-alerts.ts).
  if (f.buckets) {
    const writeErrors = writePath.map(growth).reduce((s: number, g) => s + (g ?? 0), 0);
    const priorBySite = new Map<string, number[]>();
    for (const b of f.prior ?? []) {
      const ns = priorBySite.get(b.ws) ?? [];
      ns[b.k] = (ns[b.k] ?? 0) + b.n;
      priorBySite.set(b.ws, ns);
    }
    for (const [ws, ns] of [...bySite.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const key = `site_volume_drop:${ws}`;
      const cur = volumeAt(ns, 0);
      const open = isOpen(key);
      const prior = priorBySite.get(ws) ?? [];
      const history = volumeAt(prior, 0).qualifies;
      const yesterday = (shift: number) => (prior[shift] ?? 0) + (prior[shift + 1] ?? 0);
      const under = (shift: number) => {
        const v = volumeAt(ns, shift);
        return v.drop && (!history || v.latest < DROP_SHARE * yesterday(shift));
      };
      const ticks = history ? 2 : 3;
      if (open && cur.qualifies && !cur.drop) {
        pages.push({ rule: 'site_volume_drop', kind: 'recover', dedupKey: key, text: `RECOVERED · ${NAME('site_volume_drop')} · ${ws}
Last 10 min: ${cur.latest} visits (per 5 min, summed), ${pct(cur.latest, cur.mean)}% of its trailing-60-min mean.${tail}` });
      } else if (!open && Array.from({ length: ticks }, (_, k) => k).every(under)) {
        const versus = history
          ? `; ${pct(cur.latest, yesterday(0))}% of the same 10 min yesterday (${yesterday(0)}); two ticks in a row under ${DROP_SHARE * 100}% of both`
          : `; no busy hour yesterday to compare, so three ticks in a row under ${DROP_SHARE * 100}%`;
        pages.push({
          rule: 'site_volume_drop', kind: 'open', dedupKey: key,
          text: `PAGE · ${NAME('site_volume_drop')}
Site ${ws}: ${cur.latest} visits in the last 10 min (per 5 min, summed), ${pct(cur.latest, cur.mean)}% of its trailing-60-min mean (${Math.round(cur.mean)} per 10 min)${versus}.
${impact('ingest', writeErrors)}${tail}`,
        });
      }
    }
  }
  return pages;
}
