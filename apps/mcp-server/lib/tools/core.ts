/**
 * The tools that answer questions about the CREDENTIAL and the ACCOUNT, rather
 * than about the visitors.
 *
 * `cvl_whoami` leads the catalogue for a reason the archive records and this
 * port keeps: it is the only tool demanding no scope. A credential that cannot
 * introspect itself turns every 403 into "ask a human", and the whole design of
 * this door is that the caller is software.
 */
import {
  INSTALL_NEVER,
  INSTALL_NEVER_DETAIL,
  INSTALL_OWN_VISITS,
  INSTALL_OWN_VISITS_DETAIL,
  INSTALL_SENDING,
  INSTALL_SENDING_DETAIL,
  INSTALL_SILENT,
  INSTALL_SILENT_DETAIL,
  installLine,
  tagStateOf,
} from '../../../../packages/db/src/install-copy';
import { quotaRemaining } from '../../../../packages/db/src/quota';
import { bucketsFor } from '../../../../packages/db/src/quota';
import { listConnections, type ConnectionStatus } from '../../../../packages/db/src/connections';
import { PROVIDER_TITLES } from '../../../../packages/db/src/digest-action';
import { GITHUB_CONNECTOR } from '../../../../packages/db/src/features';
import { replayStatus } from '../../../../packages/db/src/replay-status';
import { EVENT_COUNT_CAP, siteEventsAllTime } from '../../../../packages/db/src/onboarding';
import { ToolFailure, spec, type McpTool } from '../registry';
import { trialFor } from '../../../../packages/db/src/plan-overrides';

/** The connection environment this deployment reads. Matches connect-server's
 *  default: the Pipedream PRODUCTION pool, because a development default reads
 *  an empty pool and reports every account disconnected. */
const ENVIRONMENT = 'production';

/**
 * THE TAG STATE AS WORDS A SENTENCE CAN HOLD (2026-08-30).
 *
 * `installed` is a boolean and Ask cites it. The citation rendered it as the
 * bare word "no", and the narration — which is required to quote a citation
 * verbatim — dropped that into prose as a noun. MEASURED on staging: "The
 * tracking tag is **no**, so nothing has arrived…".
 *
 * THIS IS THE SECOND TIME, and the first fix is the model for it:
 * `cvl_github_access` shipped "so no and disconnected show access" and was
 * repaired by publishing the PHRASE beside the boolean rather than by asking
 * the projection to invent one (apps/connect-server/lib/ask-github.ts). The
 * words belong to the reader that knows what it measured; a phrase composed in
 * the citation layer would be that layer writing owner-facing copy.
 *
 * `installed` STAYS. It is the field callers branch on and it is in
 * `keepFields`; removing it to fix a wording problem would break every client
 * that reads a boolean. `tag` is additive, and the projection now cites it.
 *
 * WHY NOT `what_this_means`. That sentence is a whole clause with a full stop —
 * correct for a panel, wrong for the middle of somebody else's sentence. These
 * two are fragments on purpose: "the tag is sending", "the tag is not sending
 * yet".
 */
export const TAG_WORDS = {
  sending: 'sending',
  quiet: 'not sending yet',
  // CVL-500: the owner's own visits arrived and nobody else's yet — the tag works.
  own_visits: 'working, only your own visits so far',
} as const;

/**
 * THE CONNECTION STATE AS WORDS A SENTENCE CAN HOLD, and the account it is to.
 *
 * The same defect as `TAG_WORDS` above, one table further down the payload.
 * `status` is a stored enum and `provider` is a stored slug; Ask cites both,
 * and a citation is quoted VERBATIM — so the sheet was handing a narration
 * `needs_reauth` and `google_search_console` to use as nouns.
 *
 * `status` and `provider` STAY. They are what a caller branches on, they are
 * inside `keepFields`, and a client reading a machine value must keep reading
 * one. `state` and `service` are additive, and the projection cites those.
 *
 * `PROVIDER_TITLES` is the spelling the digest, the inbox briefing and the
 * alerts page already use, so this reader borrows it rather than opening a
 * second vocabulary. It falls back to the SLUG for a provider nobody has
 * shipped support for, which is right for a dashboard label and wrong here —
 * a slug is the exact token this citation may not carry. So an unknown slug
 * gets no phrase, the field is absent and the figure is dropped. Absent beats
 * a machine token in an owner's sentence.
 */
export const CONNECTION_WORDS: Record<ConnectionStatus, string> = {
  connected: 'connected',
  needs_reauth: 'needs reconnecting',
  disconnected: 'not connected',
};

export const PROVIDER_WORDS: Record<string, string> = {
  ...PROVIDER_TITLES,
  // Our connections row says `google_business_profile`; the shared table is
  // keyed on Pipedream's own slug for the same product, which is the one
  // rename `pipedreamSlug` exists for (apps/connect-server/lib/
  // connect-channels.ts). Both spellings can be in the column, so both resolve.
  google_business_profile: PROVIDER_TITLES.google_my_business ?? 'Google Business Profile',
};

