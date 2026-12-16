import type {
  BoardItemRow,
  BoardSource,
  BoardStatus,
  DigestFinding,
  IssueGroupSummary,
  StoredDigest,
} from '@convertlyft/db';
import { isNotYoursToFix } from '@convertlyft/db';
import {
  BOARD_PENDING_VISIBLE,
  SOURCE_LABEL,
  agoLabel,
  deadPageReading,
  deadPageTitle,
  errorReading,
  errorStep,
  ladderStep,
  leakReading,
  leakTitle,
  ownReading,
  ownStep,
  statusChip,
  vitalsReading,
  type ChipTone,
  type Reading,
} from './board-copy';
import { VITALS_VERB, renderFinding } from './digest-copy';

/**
 * CVL-79 / T4 — the action board's assembly.
 *
 * ONE QUEUE, NOT THREE BOARDS. The rows are derived at read time from the
 * surfaces that already hold the evidence — `issue_groups` for errors, the
 * newest stored digest for the briefing's findings, `board_items` for the ones
 * the owner typed — and the source becomes a tag on the row rather than a
 * separate column of cards. A person deciding what to do this morning does not
 * care which detector noticed.
 *
 * NOTHING IS COPIED. A finding is never written into a board row: the row
 * reads it live, so a re-worded or re-computed finding is re-worded on the
 * board too, and there is never a stale second version of the same fact.
 *
 * WHAT IS DELIBERATELY NOT A ROW:
 *  - `lift` findings. The board is the things worth FIXING; a step doing
 *    better than usual is not one of them, and a queue that fills with good
 *    news is a queue nobody triages.
 *  - `new_issue` findings. They are the same issue the Errors source already
 *    carries, by the same fingerprint — and the Errors row is the better one,
 *    since it knows how many people the issue has touched and which page it
 *    fires on. Two rows for one bug is exactly what "one queue" rules out.
 *    `error_escalating` and `error_came_back` likewise: the same issue, moved.
 *
 * WORDING COMES FROM THE MODULE THAT OWNS THE FINDING. A briefing row's next
 * step and its one action are ./digest-copy's — the same sentences the morning
 * briefing prints about the same finding — and only the board's own words (the
 * rungs, the readings, the row-length titles) come from ./board-copy. This
 * module still composes structure only; it just draws from two vocabularies
 * instead of copying one of them into the other.
 */

export interface BoardRow {
  source: BoardSource;
  source_label: string;
  /** Identity WITHIN the source — what a status write addresses. */
  ref: string;
  title: string;
  /** The drawn "Page" column. Null renders as a dash; a leak is about a funnel
   *  step and the stage detectors carry no path, so it has none to give. */
  page: string | null;
  /** The earliest date this row's own evidence carries, already in words. */
  reported: string;
  status: BoardStatus;
  status_label: string;
  status_tone: ChipTone;
  /** The figure the row was ranked by, in words. Null for the rows nothing of
   *  ours measured. */
  reading: string | null;
  next_step: string;
  action: { label: string; href: string } | null;
}

/** The sort key, kept next to the row so the comparator never re-derives it. */
interface RankedRow extends BoardRow {
  rank: number | null;
  /** ISO, for the tie-break — the WORDS are what the row prints. */
  reported_at: string;
  /** An error the platform or an installed app owns (Q6-A): listed after the site's own. */
  not_yours?: boolean;
}

export interface BoardView {
  /** Ranked, capped at BOARD_PENDING_VISIBLE. */
  pending: BoardRow[];
  /** The rest of the pending queue, in the same order, behind the disclosure. */
  overflow: BoardRow[];
  /** Rows at the end of the ladder, most recently reported first. */
  resolved: BoardRow[];
  /** Q6-A: open errors the platform or an installed app owns, ranked the same
   *  way, listed after the site's own and not counted in its queue. */
  not_yours_to_fix: BoardRow[];
}

// channel_reauth is excluded on purpose: a broken channel is the OWNER's
// one-click reconnect (CVL-127), never builder board work — findingSource
// answers null for it, same as leaks' lift twin.
const DIGEST_SOURCE: Record<
  Exclude<DigestFinding['type'], 'leak' | 'lift' | 'new_issue' | 'channel_reauth' | 'error_escalating' | 'error_came_back'>,
  BoardSource
> = {
  dead_page: 'digest',
  vitals_regression: 'performance',
};

/**
 * Separator for the (source, ref) map key. A character neither half can
 * contain, so 'errors' + 'a:b' and 'errors:a' + 'b' can never collide on one
 * entry — and it is DECLARED rather than typed inline, where a control
 * character is invisible to every reader and turns the file binary to git.
 */
const KEY_SEP = '\u0000';

