/**
 * CVL-237 — THE ONE ANSWER TO "WHICH FEATURES ARE DARK IN PRODUCTION?"
 *
 * `connections = 0` was read as "nobody has connected" for weeks. It meant
 * "nobody can": the Pipedream quartet is not in the Vercel production
 * environment, so the first call in the connect flow throws and the route
 * returns a typed 502. Nothing in the tree said so, so a zero that means
 * "this feature has never been switched on" was indistinguishable from a
 * zero that means "nobody wanted it".
 *
 * That is not a code defect — every path found fails CLOSED, loudly and on
 * purpose. It is that the deployment and the code had no written
 * relationship, which is the same shape as CVL-230 (a vendor declared with
 * no probe) and CVL-235 (a wall and a list of who it would refuse).
 *
 * CVL-256 — NO PRODUCTION CALLER, and CVL-237 is the ticket, not a promise
 * to wire it later. This file is DATA, and its consumer is the gate below by
 * design: importing a manifest into a route would put a list of variable
 * names into a bundle to no purpose. Recorded here because CVL-256's walker
 * cannot tell "data read by its own gate" from "written and forgotten", and
 * the difference is exactly what that gate exists to make someone state.
 *
 * SO THIS FILE IS HALF OF A PAIR. `229-env-manifest.test.ts` is the other
 * half: it walks every server-side source file, and a `process.env` read
 * with no entry here fails the suite. The manifest cannot silently fall
 * behind the code, and the code cannot silently grow a variable nobody
 * declared.
 *
 * WHAT IS DELIBERATELY NOT HERE: whether a variable is actually set in
 * production today. That is a measurement with a date on it — CVL-237 read
 * `vercel env ls production` on 2026-08-18 and the list is on the ticket —
 * and a copy of it here would rot into a confident wrong answer within a
 * week. What this file carries is the part that does NOT change: what each
 * variable turns on, and what happens when it is missing. Diff those two and
 * the dark features fall out, which is the whole point.
 *
 * VALUES ARE NEVER IN THIS FILE. Names only.
 */

export type EnvTier =
  /** The app cannot serve without it. Absence is an outage, not a dark feature. */
  | 'required'
  /** One product capability. Absent → that capability is off and everything
   *  else is fine. THIS is the tier that explains a zero on a dashboard. */
  | 'feature'
  /** Has a working default in code. Absent is the normal case. */
  | 'defaulted'
  /** Local development or tests only. Absent in production is correct. */
  | 'local-only'
  /** Set by the platform (Vercel, Actions, the OS), never by us. */
  | 'platform';

/**
 * CVL-237 criterion 1 — the ANSWER, per variable, recorded in the repo rather
 * than only on a ticket.
 *
 * Two values, because the question was asked with two: is this variable meant
 * to be live in production before launch, or is it deliberately not? A third
 * value like "blocked" would answer a different question — "why isn't it set
 * yet" is a fact with a date on it, and this file refuses those on purpose
 * (see the header). Where the answer is `live` and the value is not there
 * yet, `launchNote` says what it is waiting on, which is a fact about the
 * WORLD rather than about the deployment and does not rot the same way.
 */
export type EnvLaunch =
  /** Meant to be set in the production environment before launch. */
  | 'live'
  /** Deliberately absent from production. Not an oversight, not a to-do. */
  | 'dev-only';

export interface EnvVar {
  name: string;
  tier: EnvTier;
  /** What it turns on, in one line. */
  feature: string;
  /** What actually happens when it is absent — the observable, not the
   *  intention. This is the field that turns a zero into a diagnosis. */
  whenAbsent: string;
  /** Required on every `feature` entry: 229-env-manifest.test.ts fails without
   *  it, so a new capability cannot be added without someone answering. */
  launch?: EnvLaunch;
  /** Only where it earns its place — what a `live` answer is waiting on. */
  launchNote?: string;
}

