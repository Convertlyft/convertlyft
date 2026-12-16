/**
 * The lifecycle scaffolding in Mautic: segments, and the emails the journeys send.
 *
 *   npx vite-node scripts/mautic-journeys.ts            # create/skip, report
 *   npx vite-node scripts/mautic-journeys.ts --dry-run  # print, write nothing
 *   npx vite-node scripts/mautic-journeys.ts --update-filters  # also rewrite existing segments' filters (S22)
 *
 * IDEMPOTENT BY NAME. Everything is looked up by its `alias`/`name` before it
 * is created, so a re-run after an edit in the UI reports "exists" and changes
 * nothing. This script sets things up; Mautic's own UI owns them afterwards,
 * and an edit made there must never be silently reverted by a deploy.
 *
 * SEGMENTS ARE PUBLISHED, EMAILS ARE NOT, and the difference is the whole
 * safety rule. A segment only computes who is in it — Mautic will not even
 * rebuild an unpublished one, so leaving them off would mean nobody can see a
 * count until they flip a switch whose effect they cannot preview. An email is
 * the thing that reaches a person, so every one of these is created as a draft
 * and stays one until the owner has read the copy and published it in the UI.
 * The copy is a first draft written to the voice law (.claude/rules/voice.md);
 * it states only what the product can do today and invents no number, no
 * outcome and no claim.
 *
 * CAMPAIGN EVENTS ARE ROOT-LEVEL, NOT CHAINED, and that is the whole schedule.
 * Mautic measures a root event's interval from CAMPAIGN ENTRY, so day 0 / 3 / 7
 * means days since the person joined a workspace. Chaining them parent-to-child
 * would instead mean "N days after the previous mail was sent", which lets one
 * delayed or bounced send slide everything after it. The API also silently
 * ignored the `parent` links on the first attempt and produced three root
 * events with the CHAINED intervals (0/3/4) — a drip a day early, exactly the
 * kind of error nobody notices. Verified after creation, per campaign, below.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getMauticClient, type MauticClient } from '../packages/db/src/mautic';
import { DRIP_EMAILS } from '../packages/db/src/lifecycle-drip-templates';
import { SUPPORT_REPLY_TO } from '../packages/db/src/transactional-email';

for (const line of (() => {
  try {
    return process.env.CVL_CREDENTIALS_FILE ? readFileSync(process.env.CVL_CREDENTIALS_FILE, 'utf8').split(/\r?\n/) : [];
  } catch {
    return [];
  }
})()) {
  const m = /^(MAUTIC_[A-Z_]+)=(.*)$/.exec(line.trim());
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
}

const dryRun = process.argv.slice(2).includes('--dry-run');
/** Opt-in, and never on by default. The header's promise is that a re-run
 *  cannot silently revert an edit someone made in the Mautic UI, so pushing
 *  this file's copy over a live email has to be something a person typed. It
 *  writes subject, body and reply-to only: publish state, from-address and the campaign
 *  wiring are Mautic's, and an update that touched them could unpublish a
 *  running drip. */
const updateHtml = process.argv.slice(2).includes('--update-html');
/** Opt-in, like --update-html (CVL-388 S22): writes the filters of segments that already exist,
 *  so a Getting started "no" leaves the drips. Filters only: name, alias and publish state stay. */
const updateFilters = process.argv.slice(2).includes('--update-filters');

interface SegmentSpec {
  name: string;
  alias: string;
  description: string;
  filters: unknown[];
}

const f = (field: string, operator: string, filter: string, type = 'text', glue = 'and') => ({
  glue,
  field,
  object: 'lead',
  type,
  operator,
  properties: { filter },
});

const SEGMENTS: SegmentSpec[] = [
  {
    name: 'CVL — Waitlist',
    alias: 'cvl-waitlist',
    description: 'Signed up before having a workspace. Source: waitlist table, synced nightly.',
    filters: [f('cvl_lifecycle', '=', 'waitlist')],
  },
  {
    name: 'CVL — Members',
    alias: 'cvl-members',
    description:
      'Belongs to at least one workspace and has getting-started emails on (CVL-388 S22). Entry point for the onboarding drip.',
    filters: [f('cvl_lifecycle', '=', 'member'), f('cvl_getting_started', '!=', 'no')],
  },
  {
    name: 'CVL — Quiet sites (14 days)',
    alias: 'cvl-quiet-sites',
    description:
      'A member whose sites have sent no event for 14 days. This is the only churn signal we ' +
      'actually hold — it says the tracker went quiet, not that the person stopped caring.',
    filters: [
      f('cvl_lifecycle', '=', 'member'),
      f('cvl_last_event_at', 'lte', '-14 days', 'datetime'),
      // CVL-388 S22: the quiet-site mail is a getting-started mail; its switch off keeps them out.
      f('cvl_getting_started', '!=', 'no'),
    ],
  },
  {
    name: 'CVL — Digest unsubscribed',
    alias: 'cvl-digest-unsubscribed',
    description:
      'Turned off the daily briefing. Kept separate from marketing consent on purpose: ' +
      'switching off a product email is not withdrawal of consent to be contacted at all.',
    filters: [f('cvl_digest_subscribed', '=', 'no')],
  },
];

