/**
 * `cvl_github_access` — whether the connected GitHub App can take a push
 * (DESIGN.md D6).
 *
 * THE ONE READING THAT LIVES IN THIS SERVICE. It needs two things the MCP
 * catalogue does not hold: the connection row's custody, and the App's private
 * key to mint an installation token. So it is built here, with the same
 * `McpTool` shape the catalogue tools have, and registered through
 * `ask-local.ts` so `runAskTools` finds it ahead of the catalogue.
 *
 * WHAT IT ANSWERS, AND WHAT IT NEVER SAYS. The payload carries `installed`,
 * `status`, `repository: 'chosen' | 'not chosen'`, `can_push`, its human
 * reading `push`, and a one-line `note` the narration can quote. It never
 * carries the repository's name, the installation id, or the token — every
 * one of those would ride into a model's context, and the answer a person
 * actually wants is "can a push happen", which four words cover.
 *
 * `can_push` IS PROVED, NOT INFERRED. A row that says `connected` is a claim
 * about our table; a token that mints and a repository that answers is a
 * claim about GitHub. The tool mints (through `mintInstallationToken`, the
 * cached seam — never `vaultCredentials`, which records a usage row for a
 * read that used nothing) and probes `GET /repos/{owner}/{repo}` with it,
 * the same call the push path makes to learn the default branch.
 *
 * FAILURE CLASSES KEPT FROM `connect-native.ts`: a 403/404 on the mint is
 * the owner's own action (`needs_reauth`); a 401 is OUR key and is never
 * blamed on the owner; 429 and 5xx are GitHub having an afternoon
 * (`unavailable`). The note says which, in the voice law's words.
 */
import { connectConfig, githubAppConfigured, type EnvMap } from './config.ts';
import { listConnections, type PgDriver } from './connections-store.ts';
import { githubRequestForRow } from './github-custody.ts';
import { pipedreamConfigured } from './pipedream.ts';
import { NO_ARGS, type McpTool } from '../../mcp-server/lib/registry.ts';

export type GithubAccessStatus = 'connected' | 'needs_reauth' | 'disconnected' | 'not_configured' | 'unavailable';

/**
 * THE PAYLOAD SPEAKS IN WORDS A SENTENCE CAN HOLD (2026-08-30). The machine
 * tokens used to ride straight into the citations, and the narration dropped
 * them into prose as nouns — seen on staging: "Connect GitHub to this
 * workspace so no and disconnected show access". `status` and `push` now
 * carry the human phrase the citation renders verbatim; `installed` and
 * `can_push` stay booleans, because ask-turn.ts's proposal gate reads them by
 * machine.
 *
 * THAT FIX WAS HALF A FIX, and the other half landed the same day. `installed`
 * was still PROJECTED through a `yes_no` transform, so the sheet went on
 * carrying a bare "no" for it while `status` and `push` read as sentences.
 * `app` is that boolean's words, exactly as `push` is `can_push`'s, and the
 * transform that worded booleans is gone from the registry entirely — a
 * mechanism that can only produce tokens is worse than the tokens it produced.
 */
export const STATUS_WORDS: Record<GithubAccessStatus, string> = {
  connected: 'connected',
  disconnected: 'not connected',
  needs_reauth: 'needs reconnecting',
  not_configured: 'not configured',
  unavailable: 'unknown right now',
};

export const PUSH_WORDS = {
  yes: 'yes, a draft pull request can be opened',
  no: 'not yet',
} as const;

/** What `installed` reads as in a sentence: "the GitHub App is not installed",
 *  never "the GitHub App is no". */
export const APP_WORDS = {
  yes: 'installed',
  no: 'not installed',
  // S14: a workspace connected through Pipedream has no App and needs none.
  // "not installed" alone would read as something left undone.
  brokered: 'not used — GitHub is connected through our connection partner',
} as const;

export interface GithubAccessPayload {
  evidence: 'indexed';
  installed: boolean;
  /** Human words (APP_WORDS) — what `installed` reads as in a sentence. */
  app: string;
  /** Human words (STATUS_WORDS), quotable mid-sentence. */
  status: string;
  repository: 'chosen' | 'not chosen';
  can_push: boolean;
  /** Human words (PUSH_WORDS) — what `can_push` reads as in a sentence. */
  push: string;
  note: string;
}

