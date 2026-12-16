// CVL-994 A9: database TLS, verified. Every connection that leaves this machine checks the server's certificate
// against the Supabase 2021 root CA pinned in certs/ (the spider pins the same file for the same pooler) and checks
// the host name: what libpq calls verify-full. Before this, the workbench encrypted but trusted any certificate.
// `pg` lets a query parameter in the address replace the TLS settings (?sslmode=, ?ssl=) or the host (?host=), so an
// address with any query is refused here rather than quietly weakening the check. Loopback (the checks) has no TLS.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CA_PATH = fileURLToPath(new URL('./certs/supabase-prod-ca-2021.crt', import.meta.url));
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
let ca = null;

/** The `ssl` setting for a database address: false on this machine, else the pinned CA with the host name checked. */
export function dbTls(url) {
  const u = new URL(url);
  if (u.search) throw new Error(`The workbench refuses a database address with ?${[...u.searchParams.keys()].join(', ?')}: it could weaken or redirect the verified TLS. Remove it from the address.`);
  if (LOOPBACK.has(u.hostname)) return false;
  ca ??= readFileSync(CA_PATH, 'utf8');
  return { ca, rejectUnauthorized: true, servername: u.hostname };
}
