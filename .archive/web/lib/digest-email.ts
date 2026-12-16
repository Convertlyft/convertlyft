import {
  NO_RECIPIENT,
  digestMemberCount,
  digestRecipients,
  digestsInRange,
  isUnmailableAddress,
  logDelivery,
  alreadyDelivered,
  previousUtcDay,
  type DigestEdition,
  type DigestDaySeries,
  type DigestFinding,
  type DigestTopPage,
  type DigestWatched,
  type PgDriver,
  type StoredDigest,
} from '@convertlyft/db';
import {
  EMAIL_NEXT_STEP_LABEL,
  EMAIL_OPEN_LABEL,
  EMAIL_UNSUBSCRIBE_LABEL,
  dailyIntro,
  dailySubject,
  emailFooter,
  renderFinding,
  EMAIL_TOP_PAGES_HEADERS,
  quietEmailSummary,
  seriesCaption,
  topPageLine,
  topPagesCaption,
  watchedTiles,
  weeklyRepeat,
  weeklySubject,
  weeklySummary,
  type DigestTile,
  type FindingTone,
} from './digest-copy';
import { getEmailProvider } from './email-provider';
import { signUnsubscribeToken } from './unsubscribe-token';

/**
 * CVL-76 / T1 — the Insight digest, delivered.
 *
 * THE SAME BRIEFING, NOT A SECOND ONE. Every sentence here comes from
 * lib/digest-copy: the findings through `renderFinding`, the quiet day through
 * `quietEmailSummary`, the wrapper through that module's email block. (The
 * panel keeps `quietSummary`, which names the numbers, because on that screen
 * they appear nowhere else; in an inbox they are already in the tiles above.)
 * This file
 * owns layout and delivery and composes no claim of its own — a second copy
 * vocabulary is how the email and the panel end up telling one customer two
 * different stories about the same day.
 *
 * NO NEW DETECTION. The daily edition reads the digests row the job already
 * stored; the weekly edition reads the same rows for seven days. Nothing here
 * looks at an event.
 *
 * SENDING IS DOWNSTREAM OF COMPUTING, on purpose. `runDigestJob` has finished
 * and committed before a single message is rendered, so a provider outage can
 * only ever cost the morning's mail — never the briefing itself, and never a
 * half-written digests row. Failures are caught per recipient, written to
 * digest_email_log, and reported in the summary.
 */

export interface DigestEmailSummary {
  edition: DigestEdition;
  /** The last UTC day the edition covers. */
  period_end: string;
  /** Workspaces that had something to send. */
  workspaces: number;
  sent: number;
  failed: number;
  /** Skipped with nothing wrong: no digest row for the period, or nobody
   *  subscribed, or this exact edition already reached them. */
  skipped_no_digest: number;
  /**
   * CVL-296 — the two ways a computed briefing reaches nobody, BY WORKSPACE ID
   * rather than as one number, because they need different people. No members
   * at all is an onboarding gap that is ours; members who have all
   * unsubscribed is the customer's own choice and the product behaving. Both
   * also leave a row in `digest_email_log`, so the answer outlives the process
   * [removed when published: a note that named a real site or a private business detail]
   * summary said `sent: 5, failed: 0`.
   */
  skipped_no_members: string[];
  skipped_no_recipients: string[];
  /**
   * CVL-297 — the THIRD way a briefing reaches nobody, and the only one where
   * the send would have been accepted. Every recipient this workspace has is in
   * a domain that cannot exist in the public DNS, so the provider would have
   * taken the request and the row would have said `sent`. Kept apart from the
   * two above because it needs a different person again: this one is a fixture
   * account in the estate, not an onboarding gap and not a customer's choice.
   */
  skipped_unmailable: string[];
  skipped_already_sent: number;
  /** Workspaces whose send threw, by id — one bad tenant never costs the rest
   *  of the estate its mail (same rule as the digest job itself). */
  errored: string[];
}

export interface DigestEmailOptions {
  edition: DigestEdition;
  /** The instant the send ran. */
  asOf: string;
  /** Last UTC day covered; defaults to the day before `asOf`, which is the
   *  last COMPLETE day at the morning appointment. */
  periodEnd?: string;
}

/** Days the weekly rollup looks back over, ENDING ON `period_end`. */
export const WEEKLY_EDITION_DAYS = 7;

/** Where the deep links point. A relative href is unclickable in an inbox. */
function appOrigin(): string {
  return (process.env.CONVERTLYFT_APP_URL || 'https://convertlyft.example').replace(/\/$/, '');
}

