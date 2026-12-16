/**
 * CVL-618 (review of #1791, H8): the caller's address for GoTrue's per-address /token limit, SET on our outbound
 * request in both headers GoTrue may read: X-Forwarded-For, and Sb-Forwarded-For, which GoTrue v2.197.0 reads only
 * when the project's setting for it is on. `ip` is rate-limit.mjs clientIp's, the platform's own header; nothing here
 * reads X-Forwarded-For from a caller. Nothing for 'unknown': GoTrue then counts the caller, as before. A file of its
 * own so client-ip-source.test.ts allows exactly this one outbound set (as .archive's auth-provider.ts).
 */
export function forwardedFor(ip) {
  return ip && ip !== 'unknown' ? { 'x-forwarded-for': ip, 'sb-forwarded-for': ip } : {};
}
