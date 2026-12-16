import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { addMembership, createAuthUser } from '../../../packages/db/src/members.ts';
import { billingSummary, creditLedgerEntries, grantMonthlyCredits } from '../../../packages/db/src/credit-ledger.ts';
import { clawbackCredits, grantCredits } from '../../../packages/db/src/credit-admin.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { attachBillingAccount, setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { rawBilling } from '../lib/billing-payload.ts';
import { shownBilling } from '../lib/billing-shown.ts';
import type { PgDriver } from '../lib/connections-store.ts';

/**
 * Admin A2, customer side: the Billing room's payload carries promo and
 * clawback rows with plain labels and their expiry date, never names the
 * Convertlyft admin who acted, and says when metered work is paused.
 */

const OWNER = '44444444-4444-4444-8444-444444444444';
const ADMIN = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-10-11T12:00:00Z');

let db: ConvertlyftDb;
let ws: string;
let acct: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  const driver = db.rawDriver();
  await createAuthUser(driver, OWNER, 'owner@shop.example', null);
  await createAuthUser(driver, ADMIN, 'admin@convertlyft.example', null);
  ws = (await db.createWorkspace('shop.example')).workspace_id;
  await addMembership(driver, ws, OWNER, 'owner');
  await attachBillingAccount(driver, ws, OWNER);
  await setWorkspacePlan(driver, ws, 'free');
  acct = (await driver.query<{ a: string }>('SELECT billing_account_id AS a FROM workspaces WHERE id = $1', [ws]))[0]!.a;
});

afterAll(async () => {
  await db.close();
});

// guard: CVL-448 (a) — the receipts wire shape (rawCreditLedger, GET /connect/billing/ledger) is retired: credits are a
// hidden cost meter. The admin's grant and clawback still land in the ledger (admin reads it); the owner's payload
// carries no credit figure, label, reason or admin address.
describe('admin grants stay internal', () => {
  it('a grant and a clawback are in the ledger, and the owner\'s billing payload names none of it', async () => {
    const driver = db.rawDriver();
    await grantMonthlyCredits(driver, ws, '2026-10');
    const g = await grantCredits(driver, {
      billingAccountId: acct, credits: 2_000, reason: 'support goodwill',
      expiresAt: new Date('2026-12-15T00:00:00Z'), actorUserId: ADMIN, now: NOW,
    });
    if (!g.ok) throw new Error(g.reason);
    await clawbackCredits(driver, { billingAccountId: acct, grantId: g.entry.id, credits: 500, reason: 'over-granted', actorUserId: ADMIN, now: NOW });
    const kinds = (await creditLedgerEntries(driver, ws, 50)).map((e) => e.entryType).sort();
    expect(kinds).toEqual(['clawback', 'grant', 'promo']);

    const shown = JSON.stringify(await shownBilling(driver as unknown as PgDriver, ws, rawBilling(await billingSummary(driver, ws, { now: NOW }), false)));
    expect(shown).not.toMatch(/goodwill|admin@convertlyft\.example|Added by Convertlyft/i);
    expect(shown).not.toMatch(/"[^"]*(credit|balance)[^"]*":\s*-?\d/i);
  });
});

describe('CVL-448: credits never block, so the payload claims no pause', () => {
  it('an account at zero has a balance and no metered_paused field', async () => {
    const driver = db.rawDriver();
    await clawbackCredits(driver, {
      billingAccountId: acct, credits: PLANS.free.creditsPerMonth * 10, reason: 'abuse', actorUserId: ADMIN, now: NOW,
    });
    const credits = rawBilling(await billingSummary(driver, ws, { now: NOW }), false).credits;
    expect(credits.balance).toBe(0);
    expect('metered_paused' in credits).toBe(false);
  });
});

// guard: CVL-448 (owner 2026-10-22) — credits are a hidden cost meter that never blocks; the removed assertions pinned the retired credit gate and owner-facing credit copy (metered_paused, credit meter/paused lines, credit mail, credit quotes). Their replacements assert the new behaviour.
