/**
 * Token expiry is never silent — Agent Surface S4 (decision D22 / P7, approved
 * by the owner 2026-10-08: emails 14 days and 1 day before expiry, and
 * `token_expired` with a renewal link).
 *
 * Two halves, one renewal link:
 *  - the refusal an expired token gets on every door (`TOKEN_EXPIRED_MESSAGE`,
 *    read by both principal resolvers);
 *  - the warning emails, sent by the hourly token-expiry-email cron
 *    (scripts/token-expiry-email.ts) and recorded in 0242's
 *    `api_token_expiry_warnings` so none is sent twice.
 *
 * Tokens minted by the OAuth sign-in are named "<app> (connected app)"
 * (apps/mcp-server/lib/oauth/token.ts `connectionName`). There is no refresh
 * token (D15), so for those the fix is to connect the app again, and the email
 * says so instead of telling the person to make a token by hand.
 */
import type { PgDriver } from './driver';
import type { TransactionalMessage, TransactionalSendResult } from './transactional-email';
import { renderW7Email, W7_LIGHT, type W7Block } from './w7-email';
import { zoneParts } from './workspace-timezone';
import { siteLabel } from './site-label';

/** Where a person makes a new token or sees their connected apps. */
export const TOKEN_RENEW_URL = 'https://convertlyft.example/app/#/developer';

/** The `error` of a `token_expired` refusal, on REST and on MCP. */
export const TOKEN_EXPIRED_MESSAGE =
  `This Convertlyft token has expired. Make a new one at ${TOKEN_RENEW_URL} and use it in place of this one. `
  + 'If an AI app connected for you, connect it to Convertlyft again and sign in.';

export type ExpiryWarning = '14d' | '1d';

const CONNECTED_APP = ' (connected app)';

