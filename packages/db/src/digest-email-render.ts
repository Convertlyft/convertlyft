/**
 * The briefing, laid out — text and HTML — ported from the layout half of
 * `.archive/web/lib/digest-email.ts` (506 lines, split here so nothing this
 * lane ships is over 500).
 *
 * THE SAME BRIEFING, NOT A SECOND ONE. Every sentence comes from
 * `digest-email-copy` and `alert-copy`; this file owns layout and composes no
 * claim of its own. A second copy vocabulary is how the inbox and the dashboard
 * end up telling one customer two different stories about the same day.
 *
 * NO NEW DETECTION. The daily edition reads the `digests` row the job already
 * stored; the weekly edition reads the same rows for seven days; the alerts
 * block reads `alert_checks` rows the same run already committed. Nothing here
 * looks at an event.
 */
import {
  EMAIL_ALERTS_HEADING,
  EMAIL_ALERTS_MANAGE_LABEL,
  EMAIL_ALERTS_UNCHECKED_LEAD,
  EMAIL_NEXT_STEP_LABEL,
  EMAIL_OPEN_LABEL,
  EMAIL_UNSUBSCRIBE_LABEL,
  alertsBlockLead,
  dailyIntro,
  dayLabel,
  dailySubject,
  emailFooter,
  newIssueWindow,
  notCheckedSentence,
  quietSummary,
  renderFinding,
  seeAllLabel,
  singlePersonErrors,
  EMAIL_SEO_HEADING,
  seoBlockLead,
  weeklySubject,
  type FindingTone,
} from './digest-email-copy';
import { actionHref } from './digest-action';
import { type EmailBlock, blockHtml, blockText } from './email-blocks';

export type { EmailBlock };
import { W7_FONT_UI, W7_LIGHT, w7Shell } from './w7-email';
import type { DigestFinding } from './digest';
import type { RenderedFinding } from './digest-email-copy';
import type { StoredDigest } from './digest-store';
import type { SeoDigestSection } from './digest-seo';

/** Days the weekly rollup looks back over, ENDING ON `period_end`. */
export const WEEKLY_EDITION_DAYS = 7;

/**
 * The finding's semantic ink.
 *
 * HARDCODED HEXES, because an inbox honours no stylesheet and none may be asked
 * to — but they are no longer hardcoded HERE. They come from `W7_LIGHT`,
 * so the briefing and the single-urgent-finding mail cannot paint one finding
 * two different colours.
 *
 * LIGHT, like the other nine. OWNER DECISION, 2026-08-27, which SUPERSEDES the
 * 2026-08-14 call recorded in `.archive/web/tests/78-digest-email-brand.test.ts`
 * (*"dark is the brand look everywhere a person sees it, and an inbox is such a
 * place"*). Asked directly, the owner's answer was "all go to light". One
 * family, no exception.
 *
 * The earlier decision was honoured first and then overruled, which is the
 * right order: a scheme the owner chose is not something a re-skin gets to
 * reverse on its own initiative.
 *
 * The amber trap does not arise on light, but it is worth keeping in view if
 * anything here ever goes dark again: W7's dark `--w7-amber-ink` IS `#f4c025`,
 * which §10a forbids in email — and it measures 9.70:1 on the dark card, so it
 * is refused by LAW, not by contrast. `w7-email.ts` carries the measurements.
 * The leak-ring fill `#f59e0b` is never used for text or a rule on either theme.
 */
export const EMAIL_TONE_DOT: Record<FindingTone, string> = {
  leak: W7_LIGHT.leak.ink,
  broken: W7_LIGHT.broken.ink,
  lift: W7_LIGHT.lift.ink,
};

/** One rendered line: the finding's own sentence, its next step, the numbers
 *  behind it, its one link, and — weekly only — how often it came back. */
export interface EmailRow {
  headline: string;
  tone: FindingTone;
  next_step: string;
  /**
   * The supporting numbers, printed rather than parked. The panel puts these
   * behind a disclosure; an inbox has no disclosure, so "behind the row" can
   * only be read here as "under it". Dropping them is not moving them: the
   * conversion row would then arrive without "stage order is not enforced, so
   * this is a ratio, not a path" and without the sample floor, for exactly the
   * reader who cannot click through to find either.
   */
  detail: string[];
  link: { label: string; href: string } | null;
  repeat: string | null;
}

