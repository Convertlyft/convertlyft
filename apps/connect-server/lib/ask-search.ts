/**
 * READING ABOUT THE CORPUS, rather than reading one turn of it.
 *
 * Split out of `ask-store.ts` when that file reached this repo's 500-line
 * ceiling, the same way `ask-turn.ts` was split out of `ask-routes.ts`. The
 * seam is real and not arbitrary: everything in `ask-store.ts` is the LIFECYCLE
 * of a thread — open it, start a turn, finish it, read it back, rename,
 * archive. Everything here is a QUESTION ABOUT the threads that already exist:
 * find the one I remember, and tell me which expertise has been earning its
 * place. Neither of these is on the path of a turn, and nothing here writes.
 */
import type { PgDriver } from './connections-store.ts';
import type { AskConversation } from './ask-store.ts';

/** How many threads a search returns before it asks the caller to narrow. */
export const SEARCH_LIMIT = 20;

/** A query longer than this is not a search, it is a paste. */
const SEARCH_MAX = 200;

/**
 * FINDING A THREAD BY WHAT IS IN IT (T5.1).
 *
 * `listConversations` has no text predicate and no offset, and caps at 200. Past
 * that, an older thread is not slow to reach — it is unreachable through the API
 * altogether. This is the way back to it.
 *
 * ORDERED SQL, WHICH IS A MEASURED DECISION RATHER THAN A SHORTCUT. The ladder
 * in `JARVIS-BASELINE.md §3` is SQL, then trigram, then vectors above two
 * hundred rows; the corpus was re-measured on 2026-09-07 at 167 turns across 109
 * conversations, so the first rung has not been left. When it is, the next rung
 * is trigram — not vectors.
 *
 * THE QUERY IS A LITERAL PHRASE, AND `strpos` IS HOW THAT IS GUARANTEED. `like`
 * would make `%` and `_` into operators and leave an escaping routine as the
 * only thing standing between a caller and a full-table wildcard; `strpos` has
 * no pattern language at all, so there is nothing to escape and nothing to get
 * wrong. A search for `100%` finds a per-cent sign.
 *
 * CAPPED, WITH NO CURSOR — DELIBERATELY. A capped result says it was capped and
 * asks for a narrower phrase. It does not hand out an offset, because an offset
 * is an invitation to page an unbounded read out of a table this product pays
 * for by the row. One extra row is fetched purely to answer "was there more?"
 * honestly, and is then dropped.
 *
 * `deep` IS THE SECOND STAGE, AND IT IS OPT-IN. Titles are one indexed-ish
 * predicate over a small table and answer instantly; reading every turn's
 * question and answer is the expensive half. The surface runs the cheap one on
 * every keystroke and the expensive one on a pause, so a slow or failed content
 * search leaves the title matches on screen rather than emptying the list.
 */
export async function searchConversations(
  db: PgDriver,
  workspaceId: string,
  query: string,
  opts: { deep?: boolean; limit?: number } = {},
): Promise<{ conversations: AskConversation[]; capped: boolean }> {
  const phrase = query.trim().slice(0, SEARCH_MAX);
  // An empty query matches NOTHING rather than everything. "Show me every
  // thread" is `listConversations`, and it is a different question.
  if (phrase === '') return { conversations: [], capped: false };
  const limit = Math.max(1, Math.min(opts.limit ?? SEARCH_LIMIT, 200));
  const inTurns = opts.deep
    ? `or exists (select 1 from ask_turns t
                  where t.conversation_id = c.id
                    and (strpos(lower(t.question), lower($2)) > 0
                         or strpos(lower(t.answer), lower($2)) > 0))`
    : '';
  const rows = await db.query<AskConversation>(
    `select c.id, c.title,
            to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
            to_char(c.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
       from ask_conversations c
      where c.workspace_id = $1 and not c.archived
        and (strpos(lower(c.title), lower($2)) > 0 ${inTurns})
      -- QUALIFIED, for the reason listConversations states in full: an
      -- unqualified ORDER BY resolves against the second-precision TEXT alias
      -- above and ties every thread touched in the same second.
      order by c.updated_at desc, c.created_at desc
      limit $3`,
    [workspaceId, phrase, limit + 1],
  );
  return { conversations: rows.slice(0, limit), capped: rows.length > limit };
}

/**
 * HOW OFTEN EACH EXPERTISE PACK WAS LOADED, for one workspace.
 *
 * The packs are this product's differentiator and were, until 0150, the only
 * component with no telemetry at all — you could count every tool invocation
 * and not one pack load. This is the counter that was impossible, and it is the
 * same `unnest` shape `tools_used` has always been countable with.
 *
 * A TURN WRITTEN BEFORE 0150 CONTRIBUTES NOTHING, which is the honest answer
 * rather than a convenient one: `unnest` over NULL yields no rows, so those 167
 * turns are absent from the tally instead of appearing as packs that loaded
 * zero times. Nothing about them can be recovered.
 *
 * NO INDEX, DELIBERATELY. The corpus was 167 rows on 2026-09-07; a sequential
 * scan over that is free, and an index added before a reader exists is an index
 * chosen without a measurement. Revisit if a live surface reads this per page
 * load — `(workspace_id, created_at)` is the shape it would want.
 */
export async function skillCounts(
  db: PgDriver,
  workspaceId: string,
): Promise<Array<{ name: string; turns: number }>> {
  const rows = await db.query<{ name: string; turns: string | number }>(
    `select s as name, count(*)::int as turns
       from ask_turns t, unnest(t.skills) as s
      where t.workspace_id = $1
      group by s
      order by turns desc, name asc`,
    [workspaceId],
  );
  return rows.map((r) => ({ name: r.name, turns: Number(r.turns) }));
}
