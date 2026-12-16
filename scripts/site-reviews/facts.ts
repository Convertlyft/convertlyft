/**
 * CVL-519 slice 1 — the facts a site review is built from, read the way the customer's own AI app reads
 * them: the MCP door's `cvl_kpi` (buildReportScope + composeKpi + a receipt), in-process, over whole UTC
 * days (G8). So every number in the PDF is the number `cvl_kpi` returns for the same dates, and the
 * receipts let the claim check (S4) and the customer's AI rebuild it. A window too big for one read is read
 * in parts and the counts added (headline.ts, slice 3).
 *
 * `getDb()` (the door's handle) is the read connection: the job points it at the same role the door
 * reads with. Nothing here writes but the receipt.
 */
import { getDb } from '../../packages/db/src/db';
import { writeReceipt } from '../../packages/db/src/receipts';
import type { ReviewKind } from '../../packages/db/src/site-reviews';
import { REVIEWS } from '../../packages/db/src/owner-words';
import { buildReportScope } from '../../.archive/web/lib/report-scope';
import { composeKpi, KpiWindowTooLarge, type KpiReport } from '../../.archive/web/lib/composers/kpi';
import { TooBig, headlineOver, type Fig, type Headline, type PartRead } from './headline';
import { pageFactsOf, runBaselines, type PageFacts } from './pages';
import { checkoutFacts, type CheckoutFacts } from './checkout';
import { errorRows, type ErrorRow } from './errors';
import { visitorFacts, type VisitorFacts } from './visitors';
import { searchFacts, type SearchFacts } from './search';
import type { Said } from './writer';

export interface ReviewFacts {
  /** `added`: the day counting began (workspaces.created_at, the date rule's own day). */
  site: { name: string; host: string | null; added?: string };
  review: { id: string; workspaceId: string; kind: ReviewKind; from: string; to: string };
  /** Visits, the site's result and its rate, read through the door's cvl_kpi (in parts when too big, slice 3). */
  headline: Headline;
  /** Slice 4: landing pages against their kind (cvl_page_baselines); null when that read failed, never the review. */
  pages: PageFacts | null;
  /** G11: the agency's brand when the site's white-label card is set (Settings › Reports), else null. */
  brand: Brand | null;
  /** S2: the way to buy, checked (shops only); null for other sites or when the read failed. */
  checkout?: CheckoutFacts | null;
  /** S2: errors visitors hit in these days (the site's own code or untraced); null when the read failed. */
  errors?: ErrorRow[] | null;
  /** S1: who visited, and the groups marked likely not shoppers under the printed rule; null when the read failed. */
  visitors?: VisitorFacts | null;
  /** S3: search and rivals from stored reads (cvl_seo_overview, cvl_seo_competitors); null when that read failed. */
  search?: SearchFacts | null;
  /** S4: the writer's checked words for each item, filled from these facts; absent when the writer did not run. */
  said?: Said;
  /** S5: phone screenshots of the pages named below their kind, as data URLs, by path (stored captures only). */
  shots?: Record<string, string>;
  /** The v4 cover: the home page's stored desktop and phone captures, as data URLs; absent, the cover shows none. */
  cover?: { desk?: string; phone?: string };
  /** S9: the last ready review of the same kind before these days, and the pages it named; null when none. */
  previous: { from: string; to: string; below: string[] } | null;
}

export interface Brand { name: string | null; logo: string | null; primary: string | null; accent: string | null }

const HEX = /^#[0-9a-f]{6}$/i;
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

/** The card as the review may use it: checked again here (hex colours, an inline image), never a link out. */
export function brandOf(row: { name: string | null; logo: string | null; primary_color: string | null; accent_color: string | null } | undefined): Brand | null {
  if (!row || (!row.name && !row.logo)) return null;
  return {
    name: row.name || null,
    logo: row.logo && LOGO.test(row.logo) ? row.logo : null,
    primary: row.primary_color && HEX.test(row.primary_color) ? row.primary_color : null,
    accent: row.accent_color && HEX.test(row.accent_color) ? row.accent_color : null,
  };
}

/** A plain reason a member reads when the facts cannot be read; the job fails the review with it. */
export class FactsUnavailable extends Error {}

/** The job's way to read one stored screenshot (the private screenshots bucket); absent, no picture is shown. */
export interface GatherOptions { shot?: (storagePath: string) => Promise<Uint8Array | null> }

/** S5: an image's own bytes say its type; anything else is not shown. */
export function dataUrlOf(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes);
  const type = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
    : b[0] === 0xff && b[1] === 0xd8 ? 'jpeg'
      : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null;
  return type ? `data:image/${type};base64,${b.toString('base64')}` : null;
}