/** Owner-facing, so `.claude/rules/voice.md` is law for every line. */
export const GITHUB_NOTES = {
  can_push:
    'GitHub is connected and a repository is chosen — a push opens a draft pull request that a person on your side merges.',
  no_repository: 'GitHub is connected but no repository is chosen — pick one on the Connections page.',
  disconnected: 'GitHub is not connected — connect it on the Connections page.',
  needs_reauth: 'The App could not act for this installation — reconnect on the Connections page.',
  needs_reauth_brokered:
    'GitHub would not let us reach the chosen repository — reconnect, or pick another repository, on the Connections page.',
  not_configured: 'Our GitHub App is not configured on this server, so nothing can be pushed from here.',
  broker_not_configured:
    'Our connection partner is not configured on this server, so nothing can be pushed from here.',
  unavailable: 'GitHub did not answer; nothing is known right now.',
} as const;

function answer(
  installed: boolean,
  status: GithubAccessStatus,
  repository: GithubAccessPayload['repository'],
  can_push: boolean,
  note: string,
  app: string = installed ? APP_WORDS.yes : APP_WORDS.no,
): GithubAccessPayload {
  return {
    evidence: 'indexed',
    installed,
    app,
    status: STATUS_WORDS[status],
    repository,
    can_push,
    push: can_push ? PUSH_WORDS.yes : PUSH_WORDS.no,
    note,
  };
}

export function githubAccessTool(env: EnvMap, fetchImpl: typeof fetch): McpTool {
  const { environment } = connectConfig(env);
  return {
    name: 'cvl_github_access',
    title: 'Whether GitHub can take a push',
    description:
      'Whether this site has a GitHub repository connected and whether a push would open a draft ' +
      'pull request there. Answers connected, chosen and can-push; never names the repository.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: [],
    scopes: [],
    async run(ctx): Promise<GithubAccessPayload> {
      const rows = await listConnections(ctx.db as unknown as PgDriver, ctx.workspaceId, environment);
      const row = rows.find((r) => r.provider === 'github');
      const repository: GithubAccessPayload['repository'] = row?.asset_ref ? 'chosen' : 'not chosen';

      if (!row || row.status === 'disconnected' || !row.account_ref) {
        return answer(false, 'disconnected', 'not chosen', false, GITHUB_NOTES.disconnected);
      }
      // S14 — the custody decides the words, never the proof: `installed` is a
      // claim about the private App, so a Pipedream row answers false to it
      // and says why, and its reauth note names no App and no installation.
      const brokered = row.custody === 'pipedream';
      const say = (status: GithubAccessStatus, repo: GithubAccessPayload['repository'], can: boolean, note: string) =>
        answer(!brokered, status, repo, can, note, brokered ? APP_WORDS.brokered : undefined);
      const reauth = brokered ? GITHUB_NOTES.needs_reauth_brokered : GITHUB_NOTES.needs_reauth;

      if (row.status === 'needs_reauth') return say('needs_reauth', repository, false, reauth);
      // OUR outage, said as ours, before any call that would fail for it.
      if (brokered ? !pipedreamConfigured(env) : !githubAppConfigured(env)) {
        return say(
          'not_configured',
          repository,
          false,
          brokered ? GITHUB_NOTES.broker_not_configured : GITHUB_NOTES.not_configured,
        );
      }
      if (!row.asset_ref) return say('connected', 'not chosen', false, GITHUB_NOTES.no_repository);

      // The one place custody picks a transport (`github-custody.ts`): a cached
      // installation token on the native lane, the Connect proxy on the other.
      const resolved = await githubRequestForRow(row, ctx.workspaceId, {
        config: connectConfig(env),
        env,
        fetchImpl,
        mintOpts: { env, fetchImpl },
      });
      if (!resolved.ok) {
        return resolved.reason === 'revoked'
          ? say('needs_reauth', 'chosen', false, reauth)
          : say('unavailable', 'chosen', false, GITHUB_NOTES.unavailable);
      }
      const [owner, repo] = row.asset_ref.split('/');
      if (!owner || !repo) return say('unavailable', 'chosen', false, GITHUB_NOTES.unavailable);

      // Whatever authenticates this call is used HERE and goes nowhere else —
      // not into the payload, not into a log.
      const probe = await resolved.request(`/repos/${owner}/${repo}`).catch(() => null);
      if (probe?.ok) return say('connected', 'chosen', true, GITHUB_NOTES.can_push);
      // 401 only on the Pipedream lane: there it is the PERSON'S grant GitHub
      // refused. On the native lane a 401 is our own key (connect-native) and
      // stays `unavailable`, as it always has.
      if (probe && (probe.status === 403 || probe.status === 404 || (brokered && probe.status === 401))) {
        return say('needs_reauth', 'chosen', false, reauth);
      }
      return answer(true, 'unavailable', 'chosen', false, GITHUB_NOTES.unavailable);
    },
  };
}
