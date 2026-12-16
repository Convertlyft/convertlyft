/**
 * "EMAIL ME WHEN IT'S READY" — THE FREE SCAN'S ONE EMAIL (SEO-1 story 33, the
 * owner's criterion 4; migration 0207).
 *
 * The free scan page says it is safe to leave, and a person who leaves can
 * type an address to be told when the scan is done. Two halves, one module, so
 * the door and the cron cannot disagree about a row:
 *
 *   requestScanEmail   the door (staging/api/scan-email.mjs, through the bundle
 *                      scripts/build-staging.mjs emits into staging/vendor/db):
 *                      validates, rate-limits and stores the request;
 *   deliverScanEmails  the cron (scripts/scan-report-email.ts, every five
 *                      minutes): asks the crawler about each waiting scan,
 *                      sends ONE email for each finished one, and forgets the
 *                      address in the same statement that records the send.
 *
 * THE RULES, each one the coordinator's (2026-10-04) and each one tested:
 *   - the email goes only to the address typed for that scan, once — the
 *     unique (scan, address) key, and a send that marks the row before it can
 *     be picked up again;
 *   - only when the scan finishes ('done'). A scan that failed, was cancelled
 *     or interrupted, or that the crawler does not know, gets no email and its
 *     row is deleted; one not done within EXPIRE_HOURS is deleted the same way;
 *   - rate-limited per address and per IP, counted on hashes;
 *   - the address is kept only until it is sent (0207's header has the whole
 *     retention), and every row is gone KEEP_HOURS after it was asked for;
 *   - the transactional lane (transactional-email.ts), and nothing in tests:
 *     the provider is injected, and without RESEND_API_KEY the lane refuses.
 *
 * NO UNSUBSCRIBE LINK, for the reason the removed-member notice gives
 * (notice-email-templates.ts): there is no list to leave. The person asked for
 * one email about one scan, it is the only one this address will get, and the
 * footer says exactly that.
 */
import { createHmac } from 'node:crypto';
import type { PgDriver } from './driver';
import type { TransactionalMessage, TransactionalSendResult } from './transactional-email';
import { renderW7Email, W7_LIGHT, type W7Block } from './w7-email';
import { SCAN_ACCOUNT_PENDING } from './owner-words';
import { isFlagOn } from './runtime-flags';
import { dropScanAccountLink, forgetExpiredScanAccountLinks, mintScanAccountLink, SCAN_EMAIL_ACCOUNT_FLAG, scanAccountTokenFor } from './scan-account-link';
import { CONTROL_OR_NEWLINE } from './text-guards';
import { mailDomainRefusal, type MailDns } from './mail-domain';

// CVL-990: the door passes the platform resolver; the bundle (staging/vendor/db) carries it from here.
export { SYSTEM_MAIL_DNS, type MailDns } from './mail-domain';

/** Requests one address may make in a day, across scans. 2, not 3 (CVL-988): one person asks once or twice. */
export const PER_ADDRESS_PER_DAY = 2;
/** Requests one IP may make in an hour, across addresses. */
export const PER_IP_PER_HOUR = 5;
/** Requests the whole door takes in an hour. The two limits above bound one
 *  sender; this bounds many (anyone can start a scan and type any address),
 *  so the lane that also carries sign-in mail cannot be flooded. ponytail: a
 *  fixed ceiling, counted under the per-sender locks so a race can pass it by
 *  a few; a global lock if that ever matters. 10, not 100 (audit 2026-10-10):
 *  a script can send any Origin, so this is the bound on strangers mailed
 *  (240 a day); raise it when real traffic needs it. */
export const SITE_PER_HOUR = 10;
/** A scan not done this long after the request is not going to be: the
 *  longest free scan measured took six minutes. */
export const EXPIRE_HOURS = 2;
/** Every row, whatever happened to it, is gone this long after the request. */
export const KEEP_HOURS = 24;

/** The pages that may ask (0523's CHECK says the same), each the free scan's own page. The email links back to the
 *  one it was asked from. The door takes a page other than /seo-audit only while scan_email_more_pages is on
 *  (CVL-604 PR 6). */
export const SCAN_EMAIL_PAGES = ['/seo-audit', '/agent-readiness', '/webmcp'] as const;
export type ScanEmailPage = (typeof SCAN_EMAIL_PAGES)[number];

