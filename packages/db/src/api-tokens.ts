import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { secretKeyMatches } from './keys';
import { captureSignalThrottled } from './server-errors';

/**
 * Personal access tokens — the credential an integration or an agent holds
 * (CVL-172, phase 1 of CVL-171).
 *
 * SHAPE: `cvl_pat_<token_id>_<secret>`, token_id 12 hex, secret 64 hex.
 *   - the prefix is unique so secret scanners have a keyword anchor to match;
 *     a bare hex run matches half the internet.
 *   - the token_id is stored in the clear: it authenticates nothing, it makes
 *     the lookup one indexed read, and it lets an audit row name the
 *     credential without holding it.
 *   - only sha256(secret) is stored, the same decision 0032 made for the
 *     workspace secret key, compared through that module's constant-time
 *     helper.
 *
 * A token can never out-reach its creator: scope is checked here, membership
 * is checked by the caller (apps/web/lib/principal.ts), and both must pass.
 *
 * NOTHING IN THIS MODULE PUTS A SECRET IN AN ERROR. Verification returns a
 * reason word, never the value it was handed — a thrown string ends up in a
 * log, and a log is the one place a credential must never reach.
 */

/**
 * WHAT THESE FUNCTIONS ACTUALLY NEED: a way to run a statement. Nothing here
 * opens a transaction and nothing here closes a pool.
 *
 * Declared narrowly rather than taking the full `PgDriver` because the callers
 * are two services with genuinely different relationships to the connection.
 * `apps/mcp-server` owns its pool and hands over a complete driver.
 * `apps/connect-server` deliberately declares a driver WITHOUT `close`
 * (`lib/connections-store.ts` says why: it does not own the pool lifecycle, the
 * server does) — and demanding `close()` here made the token-management routes
 * untypeable in the one service that mints tokens.
 *
 * Narrowing a parameter is safe for every existing caller: a full `PgDriver`
 * still satisfies this, so nothing that compiled before stops compiling. It is
 * the honest signature — a function that cannot close a pool should not be able
 * to ask for one.
 */
export interface TokenStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

export const PAT_PREFIX = 'cvl_pat_';
export const DEFAULT_TOKEN_DAYS = 90;
/** GitHub's fine-grained ceiling. An unbounded token is one nobody revokes. */
export const MAX_TOKEN_DAYS = 366;
/** Long enough for "Nightly CI check — reports only, staging"; short enough
 *  that the name is a label rather than a payload. */
export const MAX_TOKEN_NAME = 120;

/**
 * What marks a credential minted by the OAuth door (apps/mcp-server
 * lib/oauth/token.ts) rather than pasted from the Developer page. Only that
 * door writes it; a person who names their own token this way only narrows
 * what that token sees (D27: OAuth sees the picked workspace only), so the
 * marker can be wrong in the safe direction and never in the other.
 */
export const CONNECTED_APP_SUFFIX = ' (connected app)';
export function isConnectedAppToken(name: string): boolean {
  return name.endsWith(CONNECTED_APP_SUFFIX);
}

/**
 * The vocabulary, fixed by CVL-171. No slice may extend it: a scope added
 * later than the credential that should have carried it forces every issued
 * token to be re-minted, which is why the phase-3 write scopes are declared
 * here now and refused at the route until their tools exist.
 */