export const whoami: McpTool = {
  ...spec('cvl_whoami'),
  // NO `mirrors`. Deliberate, and carried over from the archive: nothing on the
  // dashboard introspects a credential, so there is no HTTP twin to be at
  // parity with. `/api/whoami` exists on the REST side as this door's own
  // convenience, not as a mirror of a dashboard view.
  //
  // `budget` IS A KEPT FIELD, and it has to be. The reference page and
  // `llms.txt` both tell a caller to call this tool to read current
  // consumption; with `budget` outside `keepFields`, any caller that also
  // passed `fields` got a response with the one thing they were sent here for
  // stripped out. Advice the product gives has to survive the product's own
  // narrowing.
  async run(ctx) {
    // THE ONE TOOL A NON-TOKEN PRINCIPAL CANNOT BE ANSWERED FOR. Every other
    // tool here reads the workspace and the database; this one's whole answer
    // is about the CREDENTIAL — its id, its expiry, whether it is a demo. The
    // in-process Ask seat (apps/connect-server/lib/ask-tools.ts) holds none of
    // those, and before this check it was answered with `token_id: undefined`
    // and `expires_at: undefined` — a credential description nobody issued.
    // Refusing is the honest answer, and it is a ToolFailure so a caller reads
    // why rather than a 500.
    if (ctx.principal.kind !== 'pat') {
      throw new ToolFailure(
        'cvl_whoami describes a personal access token, and this call did not arrive with one. ' +
          `The caller is ${ctx.principal.name}, which holds no token id and no expiry to report.`,
        { code: 'not_a_token_principal', principal: ctx.principal.kind },
      );
    }
    const buckets = bucketsFor(ctx.credential, ctx.workspaceId, '');
    const remaining = await quotaRemaining(ctx.db, ctx.credential, buckets);
    return {
      evidence: 'indexed',
      workspace_id: ctx.workspaceId,
      token_name: ctx.principal.name,
      token_id: ctx.principal.tokenId,
      scopes: [...ctx.scopes],
      // WHAT THE ROW CARRIES AND THE ROLE WILL NOT LET IT USE. Published rather
      // than silently subtracted: this tool exists so a credential can find out
      // why something was refused without asking a human, and a scope that is
      // visible on the owner's token list but absent from `scopes` here would
      // be the one question it could not answer. Empty on every credential
      // whose creator is an owner, which is almost all of them.
      withheld_scopes: [...(ctx.withheldScopes ?? [])],
      expires_at: ctx.principal.expiresAt,
      is_demo: ctx.principal.isDemo,
      // Named `budget` rather than `quota` because that is the word an owner
      // reading the settings page sees. One vocabulary across the surfaces.
      budget: remaining.map((r) => ({
        bucket: r.bucket,
        scope: r.scope === '' ? 'this credential' : r.scope,
        used: r.used,
        limit: r.limit,
        remaining: r.remaining,
      })),
      // CVL-388 S36a: a running plan trial (the reverse trial, or a promo one), or null.
      trial: await trialFor(ctx.db as never, ctx.workspaceId).catch(() => null),
    };
  },
};

export const workspacesList: McpTool = {
  ...spec('cvl_workspaces_list'),
  // Listed on the workspace-scoped endpoint too since CVL-401 C14: the skills
  // call it first, and the live door's copy is the only read of funnel_wiring.
  async run(ctx) {
    const rows = await ctx.db.query<{ id: string; name: string; site_url: string | null }>(
      'select id, name, site_url from workspaces where id = $1',
      [ctx.workspaceId],
    );
    return {
      evidence: 'indexed',
      workspaces: rows.map((w) => ({ id: w.id, name: w.name, site_url: w.site_url })),
      // Said in the same breath as the answer, per the voice law. A caller that
      // does not know a PAT is single-workspace will otherwise read a list of
      // one as "this account has one workspace", which is a different claim.
      note: 'A personal access token is bound to one workspace. This list is what THIS token reads, not every workspace on the account.',
    };
  },
};

export const connectionsList: McpTool = {
  ...spec('cvl_connections_list'),
  async run(ctx) {
    const all = await listConnections(ctx.db, ctx.workspaceId, ENVIRONMENT);
    // The GitHub connector is off (owner ruling 2026-10-14; features.ts): a stored github row is not listed.
    const rows = GITHUB_CONNECTOR ? all : all.filter((r) => r.provider !== 'github');
    return {
      evidence: 'indexed',
      environment: ENVIRONMENT,
      connections: rows.map((r) => ({
        provider: r.provider,
        // The same two facts in the words a sentence can carry. See
        // CONNECTION_WORDS: the enum and the slug are for branching, these are
        // for quoting.
        service: PROVIDER_WORDS[r.provider],
        status: r.status,
        state: CONNECTION_WORDS[r.status],
        // The ACCOUNT REFERENCE IS NOT RETURNED. It names a repository or a
        // Search Console property, which is the customer's, and a tool result
        // travels into a third-party model's context. Status answers the
        // question a caller actually has; the identifier does not.
        connected_at: r.connected_at,
        last_ok_at: r.last_ok_at,
      })),
    };
  },
};

