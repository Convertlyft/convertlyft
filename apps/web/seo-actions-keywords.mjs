// SEO room wave 2 (R2) — the FREE writes behind Rank tracking's schedule and
// city (P3) and the Saved keywords list (P2).
//
// Every handler here writes our own tables and reaches no provider; that is
// held as a source rule by seo-money-boundary.test.ts. None of them buys
// anything when it is pressed:
//   - a schedule changes WHICH batch days buy a market from then on — the
//     price per check is unchanged, and the screen states the month at the new
//     cadence before the owner saves;
//   - saving a keyword keeps it on a list. Tracking it is a separate step
//     (`set-rank-targets`), because tracking is a check bought on a schedule
//     and saving is not — open-seo keeps the two apart for the same reason.
import { DEFAULT_DAILY_OPERATOR_COST_CAP_USD, cleanDevice, cleanLocale } from './seo-guards.mjs';

export const RANK_SCHEDULES = ['daily', 'weekly', 'monthly', 'manual'];
/** The most keywords one save, tag or delete may name. */
export const MAX_SAVED_PER_CALL = 500;
/** Tags per keyword, and the length of one. */
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 40;

const NOT_MIGRATED = {
  status: 'not_migrated',
  reason:
    'This needs a database change that has not been applied to this site yet. Nothing was saved ' +
    'and nothing already tracked was touched.',
};

/** 42703 undefined column, 42P01 undefined table: migration 0223 is not in yet. */
function isNotMigrated(error) {
  return error?.code === '42703' || error?.code === '42P01';
}

/** The keywords a call names: trimmed, lower-cased, de-duplicated, in order. */
export function cleanSavedKeywords(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const raw of list) {
    const keyword = String(raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!keyword || keyword.length > 120 || out.includes(keyword)) continue;
    out.push(keyword);
  }
  if (out.length === 0) throw new Error('Name at least one keyword. Nothing was changed.');
  if (out.length > MAX_SAVED_PER_CALL) {
    throw new Error(`That is ${out.length} keywords; one change can name up to ${MAX_SAVED_PER_CALL}. Nothing was changed.`);
  }
  return out;
}

/** Tags as an owner typed them: trimmed, de-duplicated (case-blind), at most ten. */
export function cleanTags(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const raw of list) {
    const tag = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH || /[\u0000-\u001f]/.test(tag)) {
      throw new Error(`A tag can be up to ${MAX_TAG_LENGTH} characters of plain text. Nothing was changed.`);
    }
    if (!out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  if (out.length > MAX_TAGS) throw new Error(`Up to ${MAX_TAGS} tags at a time. Nothing was changed.`);
  return out;
}

/** The provider's name for a city, or null for a whole country. A label only. */
export function cleanLocationName(value) {
  if (value == null || value === '') return null;
  const name = String(value).trim();
  if (name.length > 200 || /[\u0000-\u001f]/.test(name)) {
    throw new Error('That place name was not recognised, so nothing was saved. Pick one from the list.');
  }
  return name;
}

/** The keyword half of the action map. See createSeoActions for what `ctx` carries;
 *  `marketsQuote(ws, change)` is its quote, each market at its own schedule. */