/** The bodies live in `packages/db/src/lifecycle-drip-templates.ts`, on the
 *  same W7 shell as every other Convertlyft email (2026-10-10), so the drip is
 *  held to `email-safety.test.ts` like the rest. Plain text comes from the same
 *  blocks as the HTML, so the two cannot disagree. */
interface EmailSpec {
  name: string;
  subject: string;
  html: string;
  text: string;
}

const EMAILS: EmailSpec[] = DRIP_EMAILS.map(({ name, email }) => ({
  name,
  subject: email.subject,
  html: email.html,
  text: email.text,
}));

interface CampaignSpec {
  name: string;
  description: string;
  segmentAlias: string;
  /** `afterDays: 0` is Mautic's `immediate`; anything else is an interval. */
  sends: Array<{ name: string; emailName: string; afterDays: number }>;
}

const CAMPAIGNS: CampaignSpec[] = [
  {
    name: 'CVL — Onboarding drip',
    description:
      'Day 0 / 3 / 7 after joining a workspace. Source cvl-members, rebuilt nightly by mautic-sync. ' +
      'Intervals are measured from campaign entry, not from the previous send.',
    segmentAlias: 'cvl-members',
    sends: [
      { name: 'Day 0: workspace is live', emailName: 'CVL onboarding 1 — workspace is live', afterDays: 0 },
      { name: 'Day 3: how to read the briefing', emailName: 'CVL onboarding 2 — how to read the briefing', afterDays: 3 },
      { name: 'Day 7: what we cannot see yet', emailName: 'CVL onboarding 3 — what we cannot see yet', afterDays: 7 },
    ],
  },
  {
    // Its own campaign, not a fourth event on the drip above: that one is
    // published with people mid-way through it, and this script never edits a
    // campaign that exists. Created UNPUBLISHED like every campaign here. When
    // the owner publishes it, everyone already in cvl-members enters too and
    // gets it one day later — not only new sign-ups.
    name: 'CVL — Connect Claude (day 1)',
    description:
      'One mail one day after joining a workspace: how to add Convertlyft as a Claude connector. ' +
      'Source cvl-members. Interval measured from campaign entry.',
    segmentAlias: 'cvl-members',
    sends: [
      { name: 'Day 1: connect Claude', emailName: 'CVL onboarding 1b — connect Claude', afterDays: 1 },
    ],
  },
  {
    name: 'CVL — Re-engagement (quiet sites)',
    description:
      "One mail when a member's sites have sent no event for 14 days. The segment is the claim: " +
      'the tracker went quiet, which is not the same as the person losing interest.',
    segmentAlias: 'cvl-quiet-sites',
    sends: [
      { name: 'Send: site has gone quiet', emailName: 'CVL re-engagement — site has gone quiet', afterDays: 0 },
    ],
  },
];

/**
 * "Not found" and "could not look" are DIFFERENT ANSWERS, and collapsing them
 * is how this script creates duplicates.
 *
 * It used to return null for both. Everything here is create-if-absent, so a
 * lookup that failed for any reason read as absent and the next line created a
 * second copy of an object that already existed. MEASURED 2026-08-23: a
 * `--dry-run` against the live instance reported `cvl-waitlist` and
 * `cvl-members` as "would create" while both sat there as ids 1 and 2 — the
 * first two requests after an idle period lose to the container's cold start,
 * and only those two. A real run at that moment would have built two duplicate
 * segments, one of them the entry point of a published drip.
 *
 * So the caller is told which answer it got, and a failed look is fatal to
 * that spec rather than a reason to write.
 */
type Lookup = { ok: true; row: any | null } | { ok: false; error: string };

