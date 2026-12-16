import type { PgDriver } from './driver';
import { type DigestEmailOptions, type DigestEmailSummary, sendDigestEmails } from './digest-email-send';
import { zoneParts } from './workspace-timezone';
import { waitsForReview } from './monday-blocks';
import { MONDAY_REPORT_AT } from './email-prefs';

/**
 * CVL-388 S22 (owner Q15): the Monday report goes out at 07:30 on the SITE's clock
 * (workspaces.report_timezone), not 07:30 UTC. A tick every 15 minutes asks every site "is it
 * Monday morning here?" and sends the ones that are.
 *
 * The send window is [07:30, 12:00) site time, not one tick: a tick that fails is retried by the
 * next one, and digest_email_log (one row per person per edition per periodEnd) makes the second
 * tick a no-op for everyone already sent. periodEnd is the site's Sunday, so the key is the
 * site's week and never moves between ticks.
 *
 * The findings read the stored daily digests, which are UTC days computed at 06:00 UTC. A site
 * east of UTC reaches 07:30 before its Sunday is stored, so its findings end at the newest
 * stored day up to that Sunday — the same seven days every week, none skipped, none twice.
 */

export const MONDAY_REPORT_FROM = MONDAY_REPORT_AT;
export const MONDAY_REPORT_UNTIL = '12:00';

const dayBefore = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The site's Sunday when `asOf` is Monday morning at the site, else null. */
export function mondayReportDue(asOf: string, zone: string): string | null {
  const p = zoneParts(asOf, zone);
  if (p.weekday !== 1 || p.hhmm < MONDAY_REPORT_FROM || p.hhmm >= MONDAY_REPORT_UNTIL) return null;
  return dayBefore(p.date);
}

export async function sendMondayReports(
  db: PgDriver,
  opts: { asOf: string } & Pick<DigestEmailOptions, 'fetchImpl'>,
): Promise<{ due: number; summaries: DigestEmailSummary[]; mail: DigestEmailSummary }> {
  // ponytail: one read of every site per tick and the zone check in memory (a tick with no site due
  // costs this and nothing else; monday-report.test.ts). Fine at hundreds of sites; filter by UTC
  // offset in SQL if the table ever grows large.
  const sites = await db.query<{ id: string; report_timezone: string }>('select id, report_timezone from workspaces order by created_at asc');
  const summaries: DigestEmailSummary[] = [];
  let due = 0;
  for (const site of sites) {
    const sunday = mondayReportDue(opts.asOf, site.report_timezone ?? 'UTC');
    if (!sunday) continue;
    // CVL-519 G9: last week's review rides at the top; while it is still being made the report waits, until 09:30.
    if (await waitsForReview(db, site.id, sunday, zoneParts(opts.asOf, site.report_timezone ?? 'UTC').hhmm)) continue;
    due += 1;
    const [newest] = await db.query<{ day: string | null }>(
      `select to_char(max(digest_date), 'YYYY-MM-DD') as day from digests where workspace_id = $1 and digest_date <= $2::date`,
      [site.id, sunday],
    );
    summaries.push(
      await sendDigestEmails(db, {
        edition: 'weekly',
        asOf: opts.asOf,
        periodEnd: sunday,
        findingsEnd: newest?.day ?? sunday,
        workspaceIds: [site.id],
        runAlerts: false,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      }),
    );
  }
  return { due, summaries, mail: mergeSummaries(summaries, opts.asOf) };
}

/** One line for the cron's log and exit code: counts added, lists joined, the first refusal kept. */
function mergeSummaries(all: DigestEmailSummary[], asOf: string): DigestEmailSummary {
  const out = {
    edition: 'weekly', period_end: asOf.slice(0, 10), workspaces: 0, sent: 0, failed: 0, skipped_no_digest: 0,
    skipped_no_members: [], skipped_no_recipients: [], skipped_unmailable: [], skipped_nothing_new: [], skipped_already_sent: 0, errored: [],
    alerts_fired: 0, alerts_resolved: 0, alerts_unchecked: 0, refused: null,
  } as DigestEmailSummary;
  const o = out as unknown as Record<string, unknown>;
  for (const one of all) {
    for (const [key, value] of Object.entries(one)) {
      if (typeof value === 'number') o[key] = (o[key] as number) + value;
      else if (Array.isArray(value)) o[key] = [...(o[key] as unknown[]), ...value];
    }
    out.refused ??= one.refused;
  }
  return out;
}