/** The free scan's run id: the crawler's uuid. */
const SCAN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Deliberately plain: one @, a dot in the domain, no spaces, at most 254. The
 *  provider is the real validator; this only refuses what cannot be an address. */
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

/** A keyed fingerprint (HMAC-SHA256): what the limits count, never reversible
 *  against a list of addresses without the key (0207). */
export const fingerprint = (key: string, value: string): string => createHmac('sha256', key).update(value).digest('hex');

export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  // CVL-988: `\s` lets every other control character through, and the lane refuses them only at send time.
  return email.length <= 254 && EMAIL_RE.test(email) && !CONTROL_OR_NEWLINE.test(email) ? email : null;
}

/** CVL-988 (incident CVA-233): domains no mail reaches (RFC 2606 and 6761), and the test domains the provider
 *  refuses with a 422. The script that filled the door used them; refused here, they take no row and no budget. */
const NO_MAIL_DOMAINS = ['example.com', 'example.net', 'example.org', 'test.com'];
const NO_MAIL_TLDS = ['example', 'test', 'invalid', 'localhost'];
function isUnmailableDomain(email: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).replace(/\.+$/, '');
  return NO_MAIL_TLDS.includes(domain.slice(domain.lastIndexOf('.') + 1))
    || NO_MAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The mailbox an address reaches, for the limits only (the email goes to the
 *  address as typed): a `+tag` is dropped, and at Gmail the dots too, so
 *  `a.b+1@gmail.com` and `ab+2@googlemail.com` are one mailbox and one
 *  "once". ponytail: plus-tags dropped everywhere (two real addresses that
 *  differ only by one share a limit, the safe direction); other providers'
 *  aliasing is not modelled. */
export function mailbox(email: string): string {
  const at = email.lastIndexOf('@');
  let local = email.slice(0, at).split('+')[0]!;
  let domain = email.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.split('.').join('');
  return (local || email.slice(0, at)) + '@' + domain;
}

export type RequestOutcome =
  | { status: 'queued' }
  | { status: 'already' }
  | { status: 'invalid'; reason: string }
  | { status: 'limited'; retryAfterSeconds: number }
  /** The whole door's hourly ceiling: nothing stored. The door answers this
   *  exactly like 'queued', so the ceiling cannot be seen (or aimed at) from
   *  outside, and logs it. */
  | { status: 'full' };

/**
 * The bucket a rate limit counts an address in. IPv4 as given; IPv6 by its
 * /64, because one connection is routinely handed a whole /64 and a limit per
 * full address would be a limit per request.
 */
