/**
 * CVL-388 test-infra (ci-test-audit.md §4, 2026-10-19): 23 test files drive real Chromium, and each one SKIPS
 * when Chromium cannot launch. The CI test job never installed it, so on a fresh runner those files went green
 * while measuring nothing. With CVL_REQUIRE_BROWSER=1 (ci.yml's test job) a missing browser fails the run here,
 * once, before any file can skip. Locally it is unset and nothing changes.
 */
export default async function setup(): Promise<void> {
  if (process.env.CVL_REQUIRE_BROWSER !== '1') return;
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    await browser.close();
  } catch (error) {
    throw new Error(
      `CVL_REQUIRE_BROWSER=1 but Chromium does not launch, so every browser test would skip and measure nothing. Run \`npx playwright install chromium\`. (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}
