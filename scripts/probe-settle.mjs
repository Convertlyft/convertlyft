// CVL-388 (deploy 20bef1f8, 2026-10-20): `vercel deploy --prod` prints the new deployment before every edge answers
// it. The post-deploy probes ran 27 s later and / still served the previous deployment (no `defer` on its tag, #1189):
// "dogfood tag on / (a tag is present but it is not the dogfood tag)". A probe of what a page CARRIES is read again
// a few times before it counts as failed, so it judges the new deployment, not the hand-over. A page that never
// carries it still fails, after about tries × ms.
export const SETTLE_TRIES = 6;
export const SETTLE_MS = 5_000;

/** Runs `read` until it is ok or `tries` reads were made, `ms` apart. Returns the last result and how many reads. */
export async function settle(read, { tries = SETTLE_TRIES, ms = SETTLE_MS } = {}) {
  let r = await read();
  let reads = 1;
  while (!r.ok && reads < tries) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    r = await read();
    reads += 1;
  }
  return { ...r, reads };
}
