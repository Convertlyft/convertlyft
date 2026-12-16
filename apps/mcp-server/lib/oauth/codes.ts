/**
 * THE AUTHORIZATION CODE — the only new secret this flow creates.
 *
 * It exists for the seconds between the owner pressing Allow and the client
 * exchanging it, and it is treated with the care that implies:
 *
 *   - 32 random bytes from `randomBytes`, never a uuid. A uuid is 122 bits with
 *     a documented structure; a code is the thing standing between a redirect
 *     and a workspace's data.
 *   - STORED AS A DIGEST. The plaintext exists once, in the redirect this
 *     server issues, exactly as a minted token's does. A row that holds a live
 *     credential is a row a backup can leak.
 *   - LOOKED UP BY DIGEST, which is also what makes the lookup one indexed
 *     read rather than a scan-and-compare.
 *   - 120 SECONDS. OAuth 2.1 says a code SHOULD be short-lived and single-use
 *     and recommends a maximum of ten minutes; the exchange is machine-to-
 *     machine and happens immediately, so the window is set to what the flow
 *     actually needs plus room for a slow desktop client, not to the ceiling.
 *   - SINGLE USE, enforced by a conditional UPDATE rather than a read-then-
 *     write. Two simultaneous presentations must not both win, and only the
 *     database can decide that.
 *
 * WHY A DIGEST COMPARISON NEEDS NO TIMING-SAFE HELPER HERE, unlike the token
 * secret: the lookup is `where code_hash = $1`, so nothing in this module
 * compares two secrets byte by byte. The database index does the matching, and
 * a caller learns only whether a row exists — which is the same thing every
 * refusal below tells them anyway.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from '../../../../packages/db/src/driver';
import type { ApiScope } from '../../../../packages/db/src/api-tokens';

export const CODE_TTL_MS = 120_000;

export interface AuthorizationCodeRow {
  code_hash: string;
  client_id: string;
  workspace_id: string;
  user_id: string;
  scopes: ApiScope[];
  redirect_uri: string;
  code_challenge: string;
  resource: string | null;
  expires_at: string;
  redeemed_at: string | null;
  issued_token_id: string | null;
}

export function hashCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

export interface MintCodeInput {
  clientId: string;
  workspaceId: string;
  userId: string;
  scopes: readonly ApiScope[];
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
}

/** Mint one code and return the PLAINTEXT — the only time it exists. */
export async function mintAuthorizationCode(db: PgDriver, input: MintCodeInput): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  await db.exec(
    `insert into oauth_authorization_codes
       (code_hash, client_id, workspace_id, user_id, scopes, redirect_uri, code_challenge, resource, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      hashCode(code),
      input.clientId,
      input.workspaceId,
      input.userId,
      input.scopes,
      input.redirectUri,
      input.codeChallenge,
      input.resource,
      expiresAt,
    ],
  );
  // OPPORTUNISTIC SWEEP, on the mint rather than on a cron. A code is dead
  // 120 seconds after it is written and useful to nobody after that; leaving
  // the rows to accumulate would make this the unprunable table `audit.ts`
  // warns about. An hour of slack so a case debugging a replay can still see
  // the row it just burned.
  await db.exec(`delete from oauth_authorization_codes where expires_at < now() - interval '1 hour'`);
  return code;
}

export async function findAuthorizationCode(
  db: PgDriver,
  code: string,
): Promise<AuthorizationCodeRow | null> {
  const rows = await db.query<AuthorizationCodeRow>(
    `select code_hash, client_id, workspace_id, user_id, scopes, redirect_uri,
            code_challenge, resource, expires_at, redeemed_at, issued_token_id
       from oauth_authorization_codes where code_hash = $1`,
    [hashCode(code)],
  );
  return rows[0] ?? null;
}

/**
 * Claim the code for this exchange. Returns false when somebody already did.
 *
 * `where redeemed_at is null` in the UPDATE, not a read-then-write: two
 * presentations arriving together is exactly the case single-use exists for,
 * and a read-then-write lets both of them read null. First writer wins — the
 * same shape `flagApiToken` uses for the same reason.
 */
export async function claimAuthorizationCode(db: PgDriver, codeHash: string): Promise<boolean> {
  const rows = await db.query<{ code_hash: string }>(
    `update oauth_authorization_codes set redeemed_at = now()
      where code_hash = $1 and redeemed_at is null
      returning code_hash`,
    [codeHash],
  );
  return rows.length > 0;
}

/** Record which credential this code minted, so a replay can revoke it. */
export async function linkIssuedToken(db: PgDriver, codeHash: string, tokenId: string): Promise<void> {
  await db.exec('update oauth_authorization_codes set issued_token_id = $2 where code_hash = $1', [
    codeHash,
    tokenId,
  ]);
}