function statusOf(items: Map<string, BoardItemRow>, source: BoardSource, ref: string): BoardStatus {
  return items.get(`${source}${KEY_SEP}${ref}`)?.status ?? 'open';
}

/**
 * An error row's status has TWO stores, and they must never disagree in
 * public: `issue_groups.resolved` is the flag the Errors section has shipped
 * since S6, and `board_items.status` carries the rungs between Open and
 * Resolved that the flag cannot express.
 *
 * So the flag decides resolved-ness and the board decides the rungs. Marking a
 * row Resolved here writes both (see the route); un-resolving it in the Errors
 * section leaves the board saying "resolved" about an issue that is open
 * again, and the flag — the newer statement — wins.
 */
function errorStatus(items: Map<string, BoardItemRow>, issue: IssueGroupSummary): BoardStatus {
  if (issue.resolved) return 'resolved';
  const held = statusOf(items, 'errors', issue.fingerprint);
  return held === 'resolved' ? 'open' : held;
}

function compose(
  row: Omit<RankedRow, 'source_label' | 'status_label' | 'status_tone' | 'reported'>,
  nowMs: number,
): RankedRow {
  const chip = statusChip(row.status);
  return {
    ...row,
    source_label: SOURCE_LABEL[row.source],
    status_label: chip.label,
    status_tone: chip.tone,
    reported: agoLabel(row.reported_at, nowMs),
  };
}

function errorRows(
  issues: IssueGroupSummary[],
  items: Map<string, BoardItemRow>,
  nowMs: number,
): RankedRow[] {
  return issues.map((issue) => {
    const status = errorStatus(items, issue);
    const reading = errorReading(issue.people);
    const step = errorStep(status);
    return compose(
      {
        source: 'errors',
        ref: issue.fingerprint,
        title: issue.title,
        page: issue.path_count > 1 ? 'site-wide' : issue.path,
        reported_at: issue.first_seen,
        status,
        reading: reading.text,
        rank: reading.size,
        not_yours: isNotYoursToFix(issue.owner),
        ...step,
      },
      nowMs,
    );
  });
}

/** The stable identity of a finding across days — a leak that comes back
 *  tomorrow lands on the rung it was left at, rather than reappearing at the
 *  bottom of the ladder every morning. */
export function findingRef(finding: DigestFinding): string | null {
  switch (finding.type) {
    case 'leak':
      return `leak:${finding.from_stage_key}|${finding.to_stage_key}`;
    case 'dead_page':
      return `dead_page:${finding.path}`;
    case 'vitals_regression':
      return `vitals:${finding.metric}:${finding.path}`;
    default:
      return null;
  }
}

/**
 * And the OTHER half of a row's identity.
 *
 * A stored rung is looked up by (source, ref), so a ref alone does not say
 * which row it belongs to: a slow page is tagged Performance and a quiet page
 * is tagged Digest, and a rung written under the wrong pairing is one no read
 * ever looks up again. The write gate needs both halves, which is why this is
 * exported next to `findingRef` rather than inferred at the call site.
 */
export function findingSource(finding: DigestFinding): BoardSource | null {
  switch (finding.type) {
    case 'leak':
      return 'digest';
    case 'dead_page':
      return DIGEST_SOURCE.dead_page;
    case 'vitals_regression':
      return DIGEST_SOURCE.vitals_regression;
    default:
      return null;
  }
}

/** The row's own face: what a finding is called on a board row, which page it
 *  is about, and the figure it is ranked by. Null for the shapes that are
 *  deliberately not rows (see the header). */
function findingFace(
  finding: DigestFinding,
): { title: string; page: string | null; reading: Reading } | null {
  switch (finding.type) {
    case 'leak':
      return {
        title: leakTitle(finding.from_stage, finding.to_stage),
        // A leak is about a funnel step and the stage detectors carry no path.
        page: null,
        reading: leakReading(finding),
      };
    case 'dead_page':
      return {
        title: deadPageTitle(finding.path),
        page: finding.path,
        reading: deadPageReading(finding.pageviews),
      };
    case 'vitals_regression':
      return {
        // The briefing's own verb — "slower" is wrong for a layout shift, and
        // that judgement is made once, in the module that owns the finding.
        title: `${finding.path} ${VITALS_VERB[finding.metric]} than usual`,
        page: finding.path,
        reading: vitalsReading(finding.samples),
      };
    default:
      return null;
  }
}

/**
 * The day this row started waiting on somebody.
 *
 * A briefing finding is read live from the NEWEST digest, so its own date is
 * whenever the briefing last repeated itself — a row carried for a fortnight
 * would print "today" every morning, under a chip that says Measuring. The
 * board already records when it started tracking a row (`opened_at`), so the
 * row is dated from the EARLIER of the two: the day the evidence names, or the
 * day this board first took it on. It never post-dates itself, and it never
 * claims to predate the finding it came from.
 */