export function ipBucket(ip: string): string {
  const raw = (ip || 'unknown').trim().toLowerCase();
  if (!raw.includes(':')) return raw;
  const [head, tail] = raw.split('::');
  const left = head ? head.split(':') : [];
  const right = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Store one request. `ip` is whatever the platform says the caller is; only a
 * hash of its bucket is kept. Never throws for bad input — it says why.
 *
 * ONE TRANSACTION, LOCKED PER IP AND PER ADDRESS. Read-then-insert without a
 * lock lets a burst of parallel requests all read a count under the limit and
 * all insert; the advisory locks serialise the requests that share a bucket,
 * so the counts they read are the counts they write against.
 *
 * NO ORACLE. Asking again for a scan and an address already asked for answers
 * 'queued', like a new request — and the IP limit is checked first — so the
 * answer cannot be used to learn which addresses asked for a shared scan.
 */
const IP_HOUR_SQL = `select count(*)::int as n from scan_report_emails
  where ip_hash = $1 and requested_at > now() - interval '1 hour'`;

export async function requestScanEmail(
  db: PgDriver,
  input: { scanId: unknown; email: unknown; ip: string; hashKey: string | undefined; page?: unknown; mailDns?: MailDns },
): Promise<RequestOutcome> {
  if (typeof input.scanId !== 'string' || !SCAN_ID_RE.test(input.scanId)) {
    return { status: 'invalid', reason: 'That does not look like a scan.' };
  }
  const scanId = input.scanId.toLowerCase();
  const email = normaliseEmail(input.email);
  if (!email) return { status: 'invalid', reason: 'That does not look like an email address.' };
  if (isUnmailableDomain(email)) return { status: 'invalid', reason: 'That address cannot receive email: example and test domains never do.' };
  const page = input.page === undefined ? '/seo-audit' : input.page;
  if (!(SCAN_EMAIL_PAGES as readonly unknown[]).includes(page)) return { status: 'invalid', reason: 'That page cannot ask for an email.' };
  if (!input.hashKey) throw new Error('scan-report-email: no fingerprint key');
  const emailHash = fingerprint(input.hashKey, mailbox(email));
  const ipHash = fingerprint(input.hashKey, ipBucket(input.ip));
  // CVL-990: can the domain receive mail? A network lookup, so only for a caller still under its IP limit (read here,
  // then again under the lock below), and outside the transaction, so no lock or connection waits on DNS. A refusal
  // stores nothing: like an example.com address, it spends none of the hourly or daily counts.
  if (input.mailDns) {
    const [byIp] = await db.query<{ n: number }>(IP_HOUR_SQL, [ipHash]);
    if ((byIp?.n ?? 0) >= PER_IP_PER_HOUR) return { status: 'limited', retryAfterSeconds: 3600 };
    const reason = await mailDomainRefusal(email.slice(email.lastIndexOf('@') + 1).replace(/\.+$/, ''), input.mailDns);
    if (reason) return { status: 'invalid', reason };
  }

  return db.transaction(async (tx) => {
    // The same order in every request, so two requests cannot deadlock.
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`scan-email-ip:${ipHash}`]);
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`scan-email-to:${emailHash}`]);

    const [byIp] = await tx.query<{ n: number }>(IP_HOUR_SQL, [ipHash]);
    if ((byIp?.n ?? 0) >= PER_IP_PER_HOUR) return { status: 'limited', retryAfterSeconds: 3600 } as const;

    const existing = await tx.query<{ id: string }>(
      'select id from scan_report_emails where scan_id = $1 and email_hash = $2',
      [scanId, emailHash],
    );
    if (existing.length > 0) return { status: 'queued' } as const;

    const [byEmail] = await tx.query<{ n: number }>(
      `select count(*)::int as n from scan_report_emails
        where email_hash = $1 and requested_at > now() - interval '1 day'`,
      [emailHash],
    );
    if ((byEmail?.n ?? 0) >= PER_ADDRESS_PER_DAY) return { status: 'limited', retryAfterSeconds: 86_400 } as const;

    // CVL-988: THE WHOLE DOOR'S BUDGET LAST. One sender's limits are answered first, and a request refused anywhere
    // stores nothing, so it spends none of the hour: one script fills only its own share, never real visitors'.
    const [all] = await tx.query<{ n: number }>(
      `select count(*)::int as n from scan_report_emails where requested_at > now() - interval '1 hour'`,
    );
    if ((all?.n ?? 0) >= SITE_PER_HOUR) return { status: 'full' } as const;

    await tx.exec(
      `insert into scan_report_emails (scan_id, email, email_hash, ip_hash, page)
       values ($1, $2, $3, $4, $5)
       on conflict (scan_id, email_hash) do nothing`,
      [scanId, email, emailHash, ipHash, page],
    );
    return { status: 'queued' } as const;
  });
}

/** What the crawler says about one scan, read by the cron. Numbers are the
 *  crawler's own; null where it did not say. */
export interface ScanState {
  status: 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'missing';
  /** The site, as the crawler stored the start URL. */
  startUrl: string | null;
  /** Documents the scan opened. */
  pagesOpened: number | null;
  /** Distinct kinds of issue found, and how many of them are critical. */
  findings: number | null;
  critical: number | null;
}

export interface DeliverDeps {
  /** The crawler's answer for one scan; throw when it could not be asked. */
  readScan: (scanId: string) => Promise<ScanState>;
  send: (message: TransactionalMessage) => Promise<TransactionalSendResult>;
  /** Where the result link points, e.g. https://convertlyft.example. */
  origin: string;
  log?: (line: string) => void;
  /** Waits between sends; tests pass a no-op. */
  pause?: (ms: number) => Promise<void>;
  /** CVL-567: the secret each email's account-link token is derived with (scanAccountTokenFor). Absent, no link. */
  linkKey?: string;
}

