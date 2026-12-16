import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * One page's heatmap, shared by the two doors' S7 suites
 * (`heatmap-tool.test.ts` here, `.archive/web/tests/493-agent-surface-s7`).
 *
 * Visits two days back (inside the default 30-day window on any clock), each
 * opening the page and clicking. Clicks name their target the way the tracker
 * does (`elements[0]` the target, `[1]` its parent); pointer samples name the
 * element under the pointer, innermost first, with an id the click chain
 * leaves out — so placing an element exercises the containment match.
 */
export const HEATMAP_PATH = '/pricing';

/** The clicked elements, busiest first, and where each sits on a 1280-px page. */
export const TARGETS = [
  { tag: 'a', cls: 'cta', parent: 'div.hero', text: 'Start free', x: 30, y: 420, inner: 'span' },
  { tag: 'button', cls: 'plan', parent: 'section.plans', text: 'Choose plan', x: 62, y: 1180, inner: 'span' },
  { tag: 'a', cls: 'faq', parent: 'div.faq', text: 'Questions', x: 45, y: 1900, inner: 'b' },
  { tag: 'a', cls: 'demo', parent: 'div.hero', text: 'Open the demo', x: 52, y: 470, inner: 'i' },
  { tag: 'button', cls: 'menu', parent: 'nav.top', text: 'Menu', x: 90, y: 30, inner: 'svg' },
  { tag: 'a', cls: 'foot', parent: 'footer.site', text: 'Contact', x: 20, y: 2800, inner: 'span' },
] as const;

const iso = (ms: number) => new Date(ms).toISOString();

export interface HeatmapSeed {
  /** Clicks seeded per device. */
  clicks: { desktop: number; mobile: number };
  visits: { desktop: number; mobile: number };
}

/**
 * `desktopVisits` visits on desktop and `mobileVisits` on a phone. Target i
 * is clicked once in each visit but the last i, so the ranks are the order of
 * TARGETS: n visits give n + (n-1) + … clicks over the six targets.
 */
export async function seedHeatmap(
  driver: PgDriver,
  workspaceId: string,
  options: { desktopVisits: number; mobileVisits?: number; siteUrl?: string | null } = { desktopVisits: 10 },
): Promise<HeatmapSeed> {
  const at = Math.floor((Date.now() - 2 * 86_400_000) / 1000) * 1000;
  const clicks = { desktop: 0, mobile: 0 };
  if (options.siteUrl !== null) {
    await driver.exec('update workspaces set site_url = $2 where id = $1', [workspaceId, options.siteUrl ?? 'https://example.com']);
  }
  const plan: Array<['desktop' | 'mobile', number]> = [['desktop', options.desktopVisits], ['mobile', options.mobileVisits ?? 0]];
  for (const [device, count] of plan) {
    for (let v = 0; v < count; v++) {
      const visitor = randomUUID();
      const session = `hm-${randomUUID().slice(0, 8)}`;
      const t0 = at + v * 60_000;
      await driver.exec('insert into visitors (id, workspace_id, anonymous_id) values ($1, $2, $3)', [visitor, workspaceId, `anon-${visitor}`]);
      await driver.exec(
        `insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, entry_path, exit_path, event_count)
         values ($1, $2, $3, $4, $5, $6, $6, 2)`,
        [workspaceId, session, visitor, iso(t0), iso(t0 + 30_000), HEATMAP_PATH],
      );
      const event = (key: string, offset: number, properties: Record<string, unknown>) =>
        driver.exec(
          `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, device_type, properties, is_internal)
           values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $6, $7, $8::jsonb, false)`,
          [workspaceId, key, visitor, session, HEATMAP_PATH, iso(t0 + offset), device, JSON.stringify(properties)],
        );
      await event('pageview', 0, {});
      await event('pageleave', 29_000, { max_scroll: v % 2 === 0 ? 100 : 50 });
      for (let k = 0; k < TARGETS.length; k++) {
        if (v >= count - k) continue;
        const target = TARGETS[k]!;
        const [ptag, pcls] = target.parent.split('.');
        await event('autocapture', 1_000 + k * 1_000, {
          type: 'click',
          x_pct: target.x,
          y_pct: 40,
          elements: [{ tag: target.tag, classes: [target.cls], text: target.text }, { tag: ptag, classes: [pcls] }],
        });
        clicks[device]++;
        const chain = `${target.inner}<${target.tag}#t${k}.${target.cls}<${target.parent}`;
        await driver.exec(
          `insert into heatmap_points (workspace_id, session_id, path, x_pct, y_pct, viewport_w, viewport_h, device, element_chain,
             occurred_at, received_at, page_y_pct, doc_h, y_abs, x_pct_doc, target_fixed)
           values ($1, $2, $3, $4, 40, 1280, 800, $5, $6, $7, $7, null, 3000, $8, $4, false)`,
          [workspaceId, session, HEATMAP_PATH, target.x, device, chain, iso(t0 + 1_000 + k * 1_000), target.y],
        );
      }
    }
  }
  return { clicks, visits: { desktop: options.desktopVisits, mobile: options.mobileVisits ?? 0 } };
}

/** A screenshot row for the page, as the capture job leaves it. */
export async function seedScreenshot(driver: PgDriver, workspaceId: string, device: 'desktop' | 'mobile', storagePath = `${workspaceId}/${device}/pricing.png`): Promise<string> {
  await driver.exec(
    `insert into screenshots (workspace_id, path, device, status, storage_path, viewport_w, viewport_h, captured_at, full_page, page_h)
     values ($1, $2, $3, 'captured', $4, 1280, 800, now() - interval '1 day', true, 3000)
     on conflict (workspace_id, path, device) do update set status = 'captured', storage_path = excluded.storage_path, captured_at = excluded.captured_at`,
    [workspaceId, HEATMAP_PATH, device, storagePath],
  );
  return storagePath;
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  // CRC is not checked by the reader under test; a zero keeps this helper short.
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

/** A page-like RGB PNG: banded sections with text-like stripes, `width` x `height`. */
export function pagePng(width = 1280, height = 3000): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    const band = Math.floor(y / 400) % 2 === 0 ? 250 : 236;
    for (let x = 0; x < width; x++) {
      const text = y % 40 < 14 && x % 9 < 6 && x > 120 && x < 1100 && (y >> 3) % 5 !== 0;
      const v = text ? 40 : band;
      raw[row + 1 + x * 3] = v;
      raw[row + 2 + x * 3] = v;
      raw[row + 3 + x * 3] = text ? 60 : band + 4 > 255 ? 255 : band + 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
