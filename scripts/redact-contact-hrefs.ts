/**
 * CVL-141 / S1 — one-off stored-PII remediation (HITL entry point).
 *
 * The pre-fix tracker leaked raw contact hrefs into stored
 * `properties->elements` chains: tel:/mailto:/sms: because whitespace-prefixed
 * [removed when published: a note that named a real site or a private business detail]
 * m.me because they are `https:` and put the identifier in the path (CVL-305).
 * This script masks those values in place to the destination without the
 * identifier. Dry-run by default; nothing is written without --apply.
 *
 *   DATABASE_URL=... npm run --silent redact-contact-hrefs           # dry run: prints affected-row count only
 *   DATABASE_URL=... npm run --silent redact-contact-hrefs -- --apply
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow.
 */
import { openDriver } from '../packages/db/src/driver';
import { redactContactHrefs } from '../packages/db/src/redact-contact-hrefs';

const apply = process.argv.includes('--apply');
const driver = await openDriver();
try {
  const { affected } = await redactContactHrefs(driver, { apply });
  if (apply) {
    console.log(`redact-contact-hrefs: masked contact-scheme hrefs in ${affected} events_v2 row(s).`);
  } else {
    console.log(
      `redact-contact-hrefs (DRY RUN): ${affected} events_v2 row(s) carry a raw contact href (tel:/mailto:/sms: or wa.me/m.me). Re-run with --apply to mask them.`,
    );
  }
} finally {
  await driver.close();
}