// --- shaping ----------------------------------------------------------------

/** One rendered line of the email: the finding's own sentence, its next step,
 *  the numbers behind it, its one link, and — weekly only — how often it came
 *  back. */
export interface EmailRow {
  headline: string;
  /** The finding's semantic tone — the panel's dot, carried into the inbox. */
  tone: FindingTone;
  next_step: string;
  /**
   * The supporting numbers, printed rather than parked.
   *
   * The panel puts these behind the row's disclosure (PRD A4d) — an inbox has
   * no disclosure, so the composition rule's "behind the row" can only be read
   * here as "under it". Dropping them is not moving them: the conversion row
   * would then arrive without "stage order is not enforced, so this is a
   * ratio, not a path" and without the sample floor, which is exactly the
   * reader who cannot click through to find either.
   */
  detail: string[];
  link: { label: string; href: string };
  repeat: string | null;
}

/**
 * What makes two findings on two days "the same finding".
 *
 * Identity, never similarity: the stage pair, the issue's own fingerprint, the
 * path AND metric together, the path. A vitals regression on /checkout's LCP
 * and one on its INP are two different things to fix and must never collapse
 * into one row claiming it was seen twice.
 */
function findingKey(finding: DigestFinding): string {
  switch (finding.type) {
    case 'leak':
    case 'lift':
      return `${finding.type}|${finding.from_stage_key}>${finding.to_stage_key}`;
    case 'new_issue':
      return `new_issue|${finding.fingerprint}`;
    case 'vitals_regression':
      return `vitals_regression|${finding.path}|${finding.metric}`;
    case 'dead_page':
      return `dead_page|${finding.path}`;
    case 'channel_reauth':
      return `channel_reauth|${finding.provider}`;
  }
}

/** The fixed morning order, kept at week scale so the mail reads the same
 *  shape every Monday (see digest-detectors: leaks, errors, speed, dead
 *  pages, lifts). */
const TYPE_ORDER: Record<DigestFinding['type'], number> = {
  leak: 0,
  new_issue: 1,
  channel_reauth: 2,
  vitals_regression: 3,
  dead_page: 4,
  lift: 5,
};

interface WeeklyGroup {
  finding: DigestFinding;
  /** The day the rendered sentence belongs to — the most recent one. */
  date: string;
  days: number;
}

/**
 * The week's findings, one row each.
 *
 * A leak that ran for four days is ONE row that says so, rendered from the
 * most recent day's numbers, not four rows repeating themselves. `days` is a
 * count of distinct days the finding appeared in a stored digest — measured,
 * like everything else in the mail.
 */
