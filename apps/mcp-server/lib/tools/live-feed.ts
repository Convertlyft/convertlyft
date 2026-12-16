/**
 * cvl_live_feed — WHAT THE LIVE PAGE IS SHOWING, as a reading (D2, R6).
 *
 * WHAT WAS WRONG, measured on production. The pane sitting on the Live page
 * said nothing was arriving while the page above it said "streaming" — because
 * the pane could not see what the page showed. Two statements about the same
 * site, an inch apart, disagreeing. (S3 fixed the page's half; this is the
 * pane's.)
 *
 * IT READS THE SAME ROWS THE PAGE READS. The newest events for this workspace,
 * internal traffic and filtered bots excluded, newest first — the same predicate
 * `EVENTS_RECENT_SQL` uses for `/events-recent`. A second query with its own
 * idea of "recent" would put the disagreement back. CVL-863 C1: it is also
 * [removed when published: a note that named a real site or a private business detail]
 * index's newest rows.
 *
 * `measured`, because every figure here is counted from this site's own
 * events. The last event's time becomes a citation like any other, which is
 * what lets the answer say when something last arrived instead of guessing.
 */
import { spec, type McpTool, type ToolContext } from '../registry';
import { ACTIONS, STUCK } from '../../../../packages/db/src/owner-words';
import { countedFormSigsSql } from '../../../../packages/db/src/page-types/form-store';
import { EVENT_COUNT_CAP, siteEventsAllTime } from '../../../../packages/db/src/onboarding';

/**
 * WHAT EACH EVENT KEY IS, IN WORDS.
 *
 * `event_key` is a stored token, and this repo's law is that a reading
 * publishes the phrase beside the token rather than letting the rendering
 * invent one — a raw `contact_click` in the middle of an owner's sentence
 * reads as a log line. An unknown key falls back to the token with its
 * underscores opened, which is honest about a key nobody has worded yet.
 */
const EVENT_WORDS: Readonly<Record<string, string>> = {
  pageview: 'a page view',
  click: 'a click',
  contact_click: ACTIONS.contact_click,
  purchase: ACTIONS.purchase,
  exception: STUCK.exception,
  web_vitals: 'a speed reading',
  add_to_cart: ACTIONS.add_to_cart,
  begin_checkout: ACTIONS.checkout_start,
};

// CVL-405: a form event is "started / sent / left a form unsent" only for a form that counts as one on every screen
// (a form named Contact, Lead or Sign-up: countedFormSigsSql, the rule Traffic and Page detail use). A search box, a
// newsletter, a log-in, an unnamed form or a bare `submit` reads as its own key.
const FORM_WORDS: Readonly<Record<string, string>> = {
  form_start: ACTIONS.form_start,
  form_submit: ACTIONS.form_submit,
  form_abandon: ACTIONS.form_abandon,
};

const eventWords = (key: string, countedForm: boolean): string =>
  (countedForm ? FORM_WORDS[key] : undefined) ?? EVENT_WORDS[key] ?? key.replace(/_/g, ' ');

/** How many rows the reading carries. The page holds 60; an answer needs the
 *  shape of what is arriving, not a log, and every row is prompt the owner
 *  pays for. */
const ROWS = 10;

export const liveFeed: McpTool = {
  ...spec('cvl_live_feed'),
  async run(ctx: ToolContext) {
    const rows = await ctx.db.query<{
      at: string;
      key: string;
      path: string | null;
      device: string | null;
      country: string | null;
      counted: boolean;
    }>(
      `select to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at,
              event_key as key, path, device_type as device, country,
              coalesce(event_key in ('form_start', 'form_submit', 'form_abandon')
                and properties->>'form_sig' in ${countedFormSigsSql('$1')}, false) as counted
         from events_v2
        where workspace_id = $1 and not is_internal and event_key <> 'bot_filtered'
        order by occurred_at desc
        limit $2`,
      [ctx.workspaceId, ROWS],
    );

    // [removed when published: a note that named a real site or a private business detail]
    const total = await siteEventsAllTime(ctx.db, ctx.workspaceId, EVENT_COUNT_CAP);

    return {
      evidence: 'measured',
      shown: rows.length,
      total_events: total.n,
      total_events_capped: total.capped,
      // Backlog 73: which events, said — two tools' totals differed by the
      // owner's own visits and nobody could tell why.
      counts: 'total_events is every event this site has sent, all time, except the owner’s own (internal) visits; the tag’s bot-filter reports are included. The visitor events are counted up to 100,000 and no further: when total_events_capped is true the site has sent at least total_events. The same count as cvl_install_verify’s events_all_time.',
      // THE ONE FIGURE THIS READING EXISTS FOR. Null when nothing has ever
      // arrived, which is a different fact from "nothing arrived recently" and
      // has to stay distinguishable.
      last_event_at: rows[0]?.at ?? null,
      events: rows.map(({ counted, ...r }) => ({ ...r, what: eventWords(r.key, counted) })),
      ...(rows.length === 0
        ? {
            limit:
              'Nothing has reached us from this site, so the live view is empty. That is the tag not ' +
              'sending, not a quiet day.',
          }
        : {}),
    };
  },
};
