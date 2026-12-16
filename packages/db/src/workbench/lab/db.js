// CVL-994 C8: the product's door for the workbench's read modules. It stands where the lab's db.js stands (the copied
// files import './db.js'), and it is the ONE file under them that is the product's own.
//
// The lab writes every value into the statement as quoted text, because its way in takes no values. Here `lit` and `ts`
// leave a mark in the text instead, and `query` turns each mark into a bound value ($1, $2, ...). So a visitor's or a
// caller's text never becomes part of a statement, and the door can read off which site a statement names.
//
// A statement is sent only when it is one SELECT, it names the caller's site as `workspace_id = <bound value>` at least
// once, and it names no other site that way. It runs alone in a transaction that is read-only and has its own time limit.
// ponytail: the site rule reads the statement's text, it does not parse SQL. It stops a statement with no site and one
// with another site, which is what a new read copied from the lab could get wrong. It does not prove every table in the
// statement is narrowed: packages/db/tests/workbench-reads-cvl994.test.ts shows that for the reads as they are, on two sites.

/** Nothing on this door may run longer, whatever a read asks for. */
export const LIMIT_MS = 20_000;

// A mark is the value as JSON between two control characters. JSON writes every control character as an escape, so a
// value can neither end its own mark nor start another.
const mark = (v) => `\u0001${JSON.stringify(v)}\u0002`;
/** A text value for a statement. Postgres text holds no zero byte, so one is dropped, as the lab does. */
export const lit = (v) => mark(String(v).replace(/\u0000/g, ''));
/** A moment for a statement. */
export const ts = (ms) => `${mark(new Date(ms).toISOString())}::timestamptz`;
export const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

const refused = (message) => Object.assign(new Error(message), { code: 500 });

/**
 * One statement with its values, alone in a read-only transaction with a time limit (never over LIMIT_MS).
 * A statement the database stops for time is answered in words, with status 504, as the lab's door does.
 */
export async function bounded(driver, timeoutMs, sql, params) {
  const ms = Math.min(LIMIT_MS, Math.max(1, Math.trunc(timeoutMs))), started = performance.now();
  try {
    const rows = await driver.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = ${ms}; set transaction read only`);
      return tx.query(sql, params);
    });
    return { rows, ms: Math.round(performance.now() - started) };
  } catch (e) {
    if (e?.code === '57014' && /statement timeout/.test(e.message)) throw Object.assign(new Error(`This took longer than ${ms / 1000} seconds for these dates. Try fewer days.`), { code: 504 });
    throw e;
  }
}

/** The door for one site: what the lab's modules call `db`. They pass a signal second; see `query`. */
export function boundDb(driver, workspaceId, timeoutMs) {
  return {
    // ponytail: the lab's second argument (a signal that withdraws the read) is not taken: the product's pool has no
    // cancel, and the statement's own time limit ends a read nobody waits for. Add a cancel if a screen needs one.
    async query(sql) {
      const params = [];
      const text = String(sql).trim().replace(/\u0001([^\u0001\u0002]*)\u0002/g, (_, json) => `$${params.push(JSON.parse(json))}`);
      // Fixed quoted text ('[]', '(none)') is set aside before the checks, so they read the statement and not its words.
      const bare = text.replace(/'(?:[^']|'')*'/g, "''");
      if (!/^(select|with)\b/i.test(bare) || /[;\u0001\u0002]/.test(bare)) throw refused('A workbench read is one SELECT, and this is not.');
      const sites = [...bare.matchAll(/\bworkspace_id\s*=\s*\$(\d+)/g)].map((m) => params[m[1] - 1]);
      if (!sites.length || sites.some((s) => s !== workspaceId)) throw refused('A workbench read names the caller\'s site as a bound value, and no other site. This one does not.');
      return bounded(driver, timeoutMs, text, params);
    },
  };
}