/** One alert line. `tone` carries the same semantics as a finding's. */
export interface EmailAlertRow {
  sentence: string;
  tone: FindingTone | 'info';
  /** 'fire' | 'resolve' | 'unchecked' — which of the three lists it belongs in. */
  kind: 'fire' | 'resolve' | 'unchecked';
  link: { label: string; href: string } | null;
}

export interface RenderedEmail {
  subject: string;
  intro: string;
  rows: EmailRow[];
  alerts: EmailAlertRow[];
  /**
   * S20 — the weekly briefing's Search block, or null when the week held
   * neither a drafted fix nor a published rank run. NULL RENDERS NOTHING: a
   * section of zeros reads as a finding about the site, and it is a fact about
   * the cycle. The daily edition always passes null; the cycle is weekly.
   */
  seo: SeoDigestSection | null;
  /** Owner 2026-10-20: the one link to everything past the first EMAIL_MAX_ITEMS; null when all fit. */
  more: { label: string; href: string } | null;
  /** Present only when there is nothing to list — never an empty body. */
  quiet: string | null;
  /** CVL-863: which checks could not finish that day (notCheckedSentence), under the findings. Daily only. */
  notChecked: string | null;
  /** CVL-863: how many alert rules were judged this run (fire, resolve or clear), for the alerts block's lead. Null:
   *  not known, so only the fired and resolved rows count as judged. */
  alertsJudged: number | null;
  /** S22: the Monday report's own blocks (monday-blocks.ts), above the findings. Empty renders nothing. */
  blocks: EmailBlock[];
  text: string;
  html: string;
}

/**
 * What makes two findings on two days "the same finding".
 *
 * Identity, never similarity: the stage pair, the issue's own fingerprint, the
 * path AND metric together, the path. A vitals regression on /checkout's LCP and
 * one on its INP are two different things to fix and must never collapse into
 * one row claiming it was seen twice.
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
    case 'error_escalating':
    case 'error_came_back':
      return `${finding.type}|${finding.fingerprint}`;
  }
}

/** The fixed morning order, kept at week scale so the mail reads the same shape
 *  every Monday (see digest-detectors: leaks, errors, speed, dead pages, lifts). */