export const API_SCOPES = [
  'workspaces:read',
  'reports:read',
  'sessions:read',
  'replays:read',
  'issues:read',
  'board:read',
  'changes:read',
  'changes:write',
  'proposals:read',
  'proposals:write',
  'operator:run',
  // CVL-199 / S23. Added AFTER the eleven this list was fixed at, and the
  // header above says why that is normally forbidden: a scope added later than
  // the credential that should have carried it forces every issued token to be
  // re-minted. That cost was MEASURED against production before this line was
  // written rather than argued about — 2 tokens exist, one of them the
  // published demo, none holding a write scope. The re-mint is one token, and
  // the alternative was a ledger reachable only by widening `reports:read` to
  // cover a workspace's own conclusions about its business.
  'memory:read',
  'memory:write',
  // Errors room Task 15 (spec §7.4, plan correction C6): the owner's own agent saying a fix shipped
  // (`cvl_error_fix_shipped`), which starts the "stayed fixed" clock. Appended, like the two above, so
  // no scope before it moves in the published order; a token minted before today simply lacks it.
  'issues:write',
  // The crawl API (2026-10-06): start a crawl of any public URL. Its own scope
  // rather than operator:run, because operator:run also spends the model
  // budget through Ask, and a connected app the owner let "start crawls" must
  // not thereby be able to do that. Appended, like the three above.
  'crawl:run',
  // SEO room rebuild (2026-10-07): the room's FREE writes through MCP and REST —
  // track keywords, pin or dismiss a competitor, act on an opportunity, mark not
  // money, map a keyword to a page, add keywords. Opt-in, offered like crawl:run.
  // Paid steps are never executed under it: they become proposals. Appended.
  'seo:write',
  // Page types (epic slice PT19): set what the site's pages are, and make or remove the owner's page
  // type rules. Opt-in, offered like seo:write; exercised under the tasks right. It changes how pages
  // are grouped in reports, never the site. Appended.
  'pages:write',
  // CVL-388 S9: mark a to-do (Later, Not a problem, I fixed it, back to To do) through
  // cvl_todo_mark. Never Confirmed fixed or Came back: those are the to-do engine's. Opt-in, exercised
  // under the tasks right, as the What to do room's buttons are. Appended.
  'board:write',
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

/**
 * CVL-770 S24 (S2b): scopes ONLY 0560's ask_mint_press_credential writes, on a press token (api_tokens CHECK
 * api_tokens_funnels_write_press_only). Not in API_SCOPES, so nothing publishes, offers or grants them (the capabilities
 * route, the tokens route, OAuth's scopes_supported and consent); every mint path refuses them (assertScopes:
 * press_only_scope; OAuth and the connect token route refuse them as unknown).
 */
export const PRESS_ONLY_SCOPES = ['funnels:write'] as const;

/** Single source for "does this scope write" — a credential's role ceiling
 *  (principal.ts), a device code's grant ceiling (device-codes.ts, CVL-175)
 *  and the demo token's no-write guarantee (seed-demo.ts, CVL-177) all gate
 *  on this, so the vocabulary can only drift in one place. */
export function isWriteScope(scope: ApiScope): boolean {
  return scope.endsWith(':write') || scope === 'operator:run' || scope === 'crawl:run';
}

export interface ApiTokenRow {
  id: string;
  workspace_id: string;
  created_by: string;
  name: string;
  token_id: string;
  secret_hash: string;
  scopes: ApiScope[];
  /** CVL-177. Marks the one published demo token — `principal.ts` reads this
   *  to swap the credential's audit prefix from `pat:` to `demo:`, which is
   *  what routes its traffic to the demo quota buckets instead of a
   *  tenant's. A write scope can never reach this row: see the migration's
   *  `api_tokens_demo_no_write_scope` check. */
  is_demo: boolean;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /**
   * The member's "something is wrong with this credential" (0127). Null on
   * every token that has not been reported.
   *
   * NOT read by `verifyApiToken`, and that is the contract rather than an
   * omission: a flag is a member telling the owner to look, and a member is
   * read-only. If flagging could stop a credential working, it would be revoke
   * under another name and the role rule would be back to a list of
   * exceptions. Only `revoked_at` and `expires_at` end a token's life.
   */
  flagged_at: string | null;
  flagged_by: string | null;
  /**
   * CVL-648 (0534): the Ask step this token was minted for, set only by ask_mint_step_credential. Not null = a step
   * credential: never listed or revoked through the owner's token routes; the MCP door refuses it once its creator
   * lacks ai_spend. Read by verifyApiToken only.
   */
  ask_step_id?: string | null;
  /** CVL-770 S24 (0560): the change card a press token was minted for; set only by ask_mint_press_credential. */
  ask_press_id?: string | null;
  flagged_reason: string | null;
}

/** What the dashboard may see: everything except the digest. */
export type PublicApiToken = Omit<ApiTokenRow, 'secret_hash'>;

export interface MintedApiToken {
  row: PublicApiToken;
  /** The only time the plaintext exists. Not recoverable afterwards. */
  token: string;
}

/** 'suspended' (0259, admin A7): the token is sound but its account is suspended — a 403, not a 401. */
/** What a REST or MCP caller is told when its account is suspended (0259). */
export const ACCOUNT_SUSPENDED_MESSAGE =
  'This account is suspended by Convertlyft, so this token is refused. Write to support@convertlyft.example to find out why.';

export type ApiTokenFailure = 'malformed' | 'unknown' | 'revoked' | 'expired' | 'suspended';

/**
 * The verified token, WITHOUT the digest. `secret_hash` has done its only job
 * by the time a verdict exists, and every field that leaves this module is one
 * a caller can log, serialise or put in an error body.
 */
export type ApiTokenVerdict =
  | { ok: true; token: PublicApiToken }
  | { ok: false; reason: ApiTokenFailure };

const TOKEN_PATTERN = /^cvl_pat_([0-9a-f]{12})_([0-9a-f]{64})$/;
const TOUCH_INTERVAL_MS = 60_000;

export function looksLikePat(value: string): boolean {
  return value.startsWith(PAT_PREFIX);
}

/**
 * The token_id embedded in a presented PAT string, with NO secret check and
 * NO database lookup — CVL-174's audit trail needs an identity to log for a
 * credential `resolvePrincipal` refused before it existed as a `PrincipalResult`
 * (wrong scope, revoked, expired), and `token_id` is stored in the clear
 * exactly so a row can name a credential without holding or verifying it.
 * Returns null for anything that does not even parse as the shape.
 */
export function patTokenId(presented: string): string | null {
  return TOKEN_PATTERN.exec(presented)?.[1] ?? null;
}

/**
 * CVL-770 S24: the presented PAT's public id and its secret's stored digest, or null when it does not parse. For the
 * press token check (ask-press.ts), which needs both: the public 12-hex id alone opens nothing (0560).
 */
export function presentedTokenParts(presented: string): { tokenId: string; secretHash: string } | null {
  const match = TOKEN_PATTERN.exec(presented);
  return match ? { tokenId: match[1]!, secretHash: hashSecret(match[2]!) } : null;
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Validates + dedupes against the fixed vocabulary. Exported so a second
 *  scope-collecting credential (device-codes.ts's request step, CVL-175)
 *  validates against the same rule rather than a re-implementation. */
export function assertScopes(scopes: readonly string[]): ApiScope[] {
  if (scopes.length === 0) {
    throw new Error('a token with no scope can read nothing — pick at least one');
  }
  for (const scope of scopes) {
    if ((PRESS_ONLY_SCOPES as readonly string[]).includes(scope)) {
      throw new Error(`press_only_scope: ${scope} is held only by a token Ask mints for one pressed change`);
    }
    if (!(API_SCOPES as readonly string[]).includes(scope)) {
      throw new Error(`unknown scope: ${scope}`);
    }
  }
  return [...new Set(scopes)] as ApiScope[];
}

export interface MintApiTokenInput {
  workspaceId: string;
  createdBy: string;
  name: string;
  scopes: readonly string[];
  expiresInDays?: number;
  /** CVL-177. Defaults false. The migration's check constraint is the real
   *  guarantee; this only decides which row gets minted. */
  isDemo?: boolean;
  /** 0258 — the OAuth client this token was minted for (the authorization
   *  code's client_id). Copied onto every API audit row of the token. */
  clientId?: string | null;
}

export async function mintApiToken(
  db: TokenStore,
  input: MintApiTokenInput,
): Promise<MintedApiToken> {
  const scopes = assertScopes(input.scopes);
  const days = input.expiresInDays ?? DEFAULT_TOKEN_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
    throw new Error(`token expiry must be 1..${MAX_TOKEN_DAYS} days, got ${days}`);
  }
  const name = input.name.trim();
  if (name.length === 0) {
    throw new Error('a token needs a name — an unnamed token is one nobody dares revoke');
  }
  // CVL-176. Bounded HERE rather than at the route, so both callers get it —
  // the mint form and the device flow write to the same column, and a bound on
  // one of them is a bound on neither. `name` is untrusted input from a browser
  // and the column is unbounded `text`; a megabyte of it is a row nobody can
  // render and a list nobody can load.
  if (name.length > MAX_TOKEN_NAME) {
    throw new Error(`a token name is at most ${MAX_TOKEN_NAME} characters`);
  }

  const tokenId = randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + days * 86_400_000);
  const row: PublicApiToken = {
    id: randomUUID(),
    workspace_id: input.workspaceId,
    created_by: input.createdBy,
    name,
    token_id: tokenId,
    scopes,
    is_demo: input.isDemo ?? false,
    created_at: createdAt.toISOString(),
    expires_at: expiresAt.toISOString(),
    last_used_at: null,
    revoked_at: null,
    flagged_at: null,
    flagged_by: null,
    flagged_reason: null,
  };

  await db.exec(
    `INSERT INTO api_tokens
       (id, workspace_id, created_by, name, token_id, secret_hash, scopes, is_demo, created_at, expires_at, client_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      row.id,
      row.workspace_id,
      row.created_by,
      row.name,
      tokenId,
      hashSecret(secret),
      scopes,
      row.is_demo,
      row.created_at,
      row.expires_at,
      input.clientId ?? null,
    ],
  );

  // Spine PR4: mint volume is a security signal (more than 20 in an hour pages). No id or name in it.
  captureSignalThrottled('tokens', 'mcp.token_minted', {}, { warning: true });
  return { row, token: `${PAT_PREFIX}${tokenId}_${secret}` };
}

export async function verifyApiToken(db: TokenStore, presented: string): Promise<ApiTokenVerdict> {
  const match = TOKEN_PATTERN.exec(presented);
  // Refused before any query: a malformed value can match nothing, and asking
  // the database about it is work an attacker gets to choose.
  if (!match) return { ok: false, reason: 'malformed' };
  const tokenId = match[1]!;
  const secret = match[2]!;

  // Named columns, not `SELECT *`: the digest is read here, compared here, and
  // dropped before the verdict leaves — a column added to this table later
  // cannot ride out of the module by default.
  // `suspension` rides the same round trip (0259): a suspended account's tokens
  // are refused at this one chokepoint, REST and MCP alike.
  const rows = await db.query<ApiTokenRow & { suspension?: string | null }>(
    // A join, not cvl_account_suspension(): every role that reads api_tokens can
    // read this without a function grant (the 0216 server role holds tables only).
    `SELECT t.id, t.workspace_id, t.created_by, t.name, t.token_id, t.secret_hash, t.scopes, t.is_demo,
            t.created_at, t.expires_at, t.last_used_at, t.revoked_at,
            t.flagged_at, t.flagged_by, t.flagged_reason, t.ask_step_id, t.ask_press_id,
            (SELECT a.suspend_kind FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id
              WHERE w.id = t.workspace_id AND a.suspended_at IS NOT NULL) AS suspension
       FROM api_tokens t WHERE t.token_id = $1`,
    [tokenId],
  );
  const row = rows[0];
  if (!row || !secretKeyMatches(row.secret_hash, hashSecret(secret))) {
    // One answer for "no such token" and "wrong secret": the difference is not
    // the caller's business.
    return { ok: false, reason: 'unknown' };
  }
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' };
  // Written as "not provably in the future" rather than "<= now": `Date.parse`
  // yields NaN for anything it cannot read, and every comparison against NaN is
  // false — so `<= now` would read an unparseable expiry as NOT expired, which
  // is a credential outliving the only bound the row claims to carry.
  if (!(Date.parse(row.expires_at) > Date.now())) return { ok: false, reason: 'expired' };
  if (row.suspension) return { ok: false, reason: 'suspended' };
  const { secret_hash: _digest, suspension: _suspension, ...token } = row;
  return { ok: true, token };
}

/** Record use, at most once a minute — a read should not cost a write. */
export async function touchApiToken(db: TokenStore, id: string, nowIso: string): Promise<void> {
  const cutoff = new Date(Date.parse(nowIso) - TOUCH_INTERVAL_MS).toISOString();
  await db.exec(
    `UPDATE api_tokens SET last_used_at = $2
     WHERE id = $1 AND (last_used_at IS NULL OR last_used_at <= $3)`,
    [id, nowIso, cutoff],
  );
}

/** How long a revoked token stays on GET /api/tokens (QA-132): a recent list, not every sign-in ever. */
export const REVOKED_LISTED_DAYS = 90;

/**
 * Live tokens by default. `includeRevoked` (QA-132): GET /api/tokens also returns the ones revoked in
 * the last REVOKED_LISTED_DAYS, marked by `revoked_at`, so the Developer room's "Expired or revoked"
 * fold still lists them on a revisit. Every caller that means "may this act" leaves it off.
 * Ask's step credentials (ask_step_id, 0534) are never listed: they are the worker's, minted per step (CVL-648).
 */
export async function listApiTokens(
  db: TokenStore,
  workspaceId: string,
  opts: { includeRevoked?: boolean } = {},
): Promise<PublicApiToken[]> {
  return db.query<PublicApiToken>(
    `SELECT id, workspace_id, created_by, name, token_id, scopes, is_demo,
            created_at, expires_at, last_used_at, revoked_at,
            flagged_at, flagged_by, flagged_reason
       FROM api_tokens
      WHERE workspace_id = $1 AND ask_step_id IS NULL AND (revoked_at IS NULL${
        opts.includeRevoked ? ` OR revoked_at > now() - interval '${REVOKED_LISTED_DAYS} days'` : ''
      })
      ORDER BY created_at DESC`,
    [workspaceId],
  );
}

export async function revokeApiToken(
  db: TokenStore,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE api_tokens SET revoked_at = $3
      WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL AND ask_step_id IS NULL
      RETURNING id`,
    [id, workspaceId, new Date().toISOString()],
  );
  return rows.length > 0;
}

/** One AI app on Check connection (CVL-388 S29). */
export interface ConnectionCheckRow {
  app: string;
  signed_in_at: string;
  /** When it last used its connection, if that is at or after `since`; null until it has. */
  first_call_at: string | null;
}

/**
 * CVL-388 S29: what "Check connection" reads. A live connected-app token of this workspace is
 * listed when it was signed in within 15 minutes before `since` or later, or when it was used at
 * or after `since`. Used = `last_used_at`, which the door stamps on every call that authenticates
 * (touchApiToken, at most once a minute), so a refused call never counts. Read from api_tokens
 * only: the dashboard role is never granted the audit log (0211). Personal access tokens (no
 * " (connected app)" name) never count.
 */
export async function connectionCheck(db: TokenStore, workspaceId: string, since: Date): Promise<ConnectionCheckRow[]> {
  const rows = await db.query<{ name: string; created_at: string | Date; last_used_at: string | Date | null }>(
    `SELECT name, created_at, last_used_at
       FROM api_tokens
      WHERE workspace_id = $1 AND revoked_at IS NULL
        AND name LIKE '%' || $3
        AND (expires_at IS NULL OR expires_at > now())
        AND (created_at >= $2::timestamptz - interval '15 minutes' OR last_used_at >= $2::timestamptz)
      ORDER BY created_at DESC`,
    [workspaceId, since.toISOString(), CONNECTED_APP_SUFFIX],
  );
  const iso = (v: string | Date) => new Date(v).toISOString();
  return rows.map((r) => ({
    app: r.name.slice(0, -CONNECTED_APP_SUFFIX.length),
    signed_in_at: iso(r.created_at),
    first_call_at: r.last_used_at !== null && new Date(r.last_used_at).getTime() >= since.getTime() ? iso(r.last_used_at) : null,
  }));
}

/** Long enough for "seen in a public Slack channel by the CI bot at 02:14";
 *  short enough that the column is a note rather than a payload. Same argument
 *  as MAX_TOKEN_NAME, about the same unbounded `text` column and the same
 *  untrusted browser input. */
export const FLAG_REASON_MAX = 500;

export type FlagApiTokenResult =
  /** `alreadyFlagged` distinguishes "we recorded you" from "somebody got here
   *  first" so the surface can say which, without a second query. Both are
   *  successes: a member who flags a token that is already flagged did the
   *  right thing and must not be told it failed. */
  | { ok: true; alreadyFlagged: boolean; flaggedAt: string }
  | { ok: false; reason: 'not_found' };

export interface FlagApiTokenInput {
  workspaceId: string;
  id: string;
  flaggedBy: string;
  reason: string;
  now?: string;
}

/**
 * Mark a credential as suspicious — the member-reachable half of revoke
 * (0127).
 *
 * Keyed on `(id, workspace_id)`, exactly as `revokeApiToken` is, so a token
 * belonging to another workspace matches nothing and is answered as
 * `not_found` — the same answer an id that never existed gets. A caller cannot
 * use this to learn that some other tenant holds a given token id.
 *
 * FIRST FLAG WINS: `WHERE flagged_at IS NULL` in the UPDATE, not a read-then-
 * write. Two teammates noticing the same leaked token in the same minute is the
 * expected case, not the exotic one, and the earliest sighting is the fact an
 * owner needs. The second caller is told `alreadyFlagged`, not refused.
 *
 * A revoked token is deliberately still flaggable: `revoked_at` is not in the
 * WHERE. Somebody who spots a credential in a paste after it was already killed
 * is reporting a real event, and refusing them would teach them not to bother.
 */
export async function flagApiToken(
  db: TokenStore,
  input: FlagApiTokenInput,
): Promise<FlagApiTokenResult> {
  const reason = input.reason.trim();
  if (reason.length === 0) {
    throw new Error('a flag needs a reason — "suspicious" with no sentence is a ticket nobody can act on');
  }
  if (reason.length > FLAG_REASON_MAX) {
    throw new Error(`a flag reason is at most ${FLAG_REASON_MAX} characters`);
  }
  const now = input.now ?? new Date().toISOString();

  const claimed = await db.query<{ flagged_at: string }>(
    `UPDATE api_tokens SET flagged_at = $3, flagged_by = $4, flagged_reason = $5
      WHERE id = $1 AND workspace_id = $2 AND flagged_at IS NULL
      RETURNING flagged_at`,
    [input.id, input.workspaceId, now, input.flaggedBy, reason],
  );
  if (claimed.length > 0) return { ok: true, alreadyFlagged: false, flaggedAt: claimed[0]!.flagged_at };

  // Nothing changed. Either the row is not ours (or does not exist), or
  // somebody already flagged it — two different answers, and only one read
  // tells them apart. Scoped to the workspace again so the "not ours" case
  // cannot be distinguished from "no such id".
  const existing = await db.query<{ flagged_at: string | null }>(
    `SELECT flagged_at FROM api_tokens WHERE id = $1 AND workspace_id = $2`,
    [input.id, input.workspaceId],
  );
  const flaggedAt = existing[0]?.flagged_at;
  if (!flaggedAt) return { ok: false, reason: 'not_found' };
  return { ok: true, alreadyFlagged: true, flaggedAt };
}