async function findByAlias(client: MauticClient, path: string, key: string, alias: string): Promise<Lookup> {
  const res = await client.get<any>(`${path}?limit=200`);
  if (!res.ok) return { ok: false, error: res.error };
  const row = Object.values(res.value?.[key] ?? {}).find(
    (r: any) => r.alias === alias || r.name === alias,
  ) as any;
  return { ok: true, row: row ?? null };
}

/** Write the bodies to disk and stop, before any network call. The copy in a
 *  drip is read by strangers and the wrapper is hand-written table HTML, so
 *  "open it in a browser first" needs to be one command, not a scratch file
 *  someone re-derives each time. */
if (process.argv.slice(2).some((a) => a.startsWith('--render'))) {
  const dir = process.argv.slice(2).find((a) => a.startsWith('--render='))?.slice(9) ?? 'scratchpad';
  mkdirSync(dir, { recursive: true });
  for (const spec of EMAILS) {
    const file = `${dir}/${spec.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.html`;
    writeFileSync(file, spec.html);
    console.log(`${file}  ${spec.html.length} bytes  —  ${spec.subject}`);
  }
  process.exit(0);
}

const client = getMauticClient();
if (!client) {
  console.error('mautic-journeys: MAUTIC_URL / MAUTIC_ADMIN_USER / MAUTIC_ADMIN_PASSWORD are not set');
  process.exit(1);
}

const report: Array<Record<string, unknown>> = [];

for (const spec of SEGMENTS) {
  const existing = await findByAlias(client, '/segments', 'lists', spec.alias);
  if (!existing.ok) {
    report.push({ segment: spec.alias, status: 'FAILED', error: `lookup failed: ${existing.error}` });
    continue;
  }
  if (existing.row) {
    const id = existing.row.id;
    if (!updateFilters) {
      report.push({ segment: spec.alias, status: 'exists', id });
      continue;
    }
    if (dryRun) {
      report.push({ segment: spec.alias, status: 'would update filters', id });
      continue;
    }
    const res = await client.patch<any>(`/segments/${id}/edit`, { filters: spec.filters });
    // What Mautic KEPT, not what it was sent (see the email update below).
    const kept = (res.ok ? (res.value?.list?.filters ?? []) : []).map((x: any) => `${x.field} ${x.operator} ${x.properties?.filter ?? x.filter}`);
    const want = spec.filters.map((x: any) => `${x.field} ${x.operator} ${x.properties.filter}`);
    report.push(
      res.ok && JSON.stringify(kept) === JSON.stringify(want)
        ? { segment: spec.alias, status: 'filters updated', id, filters: kept }
        : { segment: spec.alias, status: 'FAILED', id, error: res.ok ? `stored filters ${JSON.stringify(kept)}` : res.error },
    );
    continue;
  }
  if (dryRun) {
    report.push({ segment: spec.alias, status: 'would create' });
    continue;
  }
  const res = await client.post<any>('/segments/new', {
    name: spec.name,
    alias: spec.alias,
    description: spec.description,
    // Inert on its own: a segment sends nothing, and an unpublished one is
    // skipped by mautic:segments:update, so it would show a count of zero
    // forever and read as a broken filter rather than an unbuilt one.
    isPublished: true,
    filters: spec.filters,
  });
  report.push(
    res.ok
      ? { segment: spec.alias, status: 'created (unpublished)', id: res.value?.list?.id }
      : { segment: spec.alias, status: 'FAILED', error: res.error },
  );
}