export const installVerify: McpTool = {
  ...spec('cvl_install_verify'),
  async run(ctx) {
    const rows = await ctx.db.query<{
      last_event_at: string | null;
      events_24h: number;
      own_last_event_at: string | null;
      own_events_24h: number;
    }>(
      // CVL-500: the dashboard's query, verbatim, own visits (own_*) included.
      `with recent as (select occurred_at from events_v2
         where workspace_id = $1 and not is_internal
           and occurred_at > now() - interval '24 hours'
           and received_at > now() - interval '24 hours' - interval '5 minutes'),
     site as (select regexp_replace(lower(substring(
         case when btrim(site_url) ~* '^[a-z][a-z0-9+.-]*://' then btrim(site_url) else 'https://' || btrim(site_url) end
         from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', '') as host
         from workspaces where id = $1),
     own as (select occurred_at from events_v2
         where workspace_id = $1 and is_internal and event_key = 'pageview'
           and occurred_at > now() - interval '24 hours'
           and received_at > now() - interval '24 hours' - interval '5 minutes'
           and right('.' || regexp_replace(lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', ''), length((select host from site)) + 1) = '.' || (select host from site)),
     sent as (select coalesce((select max(occurred_at) from recent),
         (select max(occurred_at) from events_v2 where workspace_id = $1 and not is_internal)) as at)
select (select at from sent)::text as last_event_at,
       (select count(*) from recent)::int as events_24h,
       coalesce((select max(occurred_at) from own),
         case when (select at from sent) is null
           then (select max(occurred_at) from events_v2 where workspace_id = $1 and is_internal and event_key = 'pageview'
             and right('.' || regexp_replace(lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', ''), length((select host from site)) + 1) = '.' || (select host from site)) end)::text as own_last_event_at,
       (select count(*) from own)::int as own_events_24h`,
      [ctx.workspaceId],
    );
    const row = rows[0];
    if (!row) throw new ToolFailure('the install check returned no row, which should not happen.');
    // THE ALL-TIME COUNT IS THIS TOOL'S ALONE (2026-10-04). The dashboard runs the
    // query above every minute on Home and stopped counting all history there,
    // because that opened every month of events on every load. An assistant asks
    // once, and `events_all_time` is part of what this tool returns, so it keeps
    // its own count rather than lose the field.
    // CVL-623: the same count in two halves (event_key is NOT NULL): the visitor events other than bot reports are an
    // index-only count of idx_events_v2_live_recent (its predicate exactly), the bot reports a short read of
    // (workspace_id, event_key). As one count it walked every event of the site and read each row for is_internal
    // [removed when published: a note that named a real site or a private business detail]
    // CVL-863 C3: the visitor half counts up to EVENT_COUNT_CAP and no further, and says when it stopped.
    const total = await siteEventsAllTime(ctx.db, ctx.workspaceId, EVENT_COUNT_CAP);
    const eventsAllTime = total.n;
    // CVL-500: the dashboard's states (tagState), from the same helper — a site whose only events are the
    // [removed when published: a note that named a real site or a private business detail]
    // arrived"; an older own visit is silent, like a visitor's.
    const state = tagStateOf({
      visitorsLastDay: row.events_24h > 0,
      visitorsEver: row.last_event_at !== null,
      ownLastDay: row.own_events_24h > 0,
      ownEver: row.own_last_event_at !== null,
    });
    // MEASURED, and the word is load-bearing: this is a count of events that
    // arrived, not a reading of the connection row that says we pushed a file.
    // The archive's install-verify made the same distinction and it is the
    // difference between "we deployed it" and "it is working".
    return {
      evidence: 'measured',
      installed: row.events_24h > 0,
      // The same fact as `installed`, in the words a sentence can carry. See
      // TAG_WORDS: the boolean is for branching, this is for quoting.
      tag: row.events_24h > 0 ? TAG_WORDS.sending : state === 'own_visits_only' ? TAG_WORDS.own_visits : TAG_WORDS.quiet,
      state,
      last_event_at: row.last_event_at,
      events_last_24h: row.events_24h,
      // The owner's own visits, left out of every report: when the last one arrived, and how many in a day.
      own_visits_last_event_at: row.own_last_event_at,
      own_events_last_24h: row.own_events_24h,
      events_all_time: eventsAllTime,
      events_all_time_capped: total.capped,
      // Backlog 75: whether visits are being recorded, beside whether events arrive.
      replays: await replayStatus(ctx.db, ctx.workspaceId),
      // IMPORTED, NOT TYPED (2026-08-29). These three sentences existed here,
      // in the Install room and in the digest, kept in step by drift tests — and
      // the digest's had drifted in production anyway. `install-copy.ts` is the
      // one definition now; the assistant and the dashboard cannot answer the
      // same question two ways because there is only one set of words.
      what_this_means:
        state === 'sending'
          ? installLine(INSTALL_SENDING, INSTALL_SENDING_DETAIL)
          : state === 'silent'
            ? installLine(INSTALL_SILENT, INSTALL_SILENT_DETAIL)
            : state === 'own_visits_only'
              ? installLine(INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL)
              : installLine(INSTALL_NEVER, INSTALL_NEVER_DETAIL),
    };
  },
};