/** The gap between two sends in one pass. */
export const SEND_GAP_MS = 600;

const STATUSES = new Set(['running', 'done', 'failed', 'cancelled', 'interrupted']);

/**
 * The crawler's GET /api/crawl/status payload, reduced to what the email may
 * say. A status this module does not know is read as still running: the
 * request then waits, and the 2-hour expiry deletes it, rather than a renamed
 * status deleting every request at once.
 */
export function scanStateFromStatus(payload: unknown): ScanState {
  const body = (payload ?? {}) as { run?: { status?: unknown; startUrl?: unknown }; documents?: unknown; issues?: unknown };
  const run = body.run ?? {};
  const issues = Array.isArray(body.issues) ? (body.issues as Array<{ severity?: unknown }>) : null;
  return {
    status: typeof run.status === 'string' && STATUSES.has(run.status) ? (run.status as ScanState['status']) : 'running',
    startUrl: typeof run.startUrl === 'string' ? run.startUrl : null,
    pagesOpened: typeof body.documents === 'number' ? body.documents : null,
    findings: issues ? issues.length : null,
    critical: issues ? issues.filter((i) => i.severity === 'critical').length : null,
  };
}

/** A crawler answering 404 has no such scan: 'missing'. Anything else is
 *  "could not ask" — rethrown, and the request waits for the next pass. */
export function scanStateFromError(error: unknown): ScanState {
  // Missing only when the crawler itself says so: a 404 from a proxy or a
  // wrong base URL would otherwise delete every waiting request as "missing".
  const e = error as { status?: unknown; message?: unknown } | null;
  if (e?.status === 404 && typeof e.message === 'string' && e.message.startsWith('Run not found:')) {
    return { status: 'missing', startUrl: null, pagesOpened: null, findings: null, critical: null };
  }
  throw error;
}

export interface DeliverCounts {
  waiting: number;
  sent: number;
  failed: number;
  /** The provider refused the address itself: never retried. */
  rejected: number;
  dropped: number;
  expired: number;
  swept: number;
  unread: number;
}

/** How a pass is recorded (job_runs; cron-health alerts on 3 failed passes in 24 hours): failed when somebody may
 *  still be owed their email, after a crash, a send that failed or a scan the crawler would not answer for. CVL-988:
 *  an address the provider refused is not one of them; that row is over, and the pass carried on past it. */
export function scanPassOutcome(counts: DeliverCounts | null, crashed: string | null): 'ok' | 'failed' {
  return crashed || (counts?.failed ?? 0) + (counts?.unread ?? 0) > 0 ? 'failed' : 'ok';
}

/**
 * The retention deletes of 0207: unsent requests older than EXPIRE_HOURS, and
 * every row older than KEEP_HOURS. Its own function so the cron runs it even
 * on a pass that cannot send (no provider key, no crawler credentials).
 */
export async function forgetExpiredScanEmails(db: PgDriver): Promise<{ expired: number; swept: number }> {
  const expired = await db.query<{ id: string }>(
    `delete from scan_report_emails
      where sent_at is null and requested_at < now() - make_interval(hours => $1::int)
      returning id`,
    [EXPIRE_HOURS],
  );
  const swept = await db.query<{ id: string }>(
    `delete from scan_report_emails where requested_at < now() - make_interval(hours => $1::int) returning id`,
    [KEEP_HOURS],
  );
  return { expired: expired.length, swept: swept.length };
}

/**
 * One pass of the cron. Sends at most one email per waiting row, and only for
 * a scan the crawler reports done.
 */
