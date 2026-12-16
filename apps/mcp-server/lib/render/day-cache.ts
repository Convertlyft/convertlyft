/**
 * Drawn pictures, kept for the rest of the site's report day in this process — D10's
 * "cached per page, device and day". The caller puts the day in the key, so a
 * new day is a miss. Bounded by bytes: the oldest entry goes first.
 *
 * Per process, not shared: each server instance draws a page at most once a
 * day, and a cold start draws again. Nothing here outlives a deploy.
 */
export const RENDER_CACHE_MAX_BYTES = 32 * 1024 * 1024;

export class DayCache<T> {
  private readonly entries = new Map<string, { value: T; bytes: number }>();
  private total = 0;
  constructor(private readonly maxBytes = RENDER_CACHE_MAX_BYTES) {}

  get(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // Refresh its place: the most recently read is the last to go.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  set(key: string, value: T, bytes: number): void {
    this.delete(key);
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.total -= entry.bytes;
    }
  }

  delete(key: string): void {
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    this.total -= hit.bytes;
  }

  get size(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.total };
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }
}

/** Today's date in `zone` — the site's report zone (K2), the day its dashboard counts in. */
export function reportDay(zone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