function reportedAt(item: BoardItemRow | undefined, digestAt: string): string {
  const opened = item?.opened_at;
  return opened !== undefined && Date.parse(opened) < Date.parse(digestAt) ? opened : digestAt;
}

function digestRows(
  digest: StoredDigest | null,
  items: Map<string, BoardItemRow>,
  nowMs: number,
): RankedRow[] {
  if (!digest) return [];
  // The digest's day, as an instant, so "reported" is composed from the same
  // clock every other row uses instead of a bare date string.
  const digestAt = `${digest.digest_date}T00:00:00.000Z`;
  const rows: RankedRow[] = [];
  for (const finding of digest.findings) {
    const ref = findingRef(finding);
    const source = findingSource(finding);
    const face = findingFace(finding);
    // The shapes that are deliberately not rows — `lift` and `new_issue` —
    // fail all three together (see the header). Checking each keeps a sixth
    // finding type from becoming a row nobody described.
    if (ref === null || source === null || face === null) continue;

    const item = items.get(`${source}${KEY_SEP}${ref}`);
    const status = item?.status ?? 'open';
    // Off the ladder's own rungs, the row says what the briefing says about
    // the same finding — one wording, one action, composed once.
    const briefing = renderFinding(finding, digest.digest_date);
    const step = ladderStep(status, finding.type === 'leak') ?? {
      next_step: briefing.next_step,
      action: briefing.action,
    };

    rows.push(
      compose(
        {
          source,
          ref,
          title: face.title,
          page: face.page,
          reported_at: reportedAt(item, digestAt),
          status,
          reading: face.reading.text,
          rank: face.reading.size,
          ...step,
        },
        nowMs,
      ),
    );
  }
  return rows;
}

function ownRows(items: BoardItemRow[], nowMs: number): RankedRow[] {
  return items
    .filter((item) => item.source === 'you')
    .map((item) => {
      const reading = ownReading();
      return compose(
        {
          source: 'you',
          ref: item.ref,
          title: item.title ?? '',
          page: item.path,
          reported_at: item.opened_at,
          status: item.status,
          reading: reading.text,
          rank: reading.size,
          ...ownStep(item.status),
        },
        nowMs,
      );
    });
}

/**
 * THE ORDER, and the only place it is decided.
 *
 * Descending by the reading behind the row; ties go to the row that has been
 * waiting longest; the ref breaks the last tie so the same board never renders
 * in two different orders. Rows nothing of ours measured sort last, newest
 * first — they are the owner's own notes, and pretending to rank them against
 * a measured error would be inventing a comparison.
 *
 * Deliberately NOT event frequency. One bug firing forty times at one person
 * is a smaller problem than one firing once at forty, and a board ordered by
 * occurrences puts the wrong one at the top every time.
 */
function byImpact(a: RankedRow, b: RankedRow): number {
  if (a.rank === null || b.rank === null) {
    if (a.rank !== null) return -1;
    if (b.rank !== null) return 1;
    return b.reported_at.localeCompare(a.reported_at) || a.ref.localeCompare(b.ref);
  }
  if (a.rank !== b.rank) return b.rank - a.rank;
  return a.reported_at.localeCompare(b.reported_at) || a.ref.localeCompare(b.ref);
}

function strip(row: RankedRow): BoardRow {
  const { rank: _rank, reported_at: _at, not_yours: _notYours, ...rest } = row;
  return rest;
}

export function buildBoard(input: {
  issues: IssueGroupSummary[];
  digest: StoredDigest | null;
  items: BoardItemRow[];
  nowMs: number;
}): BoardView {
  const byKey = new Map(input.items.map((item) => [`${item.source}${KEY_SEP}${item.ref}`, item]));
  const all = [
    ...errorRows(input.issues, byKey, input.nowMs),
    ...digestRows(input.digest, byKey, input.nowMs),
    ...ownRows(input.items, input.nowMs),
  ];

  const open = all.filter((row) => row.status !== 'resolved').sort(byImpact);
  const pending = open.filter((row) => !row.not_yours);
  const resolved = all
    .filter((row) => row.status === 'resolved')
    .sort((a, b) => b.reported_at.localeCompare(a.reported_at) || a.ref.localeCompare(b.ref));

  return {
    pending: pending.slice(0, BOARD_PENDING_VISIBLE).map(strip),
    overflow: pending.slice(BOARD_PENDING_VISIBLE).map(strip),
    resolved: resolved.map(strip),
    not_yours_to_fix: open.filter((row) => row.not_yours).map(strip),
  };
}