export async function deliverScanEmails(db: PgDriver, deps: DeliverDeps): Promise<DeliverCounts> {
  const log = deps.log ?? (() => {});
  const counts: DeliverCounts = { waiting: 0, sent: 0, failed: 0, rejected: 0, dropped: 0, expired: 0, swept: 0, unread: 0 };

  // Retention first, so a pass that fails later still forgot what it must. CVL-567: expired account links too, flag
  // on or off (a link sent before the flag went off still expires).
  Object.assign(counts, await forgetExpiredScanEmails(db));
  await forgetExpiredScanAccountLinks(db);
  // CVL-567: each email also carries a link that opens a free account for its address, only while the flag is on and
  // the job holds the key its tokens are derived with.
  const accountLinks = Boolean(deps.linkKey) && (await isFlagOn(db, SCAN_EMAIL_ACCOUNT_FLAG));

  const waiting = await db.query<{ id: string; scan_id: string; email: string; page: ScanEmailPage }>(
    `select id, scan_id, email, page from scan_report_emails
      where sent_at is null and email is not null
      order by requested_at limit 200`,
  );
  counts.waiting = waiting.length;

  // One crawler read per scan, however many addresses wait on it.
  const states = new Map<string, ScanState | null>();
  for (const row of waiting) {
    if (!states.has(row.scan_id)) {
      try {
        states.set(row.scan_id, await deps.readScan(row.scan_id));
      } catch (err) {
        states.set(row.scan_id, null);
        log(`scan-report-email: could not read scan ${row.scan_id}: ${(err as Error).message}`);
      }
    }
    const state = states.get(row.scan_id);
    if (!state) { counts.unread += 1; continue; }
    if (state.status === 'running') continue;
    if (state.status !== 'done') {
      // Not a finished scan, and never going to be: no email, and no address.
      await db.exec('delete from scan_report_emails where id = $1', [row.id]);
      counts.dropped += 1;
      continue;
    }

    // CLAIMED, AND THE ADDRESS TAKEN OFF THE ROW, IN ONE STATEMENT, before it
    // is sent. Two overlapping passes cannot both send (the first to stamp
    // `sent_at` owns the row, the row lock holds the second), and from here
    // the address lives only in this pass's memory: a pass that dies before
    // the send leaves no address behind.
    const claimed = await db.query<{ email: string }>(
      `with c as (
         select id, email from scan_report_emails
          where id = $1 and sent_at is null and email is not null
          for update
       )
       update scan_report_emails t set sent_at = now(), email = null
         from c where t.id = c.id
       returning c.email`,
      [row.id],
    );
    if (claimed.length === 0) continue;
    const to = claimed[0]!.email;
    // CVL-567: minted here and only here, bound to this address and scan, one token per row (the same on a retry);
    // dropped below only when the provider refuses the address. A mint that fails costs the link, never the email.
    const token = accountLinks
      ? await mintScanAccountLink(db, to, row.scan_id, scanAccountTokenFor(deps.linkKey!, row.id)).catch((err: unknown) => {
        log(`scan-report-email: no account link for ${row.id}: ${(err as Error)?.message ?? err}`);
        return null;
      })
      : null;

    const message = renderScanReportEmail({
      to,
      startUrl: state.startUrl,
      link: `${deps.origin.replace(/\/$/, '')}${row.page}?scan=${encodeURIComponent(row.scan_id)}`,
      pagesOpened: state.pagesOpened,
      findings: state.findings,
      critical: state.critical,
      page: row.page,
      accountLink: token ? `${deps.origin.replace(/\/$/, '')}/app/#/auth?scan_account=${token}` : null,
    });
    let result: TransactionalSendResult;
    // The same key on every try of this row: if the provider took a send whose
    // answer was lost, the retry gets that answer back, not a second email.
    message.idempotencyKey = `scan-report-email/${row.id}`;
    try { result = await deps.send(message); } catch (err) { result = { ok: false, error: String((err as Error)?.message ?? err) }; }
    if (result.ok) {
      await db.exec(
        `update scan_report_emails set outcome = 'sent', provider_id = $2, last_error = null where id = $1`,
        [row.id, result.id],
      );
      counts.sent += 1;
    } else if (result.permanent) {
      // The provider refused the ADDRESS (not a bad minute): retrying cannot
      // help, so it stays off the row and the request is over.
      await db.exec(
        `update scan_report_emails set outcome = 'rejected', last_error = $2 where id = $1`,
        [row.id, result.error.slice(0, 300)],
      );
      counts.rejected += 1;
      if (token) await dropScanAccountLink(db, token);
      log(`scan-report-email: the provider refused the address for ${row.id}: ${result.error}`);
    } else {
      // NOT DELIVERED: the address goes back, unclaimed, so the next pass
      // tries again — until the 2-hour expiry deletes the request. A provider
      // having a bad minute must not cost the person their one email.
      await db.exec(
        `update scan_report_emails set sent_at = null, email = $2, outcome = 'failed', last_error = $3 where id = $1`,
        [row.id, to, result.error.slice(0, 300)],
      );
      counts.failed += 1;
      // The link stays: this send may have arrived with its answer lost, and the retry carries the same link.
      log(`scan-report-email: send failed for ${row.id}, it waits for the next pass: ${result.error}`);
    }
    // The transactional provider's own rate limit (a few a second): sends are
    // spaced, never fired in a burst.
    await (deps.pause ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(SEND_GAP_MS);
  }
  return counts;
}

export interface ScanReportEmailInput {
  to: string;
  startUrl: string | null;
  link: string;
  pagesOpened: number | null;
  findings: number | null;
  critical: number | null;
  /** The page it was asked from; /seo-audit when not given. */
  page?: ScanEmailPage;
  /** CVL-567: the link that opens a free account for this address, or null/absent (the email is then as before). */
  accountLink?: string | null;
}

function hostOf(startUrl: string | null): string | null {
  if (!startUrl) return null;
  try { return new URL(startUrl).host; } catch { return null; }
}

/**
 * The one email. Every number in it is the crawler's, and a number it did not
 * give is left out of the sentence rather than written as zero.
 */
/** The sign-up link for this report: /start on the report's origin, with its scan id when the report link has one. */
function startHref(link: string): string {
  const url = new URL(link);
  const scan = url.searchParams.get('scan');
  return `${url.origin}/start${scan ? `?scan=${encodeURIComponent(scan)}` : ''}`;
}

export function renderScanReportEmail(input: ScanReportEmailInput): TransactionalMessage {
  const host = hostOf(input.startUrl);
  const page = input.page ?? '/seo-audit';
  // CVL-604 PR 6: /agent-readiness and /webmcp show what the scan found about AI agents, not the SEO issues, so their
  // email says only the pages it opened.
  const seo = page === '/seo-audit';
  // The host stays out of the subject: whoever starts a scan chooses it, and a
  // subject line is shown unframed. The body names it, escaped by renderW7Email.
  const subject = seo ? 'Your free SEO scan is ready' : 'Your free scan is ready';
  const facts: string[] = [];
  if (input.pagesOpened !== null) facts.push(input.pagesOpened === 1 ? 'It opened 1 page' : `It opened ${input.pagesOpened} pages`);
  if (seo && input.findings !== null) {
    const kinds = input.findings === 1 ? '1 kind of issue' : `${input.findings} kinds of issue`;
    const crit = input.critical ? `, ${input.critical} of them critical` : '';
    facts.push(`${facts.length ? 'found' : 'It found'} ${kinds}${crit}`);
  }
  const blocks: W7Block[] = [
    { kind: 'heading', text: host ? `The scan of ${host} has finished` : 'Your scan has finished' },
    ...(facts.length ? [{ kind: 'lead' as const, text: `${facts.join(' and ')}.` }] : []),
    // CVL-567: the account link first, while the flag is on, in the owner's words (Q4, SCAN_ACCOUNT_PENDING).
    ...(input.accountLink ? [
      { kind: 'button' as const, label: SCAN_ACCOUNT_PENDING.emailButton, href: input.accountLink },
      { kind: 'note' as const, text: SCAN_ACCOUNT_PENDING.emailLine },
    ] : []),
    { kind: 'button', label: 'See the result', href: input.link },
    { kind: 'note', text: 'The result stays at that link, and you can share it.' },
    // CVL-508: the free scan reads a few pages; the next step is the whole site.
    // Owner decision 2026-10-27: carries the scan (?scan=), as the page's own sign-up buttons do.
    { kind: 'link', label: 'Crawl your whole site free', href: startHref(input.link) },
  ];
  const rendered = renderW7Email({
    subject,
    palette: W7_LIGHT,
    blocks,
    // CVL-567: with the account link the address is kept beside it (0540), so the footer no longer says it was deleted.
    footerNote: input.accountLink
      ? `Someone asked on convertlyft.example${page} for this scan's result to be sent to this address. We will not email it about this scan again.`
      : `Someone asked on convertlyft.example${page} for this scan's result to be sent to this address. We will not email it about this scan again, and the address was deleted once this was sent.`,
    unsubscribeUrl: null,
  });
  return { to: input.to, subject: rendered.subject, text: rendered.text, html: rendered.html };
}