export const ENV_MANIFEST: readonly EnvVar[] = [
  // ── required ──────────────────────────────────────────────────────────
  {
    name: 'DATABASE_URL',
    tier: 'required',
    feature: 'The Postgres the app reads and writes.',
    whenAbsent: 'openDriver falls back to a local pglite directory — on a server that is a database nobody reads.',
  },
  {
    name: 'DATABASE_DIRECT_URL',
    tier: 'required',
    feature: 'The unpooled connection LISTEN/NOTIFY needs (Supabase pgBouncer cannot carry it).',
    whenAbsent: 'The listener falls back to DATABASE_URL and fails loudly on a pooled DSN rather than silently missing events.',
  },
  {
    name: 'SUPABASE_URL',
    tier: 'required',
    feature: 'The auth provider and storage host.',
    whenAbsent: 'Sign-in, sign-up and screenshot storage cannot resolve their endpoint.',
  },
  {
    name: 'SUPABASE_ANON_KEY',
    tier: 'required',
    feature: 'The public key the browser-facing auth calls carry.',
    whenAbsent: 'Sign-in and the Google OAuth start cannot authenticate to GoTrue.',
  },
  {
    name: 'SUPABASE_SERVICE_ROLE_KEY',
    tier: 'required',
    feature: 'Server-side auth administration and screenshot uploads.',
    whenAbsent: 'Account creation and heatmap capture storage fail.',
  },
  {
    name: 'SUPABASE_JWT_SECRET',
    tier: 'required',
    feature: 'Verifies the account token on every authenticated request.',
    whenAbsent: 'No account cookie can be validated — every signed-in surface refuses.',
  },
  {
    name: 'CONVERTLYFT_SESSION_SECRET',
    tier: 'required',
    feature: 'Signs the workspace session cookie and the unsubscribe token.',
    whenAbsent: 'No workspace session can be minted or read, and unsubscribe links cannot be verified.',
  },
  {
    name: 'CONVERTLYFT_APP_URL',
    tier: 'required',
    feature: 'The absolute origin used in mail links and OAuth redirects.',
    whenAbsent: 'Mail and redirect links are built against a wrong or relative origin.',
  },

  // ── features: absent means this capability is OFF in production ────────
  {
    name: 'PIPEDREAM_CLIENT_ID',
    tier: 'feature',
    feature: 'Connect / vault custody — the credential broker for every brokered provider.',
    whenAbsent: 'getPipedreamClient returns unconfiguredClient; POST /api/connect/{provider}/link answers 502 mint_failed. THIS IS WHY connections = 0.',
    launch: 'live',
  },
  {
    name: 'PIPEDREAM_CLIENT_SECRET',
    tier: 'feature',
    feature: 'The other half of the Pipedream platform credential.',
    whenAbsent: 'Same as PIPEDREAM_CLIENT_ID — the whole Connect layer is inert.',
    launch: 'live',
  },
  {
    name: 'PIPEDREAM_PROJECT_ID',
    tier: 'feature',
    feature: 'Which Pipedream project holds the tenant accounts.',
    whenAbsent: 'Same as PIPEDREAM_CLIENT_ID — the whole Connect layer is inert.',
    launch: 'live',
  },
  // OPERATOR_SCHEDULER_TOKEN — RETIRED 2026-08-27, entry deleted rather than
  // annotated, because `229`'s REVERSE direction is right: a manifest entry
  // read by nothing documents a variable that stopped existing.
  //
  // What it was: one platform-wide bearer that authenticated the scheduler into
  // POST /api/operator/run, which then acted on the `workspace_id` in the
  // request BODY. Authentication and tenancy were decided by two different
  // things and only one of them was a secret. It is now a per-workspace PAT
  // holding `operator:run`, so the workspace comes off the credential's own row
  // (see that route's header). Nothing reads the variable any more; if it is
  // still set in the Vercel production environment it is inert, and removing it
  // there is an owner step, not a code one.
  {
    name: 'DATAFORSEO_LOGIN',
    tier: 'feature',
    feature: 'The SEO operator’s rank and SERP data source.',
    whenAbsent: 'Rank batches, SERP intent, backlinks and the competitor loop have no live source.',
    launch: 'live',
  },
  {
    name: 'DATAFORSEO_PASSWORD',
    tier: 'feature',
    feature: 'The other half of the DataForSEO credential.',
    whenAbsent: 'Same as DATAFORSEO_LOGIN.',
    launch: 'live',
  },
  {
    name: 'DATAFORSEO_BASE64',
    tier: 'feature',
    feature: 'A pre-encoded DataForSEO credential, used instead of the login pair.',
    whenAbsent: 'The client falls back to the login/password pair; absent together with those, DataForSEO is off.',
    launch: 'live',
  },
  {
    name: 'OPENROUTER_API_KEY',
    tier: 'feature',
    feature: 'Routed model calls — operator narration.',
    whenAbsent: 'Narration cannot run; the numbers still compute, the prose does not.',
    launch: 'live',
  },
  {
    name: 'GOOGLE_ADS_DEVELOPER_TOKEN',
    tier: 'feature',
    feature: 'The Google Ads API developer token every Ads read carries.',
    whenAbsent: 'Ads pulls are refused by Google regardless of the tenant credential.',
    launch: 'live',
    launchNote:
      'The one entry with no date anyone here controls: a developer token is issued by Google on application, not generated. Absent by circumstance, and the Ads client stays inert until it exists.',
  },
  {
    name: 'MAUTIC_URL',
    tier: 'feature',
    feature: 'The lifecycle CRM (self-hosted Mautic) the nightly contact sync writes to.',
    whenAbsent:
      'The sync writes nobody and says so in its run marker. Nothing else is affected: the digest does not read Mautic, and Postgres stays the source of truth for who exists.',
    launch: 'live',
  },
  {
    name: 'MAUTIC_ADMIN_USER',
    tier: 'feature',
    feature: 'Basic-auth user for the Mautic REST API.',
    whenAbsent: 'Same as MAUTIC_URL — the sync is inert rather than partial.',
    launch: 'live',
  },
  {
    name: 'MAUTIC_ADMIN_PASSWORD',
    tier: 'feature',
    feature: 'Basic-auth password for the Mautic REST API.',
    whenAbsent: 'Same as MAUTIC_URL — the sync is inert rather than partial.',
    launch: 'live',
  },
  {
    name: 'RESEND_API_KEY',
    tier: 'feature',
    feature:
      'Every outbound mail — the daily digest AND the verification link open signup depends on. Two separate providers read it: digest-email-provider.ts (which sets List-Unsubscribe) and transactional-email.ts (which must not).',
    whenAbsent:
      'Nothing is mailed. A digest can still compute and store. Sign-up still creates the account and still answers 202 — but the link never arrives, so nobody can ever be verified and no workspace is ever provisioned. This is the one variable whose absence silently closes self-serve sign-up.',
    launch: 'live',
  },
  {
    name: 'DIGEST_EMAIL_FROM',
    tier: 'feature',
    feature: 'The From address the digest mails from.',
    whenAbsent:
      'Nothing. email-provider.ts:42 falls back to `Convertlyft <digest@convertlyft.example>`, and that fallback is what the 2026-08-19 06:42:03Z digest mailed five recipients from. The earlier reading here — "the digest has no sender to mail as" — was wrong, and wrong in the direction this manifest exists to prevent: it blamed a dark variable for a silence that had another cause.',
    launch: 'live',
  },
  {
    name: 'TRANSACTIONAL_EMAIL_FROM',
    tier: 'feature',
    feature: 'The From address every SECURITY mail sends as — the verification link today (DESIGN.md §10a).',
    whenAbsent:
      'Nothing. transactional-email.ts falls back to `Convertlyft <no-reply@convertlyft.example>`, and the generic RESEND_API_KEY already has convertlyft.example verified for sending — measured 2026-08-27, and a real verification mail was delivered on that fallback. This variable exists so the Convertlyft-specific sending identity can swap in with no code change (owner decision, 2026-08-27).',
    launch: 'live',
  },
  {
    name: 'INVITE_CODES',
    tier: 'feature',
    feature: 'DEAD SINCE OPEN SIGNUP (2026-08-27). Read by nothing.',
    whenAbsent:
      'Nothing, and that is the point. It used to be the sign-up gate; `docs/DESIGN.md` §7.3 opened the door and the route no longer reads it. The entry stays so the pair with 229-env-manifest.test.ts keeps its meaning and so anyone finding the variable still set in a production environment learns it is inert rather than assuming it is holding a door shut. Deleting it from the environment is safe.',
    launch: 'live',
  },
  {
    name: 'OWNER_EMAIL',
    tier: 'feature',
    feature:
      'The address treated as the product owner at login, at OAuth sign-in, and at email VERIFICATION (open signup moved the cutover seeding there from sign-up).',
    whenAbsent: 'No account is recognised as the owner.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_GITHUB_APP_ID',
    tier: 'feature',
    feature: 'Our GitHub App’s identity — CVL-15 native custody.',
    whenAbsent: 'githubAppEnv returns null; the vault answers `unavailable` (OUR outage, never needs_reauth) and no snippet pull request can be opened.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64',
    tier: 'feature',
    feature: 'The App private key that signs the installation-token JWT.',
    whenAbsent: 'Same as CONVERTLYFT_GITHUB_APP_ID — the GitHub deploy target is inert.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_GITHUB_APP_SLUG',
    tier: 'feature',
    feature: 'The App’s public slug — the install page an owner is sent to, and the canary probe of it.',
    whenAbsent: 'No install URL can be built, and the install-page canary probe reports a skip rather than a false green.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_GITHUB_CLIENT_ID',
    tier: 'feature',
    feature: 'The App’s OAuth client, used to prove the installer owns the installation.',
    whenAbsent: 'The install callback cannot verify ownership and refuses every install.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_GITHUB_CLIENT_SECRET',
    tier: 'feature',
    feature: 'The other half of that OAuth client.',
    whenAbsent: 'Same as CONVERTLYFT_GITHUB_CLIENT_ID.',
    launch: 'live',
    launchNote:
      'Only obtainable from the App settings page, which is behind GitHub sudo mode and a second factor nobody but the owner holds. Until it lands the install flow hands out a real URL, the human grants access, and assertInstallationOwnership refuses `unconfigured` at the callback — further along, and worse, than the 503 it replaced.',
  },
  {
    name: 'CONVERTLYFT_GITHUB_WEBHOOK_SECRET',
    tier: 'feature',
    feature: 'Verifies GitHub’s webhook signature.',
    whenAbsent: 'Webhook deliveries cannot be authenticated and are refused.',
    launch: 'live',
    launchNote:
      'Same page, same second factor. The App subscribes to no events at all today — GET /app returns `events: []` and /app/hook/config returns 404 — so enabling the webhook and setting its secret are one action, not two.',
  },
  {
    name: 'CONVERTLYFT_DEMO_TOKEN',
    tier: 'feature',
    feature: 'The published read-only demo credential llms.txt, llms-full.txt and the capability manifest hand a model.',
    whenAbsent:
      'The three public documents say no demo credential is published, and the worked examples fall back to a $TOKEN placeholder. Nothing breaks; a model reading them cannot call anything until a human mints it a token.',
    launch: 'live',
    launchNote:
      'Read rather than typed, so the document never asserts a credential it does not hold — the CVL-277 rule. Safe to publish because api_tokens_demo_no_write_scope makes a write scope on a demo token structurally impossible, and the token is bound to the seeded demo workspace, which holds ten fixed sessions and no customer data.',
  },
  {
    name: 'CONVERTLYFT_DOGFOOD_PUBLIC_KEY',
    tier: 'feature',
    feature: 'Half of the landing page’s dogfood proof — that something really is tracking us.',
    whenAbsent: 'The dogfood section does not render. BOTH halves are required by design; the page refuses to make a claim it cannot prove.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_DOGFOOD_SECRET_KEY',
    tier: 'feature',
    feature: 'A completed sign-up posts a `purchase` to the dogfood workspace, the event its lead_gen Purchase stage resolves (packages/db/src/signup-conversion.ts).',
    whenAbsent: 'Sign-ups still work; the dogfood funnel records no conversion for them.',
    launch: 'live',
  },
  {
    name: 'CONVERTLYFT_DOGFOOD_PUBLIC_URL',
    tier: 'feature',
    feature: 'The other half — that the numbers are ours and publicly visible.',
    whenAbsent: 'The dogfood section does not render even when the key IS set. That is the honest behaviour, and nobody decided it deliberately.',
    launch: 'live',
  },

  // ── defaulted: absence is the normal case ─────────────────────────────
  {
    name: 'PIPEDREAM_ENV',
    tier: 'defaulted',
    feature: 'Which Pipedream environment rows resolve against.',
    whenAbsent: 'Defaults to `development` — so production mints in Pipedream’s dev environment, which caps how many external users can connect until CVL-128 promotes the project.',
  },
  {
    name: 'PIPEDREAM_BYO_ATTACHED_AT',
    tier: 'defaulted',
    feature: 'When the BYO OAuth client was attached, so rows minted before it can be flipped eagerly.',
    whenAbsent: 'Reconciliation does not flip pre-BYO rows eagerly; connect-vault’s lazy backstop still catches them.',
  },
  {
    name: 'CONVERTLYFT_RATE_LIMIT',
    tier: 'defaulted',
    feature: 'The ingest route’s per-minute ceiling.',
    whenAbsent: 'Defaults to 1200 per minute.',
  },
  {
    name: 'INGEST_BATCHED',
    tier: 'defaulted',
    feature: 'CVL-442 S11: when "1", the ingest route writes a batch’s events together (same rows, fewer round trips).',
    whenAbsent: 'Off: every event is written in its own transaction, as before.',
  },
  {
    name: 'CONVERTLYFT_MCP_HOST',
    tier: 'defaulted',
    feature: 'The host the MCP resource document advertises.',
    whenAbsent: 'Defaults to mcp.convertlyft.example.',
  },
  {
    name: 'CONVERTLYFT_DEPLOYED_SHA',
    tier: 'defaulted',
    feature: 'The commit a job run records as the code it ran.',
    whenAbsent: 'job_runs.deployed_sha is null — a run whose code version is unknown, which is exactly what CVL-217 exists to notice.',
  },
  {
    name: 'GOTRUE_HOOK_SECRET',
    tier: 'defaulted',
    feature: 'Verifies the GoTrue before-user-created hook (CVL-229) and the send-email hook (CVL-865); GoTrue signs both with this one secret.',
    whenAbsent: 'The hook refuses unverified calls. Its production posture is written up in docs/STORAGE.md.',
  },
  {
    name: 'GOTRUE_MAILER_OTP_EXP',
    tier: 'feature',
    feature: "Finishing an emailed password reset (CVL-704): the reset link's life in seconds, GoTrue's mailer_otp_exp (3600 on prod, 10 Nov).",
    whenAbsent: 'POST /api/auth/reset/confirm answers 503 to an otp reset session and sends the signal auth.reset.otp_exp_unset; no password can be reset by email.',
    launch: 'live',
  },

  // ── local-only and platform ───────────────────────────────────────────
  {
    name: 'CONVERTLYFT_PG_DATA',
    tier: 'local-only',
    feature: 'The local pglite data directory for development.',
    whenAbsent: 'Defaults to ./.pgdata. Never set in production, and should not be.',
  },
  {
    name: 'NODE_ENV',
    tier: 'platform',
    feature: 'Set by the runtime; passed through to operator child processes because the ProcessEnv typing requires it.',
    whenAbsent: 'Nothing here depends on it — the packs ignore it.',
  },
  {
    name: 'PATH',
    tier: 'platform',
    feature: 'The OS search path, forwarded to operator child processes on a deliberately minimal env.',
    whenAbsent: 'Forwarded as an empty string; the child cannot find its interpreter.',
  },
  {
    name: 'GITHUB_ACTIONS',
    tier: 'platform',
    feature: 'Set by Actions. Makes an unasserted canary skip FATAL, so a skip cannot pass as a green in CI.',
    whenAbsent: 'A skip stays a warning — the correct behaviour outside CI.',
  },
  {
    name: 'NEXT_PHASE',
    tier: 'platform',
    feature: 'Set by Next during the build. Lets the production guard tell a build from a running server.',
    whenAbsent: 'The guard treats the process as a running server, which is what a production SERVER always is.',
  },
];

/** By name, for the guard and for anything that needs to explain one zero. */
export const ENV_BY_NAME: ReadonlyMap<string, EnvVar> = new Map(
  ENV_MANIFEST.map((entry) => [entry.name, entry]),
);
