import type { GdprMode } from './gdpr-run';

/** Arguments of scripts/gdpr.ts (admin A10). Kept apart from the script so
 *  they can be tested without a database or a process exit. */

export const GDPR_HELP = `Convertlyft GDPR erase / export (super_admin only; there is no UI button).

  DATABASE_URL=... npm run --silent gdpr -- (--account <billing_account_id> | --workspace <workspace_id>)
      --actor <your admin_users user id> --reason "<why, e.g. the request reference>"
      [--apply | --export --out <file.json>]

  (default)  DRY RUN. Prints what would be erased: rows per table, and each
             outside system (spider runs, screenshot and replay objects in
             Storage, Stripe customer, Mautic contact, GoTrue user). Changes
             nothing but admin_audit. The "events" bucket (account-free
             partition archives) is never touched.
  --apply    Erases. Outside systems first, then the database in one
             transaction, then the GoTrue user. Stops at the first failure;
             re-running finishes the job ("already gone" counts as done).
  --export   Writes every row the erase would touch, plus the person's
             GoTrue row (credentials left out), to --out as JSON.

  --account    account termination: the billing account, its owner and every
               workspace on it. The account row, credit_ledger and vendor_calls
               are kept with ids only (decisions §5); admin_audit is redacted,
               never deleted.
  --workspace  one site only: no person, no Stripe, Mautic or GoTrue call.

Every run, dry or applied or refused, writes an admin_audit row. Outside
calls write an intent row, call with that row's id as the idempotency key,
then write the outcome.

Environment for --apply (only the systems that have work are required):
  SEO_SPIDER_BASE_URL, SEO_SPIDER_CRAWLER_TOKEN   spider runs
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY         screenshot + replay objects, GoTrue user
                                                  (always needed: replays are listed per workspace)
  CVL_STRIPE_SECRET_KEY                           Stripe customer
  MAUTIC_URL, MAUTIC_ADMIN_USER, MAUTIC_ADMIN_PASSWORD   Mautic contact

Not done by this tool (owner scope):
  - Backups and PITR: erased rows stay in Supabase's daily backups until they
    age out (PITR is off). After any restore, re-run this erase.
  - Restore drill: owner-run; this tool does not test restores.
  - Spider: no tenant-wide delete endpoint exists; runs this database knows
    of are deleted one by one, anything else is a manual purge.
  - Pipedream: connected accounts are counted, not revoked.
`;

export type GdprArgs =
  | { ok: true; help: true }
  | {
    ok: true; help: false; mode: GdprMode; target: { account?: string; workspace?: string };
    actorId: string | null; reason: string | null; out: string | null;
  }
  | { ok: false; error: string };

export function parseGdprArgs(argv: readonly string[]): GdprArgs {
  if (argv.includes('--help') || argv.includes('-h')) return { ok: true, help: true };
  const value = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    if (i < 0) return null;
    const v = argv[i + 1];
    return v && !v.startsWith('--') ? v : '';
  };
  const known = new Set(['--account', '--workspace', '--actor', '--reason', '--out', '--apply', '--export']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    if (!known.has(a)) return { ok: false, error: `unknown option ${a}` };
  }
  const account = value('--account');
  const workspace = value('--workspace');
  if ((account === null) === (workspace === null)) return { ok: false, error: 'name exactly one of --account or --workspace' };
  if (account === '' || workspace === '') return { ok: false, error: 'the target needs an id' };
  const apply = argv.includes('--apply');
  const exp = argv.includes('--export');
  if (apply && exp) return { ok: false, error: '--apply and --export cannot be combined' };
  const out = value('--out');
  if (exp && !out) return { ok: false, error: '--export needs --out <file.json>' };
  return {
    ok: true, help: false,
    mode: apply ? 'apply' : exp ? 'export' : 'dry-run',
    target: account ? { account } : { workspace: workspace! },
    actorId: value('--actor') || null,
    reason: value('--reason') || null,
    out: out || null,
  };
}