export async function gatherFacts(review: ReviewFacts['review'], opts: GatherOptions = {}): Promise<ReviewFacts> {
  const db = await getDb();
  const [site] = await db.rawDriver().query<{ name: string; site_url: string | null; added: string }>(
    'SELECT name, site_url, created_at::date::text AS added FROM workspaces WHERE id = $1', [review.workspaceId]);
  if (!site) throw new FactsUnavailable(REVIEWS.reasons.noSite);
  // One door read: exactly what cvl_kpi answers for these days, with its receipt.
  const read = async (from: string, to: string): Promise<PartRead> => {
    const built = await buildReportScope(review.workspaceId, new URLSearchParams({ from, to }));
    if (!built.ok) throw new FactsUnavailable(REVIEWS.reasons.badDates);
    let kpi: KpiReport;
    try {
      kpi = await composeKpi(db, built.scope);
    } catch (error) {
      if (error instanceof KpiWindowTooLarge) throw new TooBig();
      // CVL-582 S17c GATE 8 (review #1836 r3 HIGH 2): days over an archived month (or a comparison window that reaches
      // one) are the member's range to change: the review fails now, in that sentence, never retried as "our side".
      if ((error as { code?: string } | null)?.code === 'archived') throw new FactsUnavailable((error as Error).message);
      throw error;
    }
    const receipt = await writeReceipt(db.rawDriver(), {
      workspaceId: review.workspaceId,
      scopes: ['sessions:read', 'reports:read'],
      operation: `site review ${review.id} cvl_kpi`,
      query: { window: kpi.window, filters: built.scope.filters, previous_window: kpi.previous_window },
      figures: kpi.kpis,
    });
    const label = (key: string): string => kpi.home?.slots.find((x) => x.key === key)?.label ?? key;
    return {
      visits: kpi.kpis.sessions as Fig,
      result: kpi.kpis.converted_sessions as Fig,
      labels: { visits: label('visits'), result: label('result'), result_rate: label('result_rate') },
      siteType: kpi.home?.result_word.site_type ?? 'unknown',
      receipt,
    };
  };
  try {
    const headline = await headlineOver(read, review.from, review.to);
    // One item that cannot be read drops that item, never the review (v2 §5: drop failing items, never the deck).
    const pages = await runBaselines(db.rawDriver(), review.workspaceId, review.from, review.to).then(pageFactsOf, (error: unknown) => {
      console.error(`[site-reviews] ${review.id} pages item skipped:`, (error as Error)?.message ?? error);
      return null;
    });
    const [card] = await db.rawDriver().query<{ name: string | null; logo: string | null; primary_color: string | null; accent_color: string | null }>(
      'SELECT name, logo, primary_color, accent_color FROM seo_white_label WHERE workspace_id = $1', [review.workspaceId]);
    const [prev] = await db.rawDriver().query<{ from: string; to: string; summary: { below?: string[] } }>(
      `SELECT period_from::text AS "from", period_to::text AS "to", summary FROM site_reviews
        WHERE workspace_id = $1 AND kind = $2 AND status = 'ready' AND period_to < $3::date AND summary IS NOT NULL
        ORDER BY period_to DESC LIMIT 1`, [review.workspaceId, review.kind, review.from]);
    const previous = prev ? { from: prev.from, to: prev.to, below: Array.isArray(prev.summary?.below) ? prev.summary.below : [] } : null;
    const checkout = headline.siteType !== 'shop' ? null
      : await checkoutFacts(db.rawDriver(), review.workspaceId, review.from, review.to).catch((error: unknown) => {
        console.error(`[site-reviews] ${review.id} checkout item skipped:`, (error as Error)?.message ?? error);
        return null;
      });
    const errors = await errorRows(db.rawDriver(), review.workspaceId, review.from, review.to).catch((error: unknown) => {
      console.error(`[site-reviews] ${review.id} errors item skipped:`, (error as Error)?.message ?? error);
      return null;
    });
    const visitors = await visitorFacts(db.rawDriver(), review.workspaceId, review.from, review.to).catch((error: unknown) => {
      console.error(`[site-reviews] ${review.id} visitors item skipped:`, (error as Error)?.message ?? error);
      return null;
    });
    const search = await searchFacts(db.rawDriver(), review.workspaceId, site.added).catch((error: unknown) => {
      console.error(`[site-reviews] ${review.id} search item skipped:`, (error as Error)?.message ?? error);
      return null;
    });
    // S5: the stored phone capture of each page named below its kind (at most three), never a fresh crawl here.
    const capture = async (path: string, device: 'mobile' | 'desktop'): Promise<string | null> => {
      const [cap] = await db.rawDriver().query<{ storage_path: string }>(
        `SELECT storage_path FROM screenshots WHERE workspace_id = $1 AND path = $2 AND device = $3 AND storage_path IS NOT NULL
          ORDER BY captured_at DESC NULLS LAST LIMIT 1`, [review.workspaceId, path, device]);
      const bytes = cap ? await opts.shot!(cap.storage_path).catch(() => null) : null;
      return bytes ? dataUrlOf(bytes) : null;
    };
    const shots: Record<string, string> = {};
    for (const row of opts.shot ? (pages?.below ?? []).slice(0, 3) : []) {
      const url = await capture(row.path, 'mobile');
      if (url) shots[row.path] = url;
    }
    // The v4 cover shows the site itself: its home page as the crawler last saw it, on a desktop and on a phone.
    const cover: { desk?: string; phone?: string } = {};
    if (opts.shot) {
      const [desk, phone] = [await capture('/', 'desktop'), await capture('/', 'mobile')];
      if (desk) cover.desk = desk;
      if (phone) cover.phone = phone;
    }
    return { site: { name: site.name, host: hostOf(site.site_url), added: site.added }, review, headline, pages, checkout, errors, visitors, search, shots, cover, brand: brandOf(card), previous };
  } catch (error) {
    if (error instanceof TooBig) throw new FactsUnavailable(REVIEWS.reasons.tooBig);
    throw error;
  }
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}
