#!/usr/bin/env node
/**
 * Admin A3 (decisions §6.3): the sandbox "growth" accounts become plan
 * overrides labelled "sandbox test checkout", resettable in one click from the
 * admin plan panel. A GUARDED DATA STEP the coordinator runs once, after 0255
 * is applied — never part of the migration.
 *
 *   DATABASE_URL=... node scripts/admin-sandbox-overrides.mjs                 # dry run: lists candidates
 *   DATABASE_URL=... node scripts/admin-sandbox-overrides.mjs --apply --actor <admin user uuid>
 *
 * A candidate: a paid tier on file (not free, not null), NO Stripe subscription
 * id, and no open override. Each is converted by 0255's
 * `cvl_sandbox_plan_to_override(account, actor)`, which re-checks all three
 * under the account's row lock and refuses otherwise. The effective plan does
 * not change (the override carries the same tier; the paid column goes to
 * 'free'). One transaction: all or nothing. Every conversion is written to
 * admin_audit in that transaction.
 */
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { SUPABASE_SSL } from '../apps/web/supabase-ca.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The accounts the step would convert, as `{ id, plan, owner_email, workspaces }`. */
export async function sandboxCandidates(db) {
  return db.query(
    `select a.id::text, a.plan, u.email as owner_email,
            (select count(*) from workspaces w where w.billing_account_id = a.id)::int as workspaces
       from billing_accounts a left join auth.users u on u.id = a.owner_user_id
      where a.plan is not null and a.plan <> 'free' and a.stripe_subscription_id is null
        and not exists (select 1 from plan_overrides o where o.billing_account_id = a.id and o.closed_at is null)
      order by a.id`,
  );
}

/** Convert every candidate; returns the override ids. Caller owns the transaction. */
export async function convertSandboxAccounts(db, actor) {
  const made = [];
  for (const c of await sandboxCandidates(db)) {
    const [r] = await db.query('select public.cvl_sandbox_plan_to_override($1::uuid, $2::uuid)::text as id', [c.id, actor]);
    await db.query(
      `insert into admin_audit (actor_id, action, target_type, target_id, before, after, reason, outcome)
       values ($1, 'admin.plan.sandbox_to_override', 'billing_account', $2, $3, $4, $5, 'ok')`,
      [actor, c.id, JSON.stringify({ paidPlan: c.plan }), JSON.stringify({ paidPlan: 'free', override: { id: r.id, plan: c.plan, label: 'sandbox test checkout' } }),
        'Sandbox test checkout kept as a resettable override (admin A3 data step)'],
    );
    made.push({ account: c.id, plan: c.plan, override: r.id });
  }
  return made;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. This writes production with --apply; set it deliberately.');
    process.exit(2);
  }
  const apply = process.argv.includes('--apply');
  const actor = process.argv[process.argv.indexOf('--actor') + 1];
  if (apply && (!process.argv.includes('--actor') || !UUID.test(actor ?? ''))) {
    console.error('--apply needs --actor <the admin user uuid> (every money action names a person).');
    process.exit(2);
  }
  const client = new pg.Client({ connectionString: url, ssl: /\.supabase\.(com|co)$/.test(new URL(url).hostname) ? SUPABASE_SSL : undefined });
  await client.connect();
  const db = { query: async (sql, params) => (await client.query(sql, params)).rows };
  try {
    await client.query('BEGIN');
    const candidates = await sandboxCandidates(db);
    console.log(candidates.length === 0 ? 'No candidates.' : 'Candidates (paid tier, no subscription, no open override):');
    for (const c of candidates) console.log(`  ${c.id}  ${c.plan.padEnd(9)} ${c.workspaces} site(s)  ${c.owner_email ?? '(no owner)'}`);
    if (!apply) {
      await client.query('ROLLBACK');
      console.log('\nDry run: nothing written. Re-run with --apply --actor <uuid> to convert.');
      return;
    }
    const made = await convertSandboxAccounts(db, actor);
    await client.query('COMMIT');
    for (const m of made) console.log(`converted ${m.account} → override ${m.override} (${m.plan})`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`admin-sandbox-overrides failed, nothing written: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