const TYPE_ORDER: Record<DigestFinding['type'], number> = {
  leak: 0,
  new_issue: 1,
  error_escalating: 1,
  error_came_back: 1,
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
 * A leak that ran for four days is ONE row that says so, rendered from the most
 * recent day's numbers, not four rows repeating themselves. `days` is a count of
 * distinct days the finding appeared in a stored digest — measured, like
 * everything else in the mail.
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

function toRow(origin: string, finding: DigestFinding, date: string, repeat: string | null, zone?: string, workspaceId?: string): EmailRow {
  return fromRendered(origin, renderFinding(finding, date, zone), repeat, workspaceId);
}

function fromRendered(origin: string, rendered: RenderedFinding, repeat: string | null, workspaceId?: string): EmailRow {
  return {
    headline: rendered.headline,
    tone: rendered.tone,
    next_step: rendered.next_step,
    detail: rendered.detail,
    link: rendered.action
      ? { label: rendered.action.label, href: actionHref(origin, rendered.action, workspaceId) }
      : null,
    repeat,
  };
}

/** Owner 2026-10-20: an email carries at most this many items. */
export const EMAIL_MAX_ITEMS = 3;

const onePerson = (f: DigestFinding): boolean => f.type === 'new_issue' && f.people === 1;

/**
 * Owner 2026-10-20 (support@ audit): new errors one person each hit fold into ONE line —
 * [removed when published: a note that named a real site or a private business detail]
 * then one "See all N" link for the rest. N counts every finding, as the subject does.
 */
function shortlist(
  origin: string,
  items: { finding: DigestFinding; row: EmailRow }[],
  window: string,
  workspaceId?: string,
): { rows: EmailRow[]; more: Head['more'] } {
  // The most important first: by kind (TYPE_ORDER), then errors by how many people hit them. Stable, so
  // the weekly's own order (days seen) holds inside that. The folded line takes the first single's place.
  const people = (f: DigestFinding): number => (f.type === 'new_issue' ? f.people ?? 0 : 0);
  const sorted = [...items].sort((a, b) => TYPE_ORDER[a.finding.type] - TYPE_ORDER[b.finding.type] || people(b.finding) - people(a.finding));
  const singles = sorted.filter((i) => onePerson(i.finding)).length;
  const rows: EmailRow[] = [];
  let folded = false;
  for (const i of sorted) {
    if (!onePerson(i.finding) || singles === 1) rows.push(i.row);
    else if (!folded) {
      rows.push(fromRendered(origin, singlePersonErrors(singles, window), null, workspaceId));
      folded = true;
    }
  }
  const shown = rows.slice(0, EMAIL_MAX_ITEMS);
  return {
    rows: shown,
    more: shown.length < rows.length
      ? { label: seeAllLabel(items.length), href: actionHref(origin, { label: '', page: 'digests', params: {} }, workspaceId) }
      : null,
  };
}

// --- layout -----------------------------------------------------------------

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Home FOR THIS SITE (CVL-388 S22: every link into the app carries ?ws=). */
const appUrl = (origin: string, workspaceId?: string): string =>
  `${origin.replace(/\/$/, '')}/app${workspaceId ? `#/?ws=${encodeURIComponent(workspaceId)}` : ''}`;
/** The alert settings FOR THIS SITE: without ?ws= the app opens the reader's first
 *  workspace, which for an owner of several is usually not the one the alert
 *  was about (app audit 2026-09-30, 06-follow-up/alerts). Settings › Alerts since S9-3. */
const alertsUrl = (origin: string, workspaceId?: string): string =>
  `${origin.replace(/\/$/, '')}/app#/settings?${workspaceId ? `ws=${encodeURIComponent(workspaceId)}&` : ''}section=alerts`;

type Head = Omit<RenderedEmail, 'text' | 'html'>;

function textBody(origin: string, email: Head, footer: string, unsubscribeUrl: string, workspaceId?: string): string {
  const lines = [email.intro, ''];
  if (email.quiet !== null) lines.push(email.quiet, '');
  for (const block of email.blocks) lines.push(...blockText(block), '');
  email.rows.forEach((row, i) => {
    lines.push(`${i + 1}. ${row.headline}`);
    lines.push(`   ${EMAIL_NEXT_STEP_LABEL} ${row.next_step}`);
    for (const line of row.detail) lines.push(`   ${line}`);
    if (row.repeat) lines.push(`   ${row.repeat}`);
    if (row.link) lines.push(`   ${row.link.label}: ${row.link.href}`);
    lines.push('');
  });
  if (email.more) lines.push(`${email.more.label}: ${email.more.href}`, '');
  if (email.notChecked !== null) lines.push(email.notChecked, '');

  if (email.alerts.length > 0) {
    lines.push(EMAIL_ALERTS_HEADING);
    const fired = email.alerts.filter((a) => a.kind === 'fire');
    const resolved = email.alerts.filter((a) => a.kind === 'resolve');
    const unchecked = email.alerts.filter((a) => a.kind === 'unchecked');
    const lead = alertsBlockLead(fired.length, resolved.length, unchecked.length, email.alertsJudged ?? fired.length + resolved.length);
    if (lead !== null) lines.push(lead, '');
    for (const alert of [...fired, ...resolved]) {
      lines.push(`- ${alert.sentence}`);
      if (alert.link) lines.push(`  ${alert.link.label}: ${alert.link.href}`);
    }
    if (unchecked.length > 0) {
      lines.push('', EMAIL_ALERTS_UNCHECKED_LEAD);
      for (const alert of unchecked) lines.push(`- ${alert.sentence}`);
    }
    lines.push('', `${EMAIL_ALERTS_MANAGE_LABEL}: ${alertsUrl(origin, workspaceId)}`, '');
  }

  if (email.seo !== null) {
    lines.push(EMAIL_SEO_HEADING);
    lines.push(seoBlockLead(email.seo.newProposals));
    // The rank batch's own paragraph, carried unedited — this module composes
    // no sentence about a position it did not measure.
    if (email.seo.rankSummary) lines.push(email.seo.rankSummary);
    lines.push('');
  }

  lines.push(`${EMAIL_OPEN_LABEL}: ${appUrl(origin, workspaceId)}`);
  lines.push('');
  lines.push(footer);
  lines.push(`${EMAIL_UNSUBSCRIBE_LABEL}: ${unsubscribeUrl}`);
  return lines.join('\n');
}

/**
 * The W7 re-skin (Phase 8a).
 *
 * WHAT CHANGED IS THE SKIN, AND ONLY THE SKIN. Every sentence still comes from
 * `digest-email-copy` and `alert-copy`, the row order is untouched, the alerts
 * block is untouched, and the quiet-day variant is untouched — a briefing with
 * nothing in it still names what was watched rather than arriving empty.
 *
 * Four things about the old markup were defects rather than style, and are
 * fixed by moving onto the shared `w7Shell`:
 *
 * 1. **The lockup was an inline `<svg>`.** Gmail strips `<svg>` outright, so
 *    the brand mark was already invisible for most of its readers. The wordmark
 *    is live text now and survives every client at full contrast.
 * 2. **`<div>` and `<p>` layout.** Outlook renders through Word, which pads and
 *    reflows what it was not given as a table. The skeleton is nested tables.
 * 3. **560px, not the ~600px §10a specifies.**
 * [removed when published: a note that named a real site or a private business detail]
 *    declared. It is the W7 UI stack now.
 *
 * The palette moved from the retired dark ramp (#0d1520 / #16202c / #e8edf2)
 * onto W7's own tokens, and then to LIGHT — owner decision 2026-08-27, "all go
 * to light", superseding the 2026-08-14 call that had kept the briefing dark.
 * Ten templates, one family.
 */
const P = W7_LIGHT;

const MUTED = `font-family:${W7_FONT_UI}; color:${P.ink2}; font-size:14.5px; line-height:1.6; padding:6px 0 0 0;`;
const LINK = `font-family:${W7_FONT_UI}; color:${P.link}; font-size:15px; line-height:1.6; font-weight:600;`;
const BODY = `font-family:${W7_FONT_UI}; font-size:17px; line-height:1.6; color:${P.ink};`;

/** One row of the card's inner table. */
const tr = (inner: string, padding = '0 0 20px 0'): string =>
  `<tr><td style="padding:${padding};">${inner}</td></tr>`;

/**
 * A finding, as the wash-and-rule block the rest of the family uses.
 *
 * This replaces the old 9px coloured dot, which carried the whole semantic load
 * in nine pixels — and carried none of it in a client that drops background
 * colours, since the dot WAS a background. The block states its tone twice
 * over: as the ink the headline is written in, and as a 4px rule that survives
 * a stripped background.
 */
function findingBlock(ink: string, wash: string, headline: string, lines: string[]): string {
  return (
    `<div style="background-color:${wash}; border-left:4px solid ${ink}; border-radius:4px; padding:16px 18px;">` +
    `<div style="font-family:${W7_FONT_UI}; font-size:17px; line-height:1.5; font-weight:600; color:${ink};">${headline}</div>` +
    lines.map((line) => `<div style="${MUTED}">${line}</div>`).join('') +
    `</div>`
  );
}

function htmlBody(origin: string, email: Head, footer: string, unsubscribeUrl: string, workspaceId?: string): string {
  const rows: string[] = [tr(`<div style="${BODY}">${esc(email.intro)}</div>`)];

  if (email.quiet !== null) {
    rows.push(tr(`<div style="${BODY}">${esc(email.quiet)}</div>`));
  }

  for (const block of email.blocks) rows.push(tr(blockHtml(block)));

  for (const row of email.rows) {
    const tone = P[row.tone];
    const detail = [
      `${esc(EMAIL_NEXT_STEP_LABEL)} ${esc(row.next_step)}`,
      ...row.detail.map(esc),
      ...(row.repeat ? [esc(row.repeat)] : []),
    ];
    rows.push(
      tr(
        findingBlock(tone.ink, tone.wash, esc(row.headline), detail) +
          (row.link
            ? `<div style="padding:8px 0 0 0;"><a href="${esc(row.link.href)}" style="${LINK}">${esc(row.link.label)}</a></div>`
            : ''),
      ),
    );
  }

  if (email.more) rows.push(tr(`<a href="${esc(email.more.href)}" style="${LINK}">${esc(email.more.label)}</a>`));
  if (email.notChecked !== null) rows.push(tr(`<div style="${BODY}">${esc(email.notChecked)}</div>`));

  if (email.alerts.length > 0) {
    const fired = email.alerts.filter((a) => a.kind === 'fire');
    const resolved = email.alerts.filter((a) => a.kind === 'resolve');
    const unchecked = email.alerts.filter((a) => a.kind === 'unchecked');
    const lead = alertsBlockLead(fired.length, resolved.length, unchecked.length, email.alertsJudged ?? fired.length + resolved.length);

    rows.push(
      `<tr><td style="border-top:1px solid ${P.rule}; font-size:0; line-height:0; padding:0 0 20px 0;">&nbsp;</td></tr>`,
    );
    rows.push(
      tr(
        `<div style="font-family:${W7_FONT_UI}; font-size:17px; line-height:1.5; font-weight:700; color:${P.ink};">${esc(EMAIL_ALERTS_HEADING)}</div>` +
          (lead !== null ? `<div style="${MUTED}">${esc(lead)}</div>` : ''),
        '0 0 12px 0',
      ),
    );

    for (const alert of [...fired, ...resolved]) {
      // 'info' is not one of the three things a colour may mean, so it takes
      // the muted ink and no wash rather than borrowing a severity it does not
      // have.
      const tone = alert.tone === 'info' ? { ink: P.ink2, wash: P.card } : P[alert.tone];
      rows.push(
        tr(
          findingBlock(tone.ink, tone.wash, esc(alert.sentence), []) +
            (alert.link
              ? `<div style="padding:8px 0 0 0;"><a href="${esc(alert.link.href)}" style="${LINK}">${esc(alert.link.label)}</a></div>`
              : ''),
          '0 0 12px 0',
        ),
      );
    }

    if (unchecked.length > 0) {
      rows.push(
        tr(
          `<div style="${MUTED}">${esc(EMAIL_ALERTS_UNCHECKED_LEAD)}</div>` +
            unchecked.map((a) => `<div style="${MUTED}">${esc(a.sentence)}</div>`).join(''),
          '0 0 12px 0',
        ),
      );
    }

    rows.push(
      tr(
        `<a href="${esc(alertsUrl(origin, workspaceId))}" style="${LINK}">${esc(EMAIL_ALERTS_MANAGE_LABEL)}</a>`,
      ),
    );
  }

  if (email.seo !== null) {
    rows.push(
      `<tr><td style="border-top:1px solid ${P.rule}; font-size:0; line-height:0; padding:0 0 20px 0;">&nbsp;</td></tr>`,
    );
    rows.push(
      tr(
        `<div style="font-family:${W7_FONT_UI}; font-size:17px; line-height:1.5; font-weight:700; color:${P.ink};">${esc(EMAIL_SEO_HEADING)}</div>` +
          `<div style="${MUTED}">${esc(seoBlockLead(email.seo.newProposals))}</div>` +
          // Unedited, and in the body type rather than the muted grade: it is
          // the week's measured sentence, not a footnote about it.
          (email.seo.rankSummary
            ? `<div style="${BODY}">${esc(email.seo.rankSummary)}</div>`
            : ''),
        '0 0 12px 0',
      ),
    );
  }

  rows.push(
    tr(`<a href="${esc(appUrl(origin, workspaceId))}" style="${LINK}">${esc(EMAIL_OPEN_LABEL)}</a>`, '0'),
  );

  return w7Shell({
    subject: email.subject,
    palette: P,
    innerRows: rows.join('\n'),
    footerNote: footer,
    unsubscribeUrl,
    unsubscribeLabel: EMAIL_UNSUBSCRIBE_LABEL,
    // The first thing worth reading: the top finding, or the quiet-day line.
    preheader: email.rows[0]?.headline ?? email.quiet ?? email.intro,
  });
}

export interface EmailContext {
  origin: string;
  /** The site the briefing is about, so its "manage your alerts" link opens it. */
  workspaceId?: string;
  workspaceName: string;
  /** Owner 2026-10-20: the site's label (site-label.ts), named in the subject, first line and footer.
   *  Defaults to the workspace's name. */
  site?: string;
  /** The site's report zone: every time the email names is on its clock (TZ-1). UTC when absent. */
  reportZone?: string;
  unsubscribeUrl: string;
  /** Already-composed alert lines for this period. Empty is the common case. */
  alerts: EmailAlertRow[];
  /** CVL-863: alert rules judged this run (alert-run's checked − inconclusive). */
  alertsJudged?: number;
  /** S20 — the week's Search block. Weekly edition only; null renders nothing. */
  seo?: SeoDigestSection | null;
  /** S22 — the Monday report's blocks (top to-dos, errors). Weekly edition only. */
  blocks?: EmailBlock[];
}

export function renderDailyEmail(digest: StoredDigest, ctx: EmailContext): RenderedEmail {
  const items = digest.findings.map((finding) => ({ finding, row: toRow(ctx.origin, finding, digest.digest_date, null, ctx.reportZone, ctx.workspaceId) }));
  const single = digest.findings.find(onePerson);
  const { rows, more } = shortlist(ctx.origin, items, single?.type === 'new_issue' ? newIssueWindow(single, ctx.reportZone) : '', ctx.workspaceId);
  const head: Head = {
    subject: dailySubject(items.length, digest.digest_date, ctx.site ?? ctx.workspaceName),
    intro: dailyIntro(digest.digest_date, ctx.site ?? ctx.workspaceName),
    rows,
    more,
    alerts: ctx.alerts,
    alertsJudged: ctx.alertsJudged ?? null,
    // A quiet day names what was watched rather than rendering an empty body —
    // and it stays quiet only when the alerts block is empty too, or the reader
    // gets "all quiet" directly above an alert that fired.
    blocks: [],
    quiet: rows.length > 0 || ctx.alerts.length > 0 ? null : quietSummary(digest.watched, digest.digest_date),
    notChecked: notCheckedSentence(digest.watched, digest.digest_date),
    // The daily edition never carries it: the cycle runs weekly, so a daily
    // Search block would repeat Monday's news for six mornings.
    seo: null,
  };
  const footer = emailFooter(ctx.site ?? ctx.workspaceName);
  return {
    ...head,
    text: textBody(ctx.origin, head, footer, ctx.unsubscribeUrl, ctx.workspaceId),
    html: htmlBody(ctx.origin, head, footer, ctx.unsubscribeUrl, ctx.workspaceId),
  };
}

export function renderWeeklyEmail(digests: StoredDigest[], ctx: EmailContext): RenderedEmail {
  const last = digests[digests.length - 1]!;
  // OWNER 2026-10-20: the Monday report is the week's numbers, the top 3 to-dos and "See all N" (its
  // blocks, monday-blocks.ts). The week's findings list is gone: the to-dos are what to act on, and
  // the daily email keeps its own 3.
  const head: Head = {
    subject: weeklySubject(last.digest_date, ctx.site ?? ctx.workspaceName),
    // A plain string, not a template: glossary-guard.test.ts pairs backticks across this file's HTML.
    intro: 'About ' + (ctx.site ?? ctx.workspaceName) + ', the week to ' + dayLabel(last.digest_date) + '.',
    rows: [],
    more: null,
    alerts: ctx.alerts,
    alertsJudged: ctx.alertsJudged ?? null,
    blocks: ctx.blocks ?? [],
    quiet: null,
    notChecked: null,
    seo: ctx.seo ?? null,
  };
  const footer = emailFooter(ctx.site ?? ctx.workspaceName);
  return {
    ...head,
    text: textBody(ctx.origin, head, footer, ctx.unsubscribeUrl, ctx.workspaceId),
    html: htmlBody(ctx.origin, head, footer, ctx.unsubscribeUrl, ctx.workspaceId),
  };
}
