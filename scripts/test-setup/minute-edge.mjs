/**
 * CVL-388 (CI flakes: oauth #1113, admin-auth on #1133): a rate limit counted per UTC minute (api_quota,
 * admin_rate_limits, the auth/mfa and ingest limiters) splits a burst that straddles a minute boundary across two
 * windows, so the call meant to be refused is allowed. A burst test starts clear of the minute's last seconds instead:
 * it waits at most `marginMs`, and only when it started that close to the edge.
 */
export async function clearOfMinuteEdge(marginMs = 15_000) {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < marginMs) await new Promise((resolve) => setTimeout(resolve, left + 250));
}