for (const spec of EMAILS) {
  const existing = await findByAlias(client, '/emails', 'emails', spec.name);
  if (!existing.ok) {
    report.push({ email: spec.name, status: 'FAILED', error: `lookup failed: ${existing.error}` });
    continue;
  }
  if (existing.row) {
    const id = existing.row.id;
    if (!updateHtml) {
      report.push({ email: spec.name, status: 'exists', id });
      continue;
    }
    if (dryRun) {
      report.push({ email: spec.name, status: 'would update', id });
      continue;
    }
    const res = await client.patch<any>(`/emails/${id}/edit`, {
      subject: spec.subject,
      customHtml: spec.html,
      plainText: spec.text,
      replyToAddress: SUPPORT_REPLY_TO,
    });
    if (!res.ok) {
      report.push({ email: spec.name, status: 'FAILED', id, error: res.error });
      continue;
    }
    // The response carries the stored row, so the check is what Mautic KEPT,
    // not what it was sent — a rejected field comes back 200 with the old
    // value, which is the failure mode that looks exactly like success.
    const stored = res.value?.email?.customHtml;
    report.push(
      stored === spec.html
        ? { email: spec.name, status: 'updated', id, bytes: spec.html.length }
        : { email: spec.name, status: 'FAILED', id, error: 'stored html does not match what was sent' },
    );
    continue;
  }
  if (dryRun) {
    report.push({ email: spec.name, status: 'would create', subject: spec.subject });
    continue;
  }
  const res = await client.post<any>('/emails/new', {
    name: spec.name,
    subject: spec.subject,
    customHtml: spec.html,
    plainText: spec.text,
      replyToAddress: SUPPORT_REPLY_TO,
    emailType: 'template',
    isPublished: false,
    fromAddress: 'digest@convertlyft.example',
    fromName: 'Convertlyft',
  });
  report.push(
    res.ok
      ? { email: spec.name, status: 'created (unpublished)', id: res.value?.email?.id }
      : { email: spec.name, status: 'FAILED', error: res.error },
  );
}

for (const spec of CAMPAIGNS) {
  const existing = await findByAlias(client, '/campaigns', 'campaigns', spec.name);
  if (!existing.ok) {
    report.push({ campaign: spec.name, status: 'FAILED', error: `lookup failed: ${existing.error}` });
    continue;
  }
  if (existing.row) {
    report.push({ campaign: spec.name, status: 'exists', id: existing.row.id });
    continue;
  }
  const segment = await findByAlias(client, '/segments', 'lists', spec.segmentAlias);
  if (!segment.ok || !segment.row) {
    report.push({
      campaign: spec.name,
      status: 'FAILED',
      error: segment.ok ? `segment ${spec.segmentAlias} not found` : `lookup failed: ${segment.error}`,
    });
    continue;
  }
  const emails = await client.get<any>('/emails?limit=200');
  if (!emails.ok) {
    report.push({ campaign: spec.name, status: 'FAILED', error: emails.error });
    continue;
  }
  const byName = new Map(Object.values(emails.value?.emails ?? {}).map((e: any) => [e.name, e.id]));
  const events = spec.sends.map((send, i) => {
    const emailId = byName.get(send.emailName);
    return {
      id: `new_${i + 1}`,
      name: send.name,
      type: 'email.send',
      eventType: 'action',
      order: i + 1,
      parent: null,
      properties: { email: emailId, email_type: 'marketing' },
      ...(send.afterDays === 0
        ? { triggerMode: 'immediate' }
        : { triggerMode: 'interval', triggerInterval: send.afterDays, triggerIntervalUnit: 'd' }),
    };
  });
  if (events.some((e) => e.properties.email === undefined)) {
    report.push({ campaign: spec.name, status: 'FAILED', error: 'one of its emails does not exist yet' });
    continue;
  }
  if (dryRun) {
    report.push({ campaign: spec.name, status: 'would create', sends: spec.sends.length });
    continue;
  }
  const res = await client.post<any>('/campaigns/new', {
    name: spec.name,
    description: spec.description,
    isPublished: false,
    lists: [{ id: segment.row.id }],
    events,
  });
  if (!res.ok) {
    report.push({ campaign: spec.name, status: 'FAILED', error: res.error });
    continue;
  }
  // READ BACK THE SCHEDULE. The API accepted a chained graph on the first
  // attempt and stored it flat with the wrong intervals; a 200 here proves the
  // campaign exists, not that it fires when we meant it to.
  const stored = Object.values(res.value?.campaign?.events ?? {}) as any[];
  const got = stored
    .map((e) => (e.triggerMode === 'immediate' ? 0 : Number(e.triggerInterval)))
    .sort((a, b) => a - b);
  const want = spec.sends.map((s) => s.afterDays).sort((a, b) => a - b);
  report.push({
    campaign: spec.name,
    status: JSON.stringify(got) === JSON.stringify(want) ? 'created (unpublished)' : 'FAILED',
    id: res.value?.campaign?.id,
    schedule_days: got,
    ...(JSON.stringify(got) === JSON.stringify(want) ? {} : { error: `schedule is ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}` }),
  });
}

for (const row of report) console.log(JSON.stringify(row));
console.log(JSON.stringify({ dry_run: dryRun, total: report.length, failed: report.filter((r) => String(r.status).includes('FAILED')).length }));
if (report.some((r) => String(r.status).includes('FAILED'))) process.exitCode = 1;