export function createKeywordActions(ctx) {
  const { pool, bust, marketsQuote } = ctx;

  /**
   * THE DAILY CEILING, BEFORE A SCHEDULE IS SAVED (scale review). Every
   * scheduled market falls due on the first Monday of a month, and the batch
   * refuses a day that costs more than the site's daily ceiling — so a schedule
   * whose dearest day is over it would be saved and then never bought. Said
   * before the press (preview) and refused at it. The ceiling is the same one
   * the batch reads; there is no monthly ceiling to check against.
   */
  async function overCeiling(ws, quote) {
    const { rows } = await pool.query(
      'select operator_daily_cost_cap_usd::text as cap from workspaces where id = $1',
      [ws],
    );
    const capUsd = rows[0]?.cap != null ? Number(rows[0].cap) : DEFAULT_DAILY_OPERATOR_COST_CAP_USD;
    if (!(quote.worstDayUsd > capUsd)) return null;
    // CVL-446 #7: never the dollar cost or cap (the $ stays in server logs only).
    return 'On the day every market is checked, this site would go past today\'s limit for paid search data, so that day\'s check would not be bought.';
  }

  return {
    // FREE. One market's schedule and, for a city, its place name. It changes
    // which batch days buy the market from now on (the batch asks
    // `rankMarketsDueOn`), never what one check costs, and buys nothing now.
    async 'configure-rank-market'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const schedule = body.schedule == null ? null : String(body.schedule);
      if (schedule != null && !RANK_SCHEDULES.includes(schedule)) {
        throw new Error('A market is checked daily, weekly, monthly or only when you press Check now. Nothing was saved.');
      }
      const setName = Object.hasOwn(body, 'location_name');
      const locationName = setName ? cleanLocationName(body.location_name) : null;
      if (schedule == null && !setName) throw new Error('Nothing to change was named, so nothing was saved.');
      // THE MONTH AT THE NEW SCHEDULE, from the server, before and after Save.
      let quote = null;
      let over = null;
      if (schedule != null && marketsQuote) {
        try {
          quote = await marketsQuote(ws, { locationCode, languageCode, device, schedule });
        } catch (error) {
          if (isNotMigrated(error)) return NOT_MIGRATED;
          throw error;
        }
        over = schedule === 'manual' ? null : await overCeiling(ws, quote);
      }
      if (body.preview === true) {
        return { status: 'quote', quote, overLimit: Boolean(over), ...(over ? { reason: over } : {}) };
      }
      if (over) return { status: 'limit_reached', reason: `${over} Nothing was saved.`, quote };
      let rows;
      try {
        ({ rows } = await pool.query(
          `update seo_rank_targets
              set schedule = coalesce($5, schedule),
                  location_name = case when $6::boolean then $7 else location_name end,
                  updated_at = now()
            where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
            returning schedule, location_name`,
          [ws, locationCode, languageCode, device, schedule, setName, locationName],
        ));
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
      if (!rows[0]) {
        return {
          status: 'not_found',
          reason: 'That market is not being tracked for this site, so nothing was changed.',
        };
      }
      bust(ws);
      return { status: 'saved', schedule: rows[0].schedule, locationName: rows[0].location_name, ...(quote ? { quote } : {}) };
    },

    // FREE. Keep keywords for later, in the country they were researched in.
    // Tags given here are added to any the keyword already has. Nothing is
    // tracked and nothing is bought.
    async 'save-keywords'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const keywords = cleanSavedKeywords(body.keywords);
      const tags = cleanTags(body.tags);
      try {
        const { rows: before } = await pool.query(
          `select keyword from seo_saved_keywords
            where workspace_id = $1 and location_code = $2 and language_code = $3 and keyword = any($4::text[])`,
          [ws, locationCode, languageCode, keywords],
        );
        await pool.query(
          `insert into seo_saved_keywords (workspace_id, location_code, language_code, keyword, tags)
           select $1, $2, $3, k, $5::text[] from unnest($4::text[]) as k
           on conflict (workspace_id, location_code, language_code, keyword) do update
             set tags = array(select distinct t from unnest(seo_saved_keywords.tags || excluded.tags) as t order by t)`,
          [ws, locationCode, languageCode, keywords, tags],
        );
        bust(ws);
        return { status: 'saved', saved: keywords.length - before.length, alreadySaved: before.length };
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
    },

    // FREE. Add and/or remove tags on saved keywords.
    async 'tag-saved-keywords'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const keywords = cleanSavedKeywords(body.keywords);
      const add = cleanTags(body.add);
      const remove = cleanTags(body.remove);
      if (add.length === 0 && remove.length === 0) throw new Error('No tag was named, so nothing was changed.');
      try {
        const { rows } = await pool.query(
          `update seo_saved_keywords
              set tags = array(
                select distinct t from unnest(tags || $5::text[]) as t
                 where not (lower(t) = any(select lower(r) from unnest($6::text[]) as r))
                 order by t)
            where workspace_id = $1 and location_code = $2 and language_code = $3 and keyword = any($4::text[])
            returning keyword`,
          [ws, locationCode, languageCode, keywords, add, remove],
        );
        bust(ws);
        return { status: 'saved', changed: rows.length };
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
    },

    // FREE. Rename a tag everywhere it is used, or remove it (an empty `to`).
    async 'rename-saved-tag'(ws, body) {
      const [from] = cleanTags([body.from]);
      const to = cleanTags([body.to])[0] ?? null;
      if (!from) throw new Error('Name the tag to change. Nothing was changed.');
      try {
        const { rows } = await pool.query(
          `update seo_saved_keywords
              set tags = array(
                select distinct x from (
                  select case when lower(t) = lower($2) then $3 else t end as x from unnest(tags) as t) y
                 where x is not null
                 order by x)
            where workspace_id = $1 and exists (select 1 from unnest(tags) as t where lower(t) = lower($2))
            returning keyword`,
          [ws, from, to],
        );
        bust(ws);
        return { status: 'saved', changed: rows.length };
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
    },

    // FREE. Re-open a research pull already stored — its rows were bought once
    // and are kept, so looking at an older one again costs nothing. The raw
    // provider item stays in the database; the grid reads the named fields.
    async 'research-pull'(ws, body) {
      const id = String(body.id ?? '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('That research was not recognised. Nothing was read.');
      const { rows } = await pool.query(
        `select seed, location_code, language_code, taken_on, cost_usd, results,
                to_jsonb(kr) ->> 'mode' as mode
           from seo_keyword_research kr where workspace_id = $1 and id = $2::uuid`,
        [ws, id],
      );
      const pull = rows[0];
      if (!pull) return { status: 'not_found', reason: 'That research is not stored for this site.' };
      const results = (Array.isArray(pull.results) ? pull.results : []).map(({ raw, ...row }) => row);
      return {
        status: 'read',
        pull: {
          id,
          seed: pull.seed,
          locationCode: pull.location_code,
          languageCode: pull.language_code,
          takenOn: pull.taken_on instanceof Date ? pull.taken_on.toISOString().slice(0, 10) : String(pull.taken_on),
          costUsd: pull.cost_usd == null ? null : Number(pull.cost_usd),
          mode: pull.mode,
          results,
        },
      };
    },

    // FREE. Take keywords off the saved list. Tracking is not touched: a saved
    // keyword that is also tracked keeps being checked until it is untracked.
    async 'delete-saved-keywords'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const keywords = cleanSavedKeywords(body.keywords);
      try {
        const { rows } = await pool.query(
          `delete from seo_saved_keywords
            where workspace_id = $1 and location_code = $2 and language_code = $3 and keyword = any($4::text[])
            returning keyword`,
          [ws, locationCode, languageCode, keywords],
        );
        bust(ws);
        return { status: 'deleted', deleted: rows.length };
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
    },
  };
}
