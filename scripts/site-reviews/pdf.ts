/**
 * CVL-519 slice 1 — HTML to PDF with Chromium (playwright, as heatmap-capture uses it; the Railway job sets
 * RAILPACK_NODE_PLAYWRIGHT_INSTALL through `playwright: true` in railway-fleet.mjs). One browser per run,
 * one page per review, closed after. Throws when Chromium will not start or print: the job fails that
 * review with a plain reason and gives its place back.
 */
import type { Browser } from 'playwright';
import { PAGE } from './html';

export interface PdfPrinter {
  print(html: string): Promise<{ pdf: Uint8Array; pages: number }>;
  close(): Promise<void>;
}

/** Pages in a PDF Chromium wrote: one `/Type /Page` object each (`/Type /Pages` is the tree, not a page). */
export const countPages = (pdf: Uint8Array): number => (Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length;

export async function chromiumPrinter(): Promise<PdfPrinter> {
  const { chromium } = await import('playwright');
  const browser: Browser = await chromium.launch();
  return {
    async print(html) {
      // No script runs: what a review prints is text and pictures (Orch review #1802: model and visitor words reach it).
      const page = await browser.newPage({ viewport: PAGE, javaScriptEnabled: false });
      try {
        // No network: the review is self-contained, so nothing it prints can reach out (or wait on) anything.
        await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
        await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
        const pdf = await page.pdf({ width: `${PAGE.width}px`, height: `${PAGE.height}px`, printBackground: true });
        return { pdf, pages: countPages(pdf) };
      } finally {
        await page.close();
      }
    },
    close: () => browser.close(),
  };
}
