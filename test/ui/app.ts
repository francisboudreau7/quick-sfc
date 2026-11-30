/**
 * Helpers for the UI smoke tests: open the built app from disk, as a user with no saved settings;
 * type a chart; reach a menu item. The browser's native file pickers are removed, so the app uses
 * its fallbacks (a download to save, a file input to open), which Playwright can drive.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";

export const APP_URL = pathToFileURL(resolve("dist/QuickSFC.html")).href;

/** Opens the app; collects page errors in `errors` (each test checks it is empty). */
export async function openApp(page: Page): Promise<{ errors: string[] }> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w["showOpenFilePicker"];
    delete w["showSaveFilePicker"];
  });
  await page.goto(APP_URL);
  await expect(page.locator("#welcome")).toBeVisible();
  return { errors };
}

/** New chart, then the editor's text replaced by `lines` (as a paste would). */
export async function newChart(page: Page, lines: string[]): Promise<void> {
  await page.locator("#welcome-new").click();
  await expect(page.locator("#editor .cm-content")).toBeVisible();
  await setText(page, lines);
}

/** Replaces the editor's text (window.qsfc.editor.setText), then waits for the compile. */
export async function setText(page: Page, lines: string[]): Promise<void> {
  await page.evaluate((text) => (window as unknown as { qsfc: { editor: { setText(t: string): void } } }).qsfc.editor.setText(text), lines.join("\n"));
  await page.waitForTimeout(400);
}

/** Clicks a top menu button, then an item of it (by its visible name); `sub` opens a submenu first. */
export async function menu(page: Page, button: string, item: string | RegExp, sub?: string, opts: { force?: boolean } = {}): Promise<void> {
  await page.locator(button).click();
  if (sub) await page.getByRole("menuitem", { name: sub, exact: true }).click();
  // a plain item, a checkbox (View options) or a radio (theme, colors)
  const roles = ["menuitem", "menuitemcheckbox", "menuitemradio"] as const;
  const target = page.getByRole(roles[0], { name: item }).or(page.getByRole(roles[1], { name: item })).or(page.getByRole(roles[2], { name: item }));
  await target.first().click(opts);
}

/** The problems listed in the Problems panel, as "CODE" strings. */
export async function problemCodes(page: Page): Promise<string[]> {
  const texts = await page.locator("#problem-list button.problem").allInnerTexts();
  return texts.map((t) => /\b[EW]\d{3}\b/.exec(t)?.[0] ?? t);
}

export const SFC = [
  "sfc main",
  "init idle",
  "-- start_btn",
  "step fill 2s",
  "  N: valve := 1;",
  "-- fill.done",
  "step drain",
  "-- NOT level_ok -> idle",
];
