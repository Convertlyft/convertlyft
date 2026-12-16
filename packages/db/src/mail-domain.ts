import { Resolver } from 'node:dns/promises';

/**
 * CVL-990 (owner, grill Q13, 24 Nov): can an address's domain receive mail? Asked by the free scan's email door
 * (scan-report-email.ts requestScanEmail) before a request is stored.
 *
 * REFUSED ONLY ON A DEFINITE ANSWER: the domain does not exist (NXDOMAIN), it publishes a null MX (RFC 7505: one MX,
 * "0 ."), or it has no MX and no A or AAAA record (RFC 5321 §5.1: mail falls back to the address). A timeout, SERVFAIL,
 * a refused or broken answer, or anything else the resolver says lets the address through: a slow DNS answer must
 * never block a real visitor. The whole check is held to MAIL_DNS_BUDGET_MS.
 */

/** The three lookups the check makes; node:dns/promises' Resolver has this shape, tests pass a fake. */
export interface MailDns {
  resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

/** The whole check's budget, MX and address lookups together. */
export const MAIL_DNS_BUDGET_MS = 1500;

/** The door's resolver: the platform's own DNS, one try per lookup, so MX then A/AAAA fit inside the budget. */
export const SYSTEM_MAIL_DNS: MailDns = new Resolver({ timeout: 700, tries: 1 });

export const NO_SUCH_DOMAIN = 'That address cannot receive email: its domain does not exist.';
export const NO_MAIL_SERVER = 'That address cannot receive email: its domain has no mail server.';

/** No such domain (ENOTFOUND, NXDOMAIN) or no such record (ENODATA): definite. Every other code is not. */
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;
const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND']);

class NotDefinite extends Error {}

async function verdict(domain: string, dns: MailDns): Promise<string | null> {
  let mx: Array<{ exchange: string; priority: number }>;
  try {
    mx = await dns.resolveMx(domain);
  } catch (error) {
    if (codeOf(error) === 'ENOTFOUND') return NO_SUCH_DOMAIN;
    if (codeOf(error) !== 'ENODATA') throw new NotDefinite(String(codeOf(error) ?? 'error'));
    mx = [];
  }
  if (mx.length > 0) {
    // RFC 7505: a null MX ("0 .", read back with an empty or "." exchange) says the domain takes no mail. Beside a real
    // MX it is a misconfiguration, not a definite no: taken.
    return mx.every((r) => r.exchange === '' || r.exchange === '.') ? NO_MAIL_SERVER : null;
  }
  const addresses = await Promise.allSettled([dns.resolve4(domain), dns.resolve6(domain)]);
  if (addresses.some((a) => a.status === 'fulfilled' && a.value.length > 0)) return null;
  const notDefinite = addresses.find((a) => a.status === 'rejected' && !NO_RECORD.has(codeOf(a.reason) as string));
  if (notDefinite) throw new NotDefinite(String(codeOf((notDefinite as PromiseRejectedResult).reason) ?? 'error'));
  return NO_MAIL_SERVER;
}

/**
 * The visitor's reason when the domain definitely cannot receive mail, else null. Never throws. A lookup that could
 * not answer is logged by its error code alone (never the address or its domain), so a runtime whose DNS fails every
 * time shows in the logs instead of passing silently.
 */
export async function mailDomainRefusal(domain: string, dns: MailDns, budgetMs = MAIL_DNS_BUDGET_MS): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), budgetMs); });
  try {
    const out = await Promise.race([verdict(domain, dns), late]);
    if (out === 'late') {
      console.warn('[cvl-scan-email] mail-domain check not answered in time: taken');
      return null;
    }
    return out;
  } catch (error) {
    console.warn(`[cvl-scan-email] mail-domain check could not answer (${error instanceof NotDefinite ? error.message : 'error'}): taken`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
