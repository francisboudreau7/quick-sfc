/**
 * UI smoke tests (Phase 5.5b safety net): the built app, dist/QuickSFC.html, opened from disk in a
 * headless Chromium, driven as a user would. `npm run test:e2e` builds the app, then runs them.
 * First time on a machine: `npx playwright install chromium`.
 */
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "test/ui",
  testMatch: "**/*.ui.ts",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never", outputFolder: "test/ui/report" }]] : "list",
  outputDir: "test/ui/results",
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1400, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