export function groupWeeklyFindings(digests: StoredDigest[]): WeeklyGroup[] {
  const groups = new Map<string, WeeklyGroup>();
  for (const digest of digests) {
    for (const finding of digest.findings) {
      const key = findingKey(finding);
      const existing = groups.get(key);
      // Rows arrive oldest first, so every later day legitimately replaces the
      // rendered one: the sentence describes the newest state of the finding.
      if (existing) {
        existing.finding = finding;
        existing.date = digest.digest_date;
        existing.days += 1;
      } else {
        groups.set(key, { finding, date: digest.digest_date, days: 1 });
      }
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      TYPE_ORDER[a.finding.type] - TYPE_ORDER[b.finding.type] ||
      b.days - a.days ||
      b.date.localeCompare(a.date) ||
      findingKey(a.finding).localeCompare(findingKey(b.finding)),
  );
}

function toRow(finding: DigestFinding, date: string, repeat: string | null): EmailRow {
  const rendered = renderFinding(finding, date);
  return {
    headline: rendered.headline,
    tone: rendered.tone,
    next_step: rendered.next_step,
    detail: rendered.detail,
    link: { label: rendered.action.label, href: `${appOrigin()}${rendered.action.href}` },
    repeat,
  };
}

export interface RenderedEmail {
  subject: string;
  intro: string;
  rows: EmailRow[];
  /** Present only when there is nothing to list — never an empty body. */
  quiet: string | null;
  text: string;
  html: string;
}

// --- rendering --------------------------------------------------------------

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function textBody(
  email: Omit<RenderedEmail, 'text' | 'html'>,
  footer: string,
  unsubscribeUrl: string,
  watchedLines: string[],
): string {
  const lines = [email.intro, ''];
  if (watchedLines.length > 0) lines.push(...watchedLines, '');
  if (email.quiet !== null) {
    lines.push(email.quiet, '');
  }
  email.rows.forEach((row, i) => {
    lines.push(`${i + 1}. ${row.headline}`);
    lines.push(`   ${EMAIL_NEXT_STEP_LABEL} ${row.next_step}`);
    for (const line of row.detail) lines.push(`   ${line}`);
    if (row.repeat) lines.push(`   ${row.repeat}`);
    lines.push(`   ${row.link.label}: ${row.link.href}`);
    lines.push('');
  });
  lines.push(`${EMAIL_OPEN_LABEL}: ${appOrigin()}/app`);
  lines.push('');
  lines.push(footer);
  lines.push(`${EMAIL_UNSUBSCRIBE_LABEL}: ${unsubscribeUrl}`);
  return lines.join('\n');
}

/**
 * The finding's semantic dot, exactly the tone the dashboard's rows wear.
 * Hardcoded hexes from BRAND.md §Color, because an inbox honours no
 * stylesheet: leak is the amber TEXT/DOT role #e8a33d (never the large-fill
 * value), broken is red, lift is the brand green — all in their dark roles.
 */
const TONE_DOT: Record<FindingTone, string> = {
  leak: '#e8a33d',
  broken: '#f2837c',
  lift: '#35b287',
};

/** The brand lockup (docs/BRAND.md §Mark): the c-lift mark exactly as
 *  public/logo.svg draws it, plus the lowercase wordmark, inline-styled. */
const LOCKUP =
  `<div style="max-width:560px;margin:0 auto 10px">` +
  `<svg width="22" height="22" viewBox="0 0 24 24" style="vertical-align:middle">` +
  `<path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" fill="none" stroke="#e8edf2" stroke-width="4" stroke-linecap="round"/>` +
  `<path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" fill="none" stroke="#35b287" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` +
  `</svg>` +
  `<span style="font-size:17px;font-weight:700;letter-spacing:-.01em;color:#e8edf2;vertical-align:middle;padding-left:8px">convertlyft</span>` +
  `</div>`;

/** Inline styles only, in the brand's own values (docs/BRAND.md §Color —
 *  paper #0d1520, card #16202c, ink #e8edf2, line #2a3644, muted #97a3b0, and
 *  the dot hexes above): no email client honours a stylesheet, and none of
 *  them may be asked to.
 *
 *  Dark, like every other surface (owner decision 2026-08-14: there is no
 *  light palette). The inbox's lack of theme tokens is why these values are
 *  hardcoded; it was never a reason for them to be the light ones. */
function htmlBody(
  email: Omit<RenderedEmail, 'text' | 'html'>,
  footer: string,
  unsubscribeUrl: string,
  watchedBlock: string,
): string {
  const muted = 'color:#97a3b0;font-size:13px;line-height:1.6;margin:4px 0 0';
  const parts = [
    `<div style="font-family:Dubai,system-ui,-apple-system,Segoe UI,sans-serif;color:#e8edf2;background:#0d1520;padding:24px">`,
    LOCKUP,
    `<div style="max-width:560px;margin:0 auto;background:#16202c;border:1px solid #2a3644;border-radius:12px;padding:22px 24px">`,
    `<p style="font-size:15px;line-height:1.5;margin:0 0 14px">${esc(email.intro)}</p>`,
    // The numbers come BEFORE the findings, like every report worth reading:
    // "what happened yesterday" is the question, the findings are the answer.
    watchedBlock,
  ];
  if (email.quiet !== null) {
    parts.push(`<p style="font-size:15px;line-height:1.5;margin:0 0 14px">${esc(email.quiet)}</p>`);
  }
  for (const row of email.rows) {
    parts.push(
      `<div style="border-top:1px solid #2a3644;padding:14px 0 2px">`,
      `<p style="font-size:15px;line-height:1.5;margin:0">` +
        `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${TONE_DOT[row.tone]};margin-right:8px"></span>` +
        `${esc(row.headline)}</p>`,
      `<p style="${muted}">${esc(EMAIL_NEXT_STEP_LABEL)} ${esc(row.next_step)}</p>`,
      ...row.detail.map((line) => `<p style="${muted}">${esc(line)}</p>`),
      row.repeat ? `<p style="${muted}">${esc(row.repeat)}</p>` : '',
      `<p style="margin:8px 0 0"><a href="${esc(row.link.href)}" style="color:#35b287;font-size:13px;font-weight:500">${esc(row.link.label)}</a></p>`,
      `</div>`,
    );
  }
  parts.push(
    `<p style="margin:20px 0 0"><a href="${esc(`${appOrigin()}/app`)}" style="color:#35b287;font-size:13px;font-weight:500">${esc(EMAIL_OPEN_LABEL)}</a></p>`,
    `</div>`,
    `<p style="max-width:560px;margin:14px auto 0;color:#97a3b0;font-size:12px;line-height:1.6">`,
    `${esc(footer)} <a href="${esc(unsubscribeUrl)}" style="color:#97a3b0">${esc(EMAIL_UNSUBSCRIBE_LABEL)}</a>.`,
    `</p>`,
    `</div>`,
  );
  return parts.join('');
}


/**
 * The numbers block: three tiles, a seven-day chart, the day's busiest pages.
 *
 * WHY THIS EXISTS. The briefing stored `visits`, `pageviews`, `pages`,
 * `new_issues` and `transitions_checked` every night and printed exactly one
 * of them inside a sentence. A quiet morning was three lines and 1.4 KB of
 * HTML — a customer's whole daily email. Nothing here is a new measurement;
 * it is the row we already had, shown.
 *
 * EVERY BLOCK OMITS ITSELF WHEN THE DATA IS ABSENT. A digest computed before
 * the series existed renders tiles with no deltas, no chart and no table
 * rather than a flat line at zero — see DigestWatched. Absent is not zero, and
 * an email is the one surface where a wrong number cannot be corrected later.
 */
function tilesHtml(tiles: DigestTile[]): string {
  const cells = tiles
    .map(
      (tile) =>
        `<td width="33%" valign="top" style="padding:0 8px 0 0">` +
        `<p style="margin:0;color:#97a3b0;font-size:12px;letter-spacing:.02em">${esc(tile.label)}</p>` +
        `<p style="margin:2px 0 0;font-size:26px;font-weight:700;line-height:1.15;color:#e8edf2">${esc(tile.value)}</p>` +
        (tile.delta ? `<p style="margin:2px 0 0;color:#97a3b0;font-size:12px;line-height:1.4">${esc(tile.delta)}</p>` : '') +
        `</td>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr>${cells}</tr></table>`;
}

/**
 * The seven-day chart, drawn as table cells with a background colour.
 *
 * No image and no stylesheet: the same technique Sentry's own weekly uses
 * (`<td height="55" bgcolor>`), because an inline SVG is stripped by Outlook
 * and a hosted PNG is blocked by every client that blocks remote images —
 * which is the same client that would then show a blank rectangle where the
 * chart was.
 *
 * Heights are scaled to the tallest bar, and a day with traffic never rounds
 * to nothing: a 1px floor keeps "a quiet Tuesday" visually distinct from "no
 * Tuesday at all", which is the one comparison the chart exists to make.
 */
const CHART_MAX_PX = 44;

function sparklineHtml(series: DigestDaySeries[], caption: string | null): string {
  const peak = Math.max(...series.map((d) => d.visits), 0);
  const bars = series
    .map((day) => {
      const height = peak === 0 ? 0 : Math.max(1, Math.round((day.visits / peak) * CHART_MAX_PX));
      return (
        `<td valign="bottom" align="center" style="padding:0 3px">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" width="100%">` +
        `<tr><td height="${CHART_MAX_PX - height}" style="line-height:0;font-size:0">&nbsp;</td></tr>` +
        `<tr><td height="${height}" bgcolor="#35b287" style="line-height:0;font-size:0;border-radius:2px">&nbsp;</td></tr>` +
        `</table>` +
        `<p style="margin:5px 0 0;color:#97a3b0;font-size:11px;line-height:1">${esc(String(day.visits))}</p>` +
        `</td>`
      );
    })
    .join('');
  return (
    (caption ? `<p style="margin:0 0 6px;color:#97a3b0;font-size:12px">${esc(caption)}</p>` : '') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr>${bars}</tr></table>`
  );
}

function topPagesHtml(pages: DigestTopPage[], caption: string | null): string {
  const head = EMAIL_TOP_PAGES_HEADERS.map(
    (h, i) =>
      `<td align="${i === 0 ? 'left' : 'right'}" style="padding:0 0 6px;color:#97a3b0;font-size:12px">${esc(h)}</td>`,
  ).join('');
  const rows = pages
    .map(
      (page) =>
        `<tr>` +
        `<td style="padding:5px 0;border-top:1px solid #2a3644;font-size:13px;color:#e8edf2;word-break:break-all">${esc(page.path)}</td>` +
        `<td align="right" style="padding:5px 0 5px 10px;border-top:1px solid #2a3644;font-size:13px;color:#e8edf2">${esc(String(page.pageviews))}</td>` +
        `<td align="right" style="padding:5px 0 5px 10px;border-top:1px solid #2a3644;font-size:13px;color:#97a3b0">${esc(String(page.visits))}</td>` +
        `</tr>`,
    )
    .join('');
  return (
    (caption ? `<p style="margin:0 0 4px;color:#97a3b0;font-size:12px">${esc(caption)}</p>` : '') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 4px"><tr>${head}</tr>${rows}</table>`
  );
}

/** Tiles always; chart and table only when the stored row actually carries them. */
function watchedHtml(watched: DigestWatched, date: string): string {
  const parts = [tilesHtml(watchedTiles(watched))];
  if (watched.series && watched.series.length > 0) {
    parts.push(sparklineHtml(watched.series, seriesCaption(watched.series)));
  }
  if (watched.top_pages && watched.top_pages.length > 0) {
    parts.push(topPagesHtml(watched.top_pages, topPagesCaption(watched.top_pages, date)));
  }
  return parts.join('');
}

/** The same block in text, for the client that will not render HTML. */
function watchedText(watched: DigestWatched, date: string): string[] {
  const lines = watchedTiles(watched).map((t) => `${t.label}: ${t.value}${t.delta ? ` (${t.delta})` : ''}`);
  if (watched.series && watched.series.length > 0) {
    const caption = seriesCaption(watched.series);
    if (caption) lines.push('', caption);
    lines.push(watched.series.map((d) => `${d.date.slice(5)} ${d.visits}`).join('  '));
  }
  if (watched.top_pages && watched.top_pages.length > 0) {
    const caption = topPagesCaption(watched.top_pages, date);
    if (caption) lines.push('', caption);
    for (const page of watched.top_pages) lines.push(`  ${topPageLine(page)}`);
  }
  return lines;
}

export function renderDailyEmail(
  digest: StoredDigest,
  workspaceName: string,
  unsubscribeUrl: string,
): RenderedEmail {
  const rows = digest.findings.map((finding) => toRow(finding, digest.digest_date, null));
  const head = {
    subject: dailySubject(rows.length, digest.digest_date),
    intro: dailyIntro(digest.digest_date),
    rows,
    quiet: rows.length > 0 ? null : quietEmailSummary(digest.watched, digest.digest_date),
  };
  const footer = emailFooter(workspaceName);
  return {
    ...head,
    text: textBody(head, footer, unsubscribeUrl, watchedText(digest.watched, digest.digest_date)),
    html: htmlBody(head, footer, unsubscribeUrl, watchedHtml(digest.watched, digest.digest_date)),
  };
}

export function renderWeeklyEmail(
  digests: StoredDigest[],
  workspaceName: string,
  unsubscribeUrl: string,
): RenderedEmail {
  const groups = groupWeeklyFindings(digests);
  const daysRead = digests.length;
  const rows = groups.map((group) =>
    toRow(group.finding, group.date, weeklyRepeat(group.days, daysRead)),
  );
  const first = digests[0]!;
  const last = digests[digests.length - 1]!;
  const summary = weeklySummary({
    daysRead,
    findings: groups.length,
    daysWithFindings: digests.filter((d) => d.findings.length > 0).length,
    from: first.digest_date,
    to: last.digest_date,
  });
  const head = {
    subject: weeklySubject(last.digest_date),
    intro: summary,
    rows,
    quiet: null,
  };
  const footer = emailFooter(workspaceName);
  // The weekly gets the CHART and nothing else from the watched block. Its
  // seven bars already are the week, read from the last day's series. Tiles
  // are day-scoped and the day's totals cannot be summed across the week — a
  // visit that crossed midnight is in two of them — so a "week total" tile
  // would be a number nobody asked for and nobody could reconcile.
  const series = last.watched.series;
  const chart = series && series.length > 0 ? sparklineHtml(series, seriesCaption(series)) : '';
  const chartLines =
    series && series.length > 0
      ? [seriesCaption(series) ?? '', series.map((d) => `${d.date.slice(5)} ${d.visits}`).join('  ')]
      : [];
  return {
    ...head,
    text: textBody(head, footer, unsubscribeUrl, chartLines),
    html: htmlBody(head, footer, unsubscribeUrl, chart),
  };
}

// --- delivery ---------------------------------------------------------------

/** The first UTC day of a `days`-long window ending ON `end`. */
function windowStart(end: string, days: number): string {
  return new Date(Date.parse(`${end}T00:00:00.000Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export async function sendDigestEmails(
  db: PgDriver,
  opts: DigestEmailOptions,
): Promise<DigestEmailSummary> {
  const periodEnd = opts.periodEnd ?? previousUtcDay(opts.asOf);
  const from = opts.edition === 'weekly' ? windowStart(periodEnd, WEEKLY_EDITION_DAYS) : periodEnd;
  const origin = appOrigin();
  const provider = getEmailProvider();

  const summary: DigestEmailSummary = {
    edition: opts.edition,
    period_end: periodEnd,
    workspaces: 0,
    sent: 0,
    failed: 0,
    skipped_no_digest: 0,
    skipped_no_members: [],
    skipped_no_recipients: [],
    skipped_unmailable: [],
    skipped_already_sent: 0,
    errored: [],
  };

  const workspaces = await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM workspaces ORDER BY created_at ASC, ctid ASC',
  );

  for (const workspace of workspaces) {
    try {
      const digests = await digestsInRange(db, workspace.id, from, periodEnd);
      // No briefing for the period means no mail. A workspace whose job has
      // never run must not receive an empty envelope promising a digest.
      if (digests.length === 0) {
        summary.skipped_no_digest += 1;
        continue;
      }
      const subscribed = await digestRecipients(db, workspace.id);
      // CVL-297 — an address in a reserved domain cannot receive mail, and the
      // provider would accept the request anyway, so the row would say `sent`.
      // Filtered HERE, before the emptiness check, so the three absences fall
      // out of one branch rather than becoming a fourth code path: a workspace
      // is only skipped whole when NOBODY on it can be reached, and a mixed
      // workspace still mails the members who can.
      const recipients = subscribed.filter((r) => !isUnmailableAddress(r.email));
      if (recipients.length === 0) {
        // CVL-296 — WHICH absence this is, and a durable row saying so. A
        // counter that dies with the process is why `sent: 5, failed: 0` read
        // [removed when published: a note that named a real site or a private business detail]
        // sixth is the one with the traffic.
        const status =
          subscribed.length > 0
            ? 'skipped_unmailable'
            : (await digestMemberCount(db, workspace.id)) === 0
              ? 'skipped_no_members'
              : 'skipped_no_recipients';
        summary[status].push(workspace.id);
        await logDelivery(db, {
          workspaceId: workspace.id,
          edition: opts.edition,
          periodEnd,
          recipient: NO_RECIPIENT,
          status,
          error: null,
          attemptedAt: opts.asOf,
        });
        continue;
      }
      summary.workspaces += 1;

      for (const recipient of recipients) {
        if (await alreadyDelivered(db, workspace.id, opts.edition, periodEnd, recipient.email)) {
          summary.skipped_already_sent += 1;
          continue;
        }
        const unsubscribeUrl =
          `${origin}/api/digest/unsubscribe?token=` +
          encodeURIComponent(signUnsubscribeToken(workspace.id, recipient.user_id));
        const email =
          opts.edition === 'weekly'
            ? renderWeeklyEmail(digests, workspace.name, unsubscribeUrl)
            : renderDailyEmail(digests[digests.length - 1]!, workspace.name, unsubscribeUrl);

        // The provider contract says it never throws; this catch exists for
        // the case where it does anyway. Either way the failure is OURS to
        // record, and the stored digest is already safe.
        let result: { ok: true } | { ok: false; error: string };
        try {
          result = await provider.send({
            to: recipient.email,
            subject: email.subject,
            text: email.text,
            html: email.html,
            unsubscribeUrl,
          });
        } catch (cause) {
          result = { ok: false, error: `we could not send this briefing: ${String(cause)}` };
        }

        await logDelivery(db, {
          workspaceId: workspace.id,
          edition: opts.edition,
          periodEnd,
          recipient: recipient.email,
          status: result.ok ? 'sent' : 'failed',
          error: result.ok ? null : result.error,
          attemptedAt: opts.asOf,
        });
        if (result.ok) summary.sent += 1;
        else summary.failed += 1;
      }
    } catch (cause) {
      // [removed when published: a note that named a real site or a private business detail]
      // in production with `(no attempt recorded)` as the only trace, and
      // the real reason (`permission denied for schema auth`) never reached
      // the log a human would read after the fact.
      console.error(`[cvl-digest] workspace ${workspace.id} errored:`, cause);
      summary.errored.push(workspace.id);
    }
  }

  return summary;
}