export interface TokenExpiryEmailInput {
  to: string;
  tokenName: string;
  /** The site's host, or the workspace name when it has no site address. */
  site: string;
  expiresAt: string;
  warning: ExpiryWarning;
  /** The site's report zone: the email's day and time are on its clock (TZ-1). UTC when absent. */
  zone?: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "22 October 2026", the site's day (TZ-1: its report zone) — the same day for every reader of the email. */
function day(d: Date, zone: string): string {
  const p = zoneParts(d, zone);
  return `${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
}

/** "Thursday 22 October 2026 at 16:00", on the site's clock. */
function moment(d: Date, zone: string): string {
  const p = zoneParts(d, zone);
  return `${WEEKDAYS[p.weekday]} ${day(d, zone)} at ${p.hhmm}`;
}

/** The one email for one token and one warning. */
export function renderTokenExpiryEmail(input: TokenExpiryEmailInput): TransactionalMessage {
  const expires = new Date(input.expiresAt);
  const app = input.tokenName.endsWith(CONNECTED_APP) ? input.tokenName.slice(0, -CONNECTED_APP.length) : null;
  const what = app ? `connection "${app}"` : `token "${input.tokenName}"`;
  const zone = input.zone ?? 'UTC';
  const when = input.warning === '1d' ? `within a day, on ${day(expires, zone)}` : `on ${day(expires, zone)}`;
  const subject = `Your Convertlyft ${what} expires ${when}`;
  const blocks: W7Block[] = [
    { kind: 'heading', text: app ? `${app} will lose its access to Convertlyft` : `Your token "${input.tokenName}" is about to expire` },
    {
      kind: 'lead',
      text: `It gives access to the Convertlyft workspace for ${input.site}. It stops working on ${moment(expires, zone)}, `
        + 'and anything still using it after that will be refused.',
    },
    { kind: 'fact', label: app ? 'Connected app' : 'Token', value: app ?? input.tokenName },
    { kind: 'fact', label: 'Site', value: input.site },
    { kind: 'fact', label: 'Stops working', value: moment(expires, zone) },
    {
      kind: 'lead',
      text: app
        ? `To keep it working, open ${app} and connect ${app} to Convertlyft again. You will be asked to sign in, and that makes a new connection.`
        : 'To keep it working, make a new token in your API settings and put it where this one is used. Then you can revoke the old one.',
    },
    { kind: 'button', label: 'Open API settings', href: TOKEN_RENEW_URL },
  ];
  const rendered = renderW7Email({
    subject,
    site: input.site,
    palette: W7_LIGHT,
    blocks,
    footerNote: 'You are getting this because you made this token or connected this app. We email the person who made a token 14 days and 1 day before it expires, and not otherwise.',
    unsubscribeUrl: null,
  });
  return { to: input.to, subject: rendered.subject, text: rendered.text, html: rendered.html };
}

export interface ExpiryDeps {
  send: (message: TransactionalMessage) => Promise<TransactionalSendResult>;
  now?: Date;
  log?: (line: string) => void;
  /** Waits between sends; tests pass a no-op. */
  pause?: (ms: number) => Promise<void>;
}

export interface ExpiryCounts { due: number; sent: number; failed: number; rejected: number }

/** The gap between two sends in one pass (the provider's own rate limit). */
export const SEND_GAP_MS = 600;

/**
 * One pass: every warning due now (0242's `token_expiry_warnings_due`) is
 * CLAIMED by inserting its row before the send, so two overlapping passes
 * cannot both send it. A send that failed gives the claim back for the next
 * pass; one the provider refused for the address stays recorded and is over.
 */
export async function sendTokenExpiryWarnings(db: PgDriver, deps: ExpiryDeps): Promise<ExpiryCounts> {
  const now = deps.now ?? new Date();
  const log = deps.log ?? (() => {});
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const counts: ExpiryCounts = { due: 0, sent: 0, failed: 0, rejected: 0 };

  const due = await db.query<{
    token_id: string; token_name: string; expires_at: string | Date;
    workspace_name: string; site_url: string | null; email: string; warning: ExpiryWarning;
  }>('select * from token_expiry_warnings_due($1)', [now.toISOString()]);
  counts.due = due.length;

  for (const row of due) {
    // CVL-396: read the site's clock BEFORE the claim. The job's login (cvl_cron) may not read
    // api_tokens; a throw after the claim left the warning claimed and never sent. Unreadable → UTC.
    const zone = await db.query<{ tz: string }>(
      'select w.report_timezone tz from api_tokens t join workspaces w on w.id = t.workspace_id where t.id = $1', [row.token_id],
    ).then((r) => r[0]?.tz ?? 'UTC', () => 'UTC');
    const claimed = await db.query(
      `insert into api_token_expiry_warnings (token_id, warning) values ($1, $2)
       on conflict do nothing returning token_id`,
      [row.token_id, row.warning],
    );
    if (claimed.length === 0) continue;

    const message = renderTokenExpiryEmail({
      to: row.email,
      tokenName: row.token_name,
      site: siteLabel({ name: row.workspace_name, site_url: row.site_url }),
      expiresAt: new Date(row.expires_at).toISOString(),
      warning: row.warning,
      zone,
    });
    // Same key on every try: a send whose answer was lost is not a second email.
    message.idempotencyKey = `token-expiry/${row.token_id}/${row.warning}`;
    let result: TransactionalSendResult;
    try { result = await deps.send(message); } catch (err) { result = { ok: false, error: String((err as Error)?.message ?? err) }; }

    if (result.ok) {
      await db.exec(
        `update api_token_expiry_warnings set outcome = 'sent', provider_id = $3, last_error = null
          where token_id = $1 and warning = $2`,
        [row.token_id, row.warning, result.id],
      );
      counts.sent += 1;
    } else if (result.permanent) {
      await db.exec(
        `update api_token_expiry_warnings set outcome = 'rejected', last_error = $3
          where token_id = $1 and warning = $2`,
        [row.token_id, row.warning, result.error.slice(0, 300)],
      );
      counts.rejected += 1;
      log(`token-expiry-email: the provider refused the address for token ${row.token_id}: ${result.error}`);
    } else {
      await db.exec('delete from api_token_expiry_warnings where token_id = $1 and warning = $2', [row.token_id, row.warning]);
      counts.failed += 1;
      log(`token-expiry-email: send failed for token ${row.token_id}, it waits for the next pass: ${result.error}`);
    }
    await pause(SEND_GAP_MS);
  }
  return counts;
}
