// S25 — THE OWNER'S CUSTOM RULES: list, save, remove.
//
// FREE SETUP, like the keyword list: each handler writes or reads one table of
// our own (`seo_custom_rules`, 0183) and makes no request to any provider, so
// none of them passes the budget gate and none of them is on the paid list in
// seo-server.mjs. They take the "Funnels, alerts & tests" right that every free
// /seo/action takes. What a rule COSTS is the crawl it rides on, and that crawl
// is started — and costed — by `run-audit`, never here.
//
// EVERY RULE PASSES THE CRAWLER'S DOOR BEFORE IT IS STORED (seo-custom-rules.mjs).
// The crawler refuses a whole crawl over one rule it does not accept, so a bad
// rule saved here would be a "Crawl the site" button that stops working.
//
// BEFORE 0183 IS APPLIED the table does not exist. Migrations land as one batch
// when the owner says so and this code can ship first, so a missing table is
// answered as the state it is — `not_migrated`, nothing saved — and the crawl
// itself still runs, without rules (readCustomRules answers null).

import { CUSTOM_RULE_LIMITS, checkCustomRule } from './seo-custom-rules.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 42P01 is "relation does not exist": the code is ahead of the database. */
const isMissingTable = (error) => error?.code === '42P01';

const NOT_MIGRATED = {
  status: 'not_migrated',
  reason: 'Custom rules need a database change that has not been applied to this site yet. Nothing was saved.',
};

const RULE_COLUMNS = 'id, purpose, name, kind, expression, source, attribute, negate';

/**
 * This site's rules, oldest first within each list — the order they were
 * added is the order the crawler runs them and the order their columns appear.
 * Null when the table does not exist yet, which is not the same as "no rules".
 */
export async function readCustomRules(pool, ws) {
  try {
    const { rows } = await pool.query(
      `select ${RULE_COLUMNS} from seo_custom_rules
        where workspace_id = $1
        order by purpose, created_at, name`,
      [ws],
    );
    return rows;
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

export function createCustomRuleActions(ctx) {
  const { pool, bust } = ctx;

  return {
    // FREE: what is saved, and the crawler's limits, so the form can say them.
    async 'custom-rules'(ws) {
      const rules = await readCustomRules(pool, ws);
      if (rules === null) return NOT_MIGRATED;
      return { status: 'listed', rules, limits: CUSTOM_RULE_LIMITS };
    },

    // FREE: one rule, checked against the crawler's door, then stored.
    async 'save-custom-rule'(ws, body) {
      const checked = checkCustomRule(body);
      if (!checked.ok) return { status: 'refused', reason: checked.reason };
      const { rule } = checked;
      try {
        // THE CAP IS THE CRAWLER'S, PER LIST. Counted rather than trusted to a
        // form: a rule past it would be left out of every crawl.
        const { rows: counted } = await pool.query(
          `select count(*)::int as n from seo_custom_rules where workspace_id = $1 and purpose = $2`,
          [ws, rule.purpose],
        );
        if (Number(counted[0]?.n ?? 0) >= CUSTOM_RULE_LIMITS.maxRules) {
          return {
            status: 'refused',
            reason: `This site already has ${CUSTOM_RULE_LIMITS.maxRules} rules of this kind, which is as many as one `
              + 'crawl can run. Remove one first.',
          };
        }
        // `on conflict do nothing` so a duplicate name is an ANSWER, not a
        // unique-violation the owner reads as a broken button. Two rules of
        // one list with one name collapse into one column of the results, and
        // the crawler refuses them for exactly that reason.
        const { rows } = await pool.query(
          `insert into seo_custom_rules
             (workspace_id, purpose, name, kind, expression, source, attribute, negate)
           values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (workspace_id, purpose, name) do nothing
           returning ${RULE_COLUMNS}`,
          [ws, rule.purpose, rule.name, rule.kind, rule.expression, rule.source, rule.attribute, rule.negate],
        );
        if (!rows[0]) {
          return {
            status: 'refused',
            reason: `A rule called “${rule.name}” is already in this list. Give this one another name.`,
          };
        }
        bust(ws);
        return { status: 'saved', rule: rows[0] };
      } catch (error) {
        if (isMissingTable(error)) return NOT_MIGRATED;
        throw error;
      }
    },

    // FREE: remove one rule. The WHERE carries the workspace, so an id from
    // another site matches nothing rather than reaching across.
    async 'remove-custom-rule'(ws, body) {
      const id = String(body?.id ?? '');
      const notFound = { status: 'not_found', reason: 'That rule is not saved for this site, so nothing was changed.' };
      // Checked before the query: a malformed id would otherwise be a uuid
      // cast error, which reads as a failure rather than as "no such rule".
      if (!UUID_RE.test(id)) return notFound;
      try {
        const { rows } = await pool.query(
          `delete from seo_custom_rules where workspace_id = $1 and id = $2 returning id`,
          [ws, id],
        );
        if (!rows[0]) return notFound;
        bust(ws);
        // What earlier crawls found with it stays on those crawls: removing a
        // rule is a decision about the next crawl, not a claim about the last.
        return { status: 'removed', id };
      } catch (error) {
        if (isMissingTable(error)) return NOT_MIGRATED;
        throw error;
      }
    },
  };
}
