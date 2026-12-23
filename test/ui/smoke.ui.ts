/**
 * UI smoke tests (Phase 5.5b safety net): the flows app/main.ts wires together, in the built app.
 * Every test also checks that the page logged no error.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { APP_URL, SFC, menu, newChart, openApp, problemCodes, setText } from "./app.js";
import { chartLink } from "../../app/share.js";
import { SHOWCASE_CHART } from "../../scripts/showcase-chart.js";

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  ({ errors } = await openApp(page));
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("new chart: the code draws the diagram and the tag list; no problems", async ({ page }) => {
  await newChart(page, SFC);
  const svg = page.locator("#stage svg.qsfc");
  await expect(svg).toBeVisible();
  for (const name of ["idle", "fill", "drain"]) await expect(svg.locator(".qsfc-step", { hasText: name }).first()).toBeVisible();
  expect(await problemCodes(page)).toEqual([]);
  await expect(page.locator("#tag-body")).toContainText("start_btn");
  await expect(page.locator("#tag-body")).toContainText("valve");
});

test("typing: a slip is listed, its quick fix repairs it", async ({ page }) => {
  await newChart(page, ["sfc main", "init idle", "-- start", "step fill 2s", "-- fill.Count == 5 -> idle"]);
  await expect.poll(() => problemCodes(page)).toEqual(["E420"]);
  await page.locator(".cm-lintRange-error").first().hover();
  await page.getByRole("button", { name: /Write =/ }).click();
  await expect(page.locator("#editor .cm-content")).toContainText("fill.Count = 5");
  await expect.poll(() => problemCodes(page)).toEqual([]);
});

test("typing in the editor updates the diagram", async ({ page }) => {
  await newChart(page, SFC);
  // rename the step `drain` by typing over its name
  await page.locator("#editor .cm-line", { hasText: "step drain" }).getByText("drain").dblclick();
  await page.keyboard.type("rinse");
  await expect(page.locator("#editor .cm-content")).toContainText("step rinse");
  await expect(page.locator("#stage svg.qsfc .qsfc-step", { hasText: "rinse" })).toBeVisible();
  await expect(page.locator("#stage svg.qsfc .qsfc-step", { hasText: "drain" })).toHaveCount(0);
});

test("export: File → Export → Studio 5000 L5X downloads the program", async ({ page }) => {
  await newChart(page, SFC);
  const download = page.waitForEvent("download");
  await menu(page, "#file-btn", /Studio 5000 L5X/, "Export");
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.L5X$/);
  const text = readFileSync(await file.path(), "utf8");
  expect(text).toContain("<RSLogix5000Content");
  expect(text).toContain('<Routine Name="main" Type="SFC">');
  expect(text).toContain('Operand="Step_001"');
});

test("save: Save downloads the .qsfc text when there is no file picker", async ({ page }) => {
  await newChart(page, SFC);
  const download = page.waitForEvent("download");
  await menu(page, "#file-btn", /^Save/);
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.qsfc$/);
  expect(readFileSync(await file.path(), "utf8").replace(/\r\n/g, "\n").trim()).toBe(SFC.join("\n"));
});

test("import: a Studio L5X program opens as qSFC, its ladder drawn", async ({ page }) => {
  const chooser = page.waitForEvent("filechooser");
  await menu(page, "#file-btn", /Studio 5000 L5X program/, "Import");
  await (await chooser).setFiles("testpack/tp16_ladder.L5X");
  await expect(page.locator("#imp")).toBeVisible();
  await page.locator("#imp-open").click();
  await expect(page.locator("#editor .cm-content")).toContainText("ladder tp16_ladder");
  await expect(page.locator("#stage svg.qsfc-ladder")).toBeVisible();
  // no errors (tp16 has two expected warnings: W801 on rung 7, W603 for its empty routine)
  expect((await problemCodes(page)).filter((c) => c.startsWith("E"))).toEqual([]);
});

test("tidy: a Studio L5X shows before and after", async ({ page }) => {
  const chooser = page.waitForEvent("filechooser");
  await menu(page, "#file-btn", /Tidy a Studio 5000 L5X/, "Import");
  await (await chooser).setFiles("testpack/tp14_import.L5X");
  await expect(page.locator("#tidy")).toBeVisible();
  await expect(page.locator("#tidy-before svg")).toBeVisible();
  await expect(page.locator("#tidy-after svg")).toBeVisible();
  await page.locator("#tidy-cancel").click();
  await expect(page.locator("#tidy")).toBeHidden();
});

test("simulate: an input fires a transition; stop ends it", async ({ page }) => {
  await newChart(page, SFC);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  const active = page.locator("#stage svg .qsfc-step.qsfc-sim-active");
  await expect(active).toContainText("idle");
  await page.locator('#stage svg [data-input="start_btn"]').first().click();
  await expect(active).toContainText("fill");
  await expect(page.locator("#tag-body")).toContainText("valve");
  await page.locator("#sim-stop").click();
  await expect(page.locator("#sim-bar")).toBeHidden();
});

test("simulate a ladder: the rung's power and values show", async ({ page }) => {
  await newChart(page, ["ladder main", "rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |", "rung motor  [TON t1 2s]"]);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  await page.locator('#stage svg [data-input="start_btn"]').first().click();
  await expect(page.locator("#stage svg .ld-p").first()).toBeAttached();
  await page.locator("#sim-stop").click();
});

test("examples: each one opens, draws and has no errors", async ({ page }) => {
  await page.locator("#examples-btn").click();
  const count = await page.locator("#example-items [role=menuitem]").count();
  expect(count).toBeGreaterThan(5);
  await page.keyboard.press("Escape");
  for (let i = 0; i < count; i++) {
    await page.locator("#examples-btn").click();
    await page.locator("#example-items [role=menuitem]").nth(i).click();
    // a confirm dialog may ask to discard the previous (unsaved) example
    const discard = page.locator("#confirm-discard");
    if (await discard.isVisible()) await discard.click();
    // a diagram, or the card of an ST routine
    await expect(page.locator("#stage svg, #st-view").first()).toBeVisible();
    expect((await problemCodes(page)).filter((c) => c.startsWith("E"))).toEqual([]);
  }
});

test("help: a playground's input is the simulation panel's toggle, beside its name and value", async ({ page }) => {
  await menu(page, "#help-btn", /Learning/);
  const help = page.locator("#help");
  await help.locator(".help-pg-bar button", { hasText: "Run" }).first().click();
  const input = help.locator(".help-pg-in").first();
  const sw = input.locator("button.live-sw");
  await expect(sw.locator("svg .knob")).toHaveCount(1);
  await expect(input).toContainText((await sw.getAttribute("data-tag"))!);
  await expect(input.locator(".live-bit")).toHaveText("0");
  await sw.click();
  await expect(sw).toHaveClass(/\bon\b/);
  await expect(input.locator(".live-bit")).toHaveText("1");
  if (process.env["QSFC_SHOTS"]) await help.locator(".help-pg-sim").first().screenshot({ path: `${process.env["QSFC_SHOTS"]}/playground-inputs.png` });
});

test("help: Learning opens a lesson whose example draws; Escape closes it", async ({ page }) => {
  await menu(page, "#help-btn", /Learning/);
  const help = page.locator("#help");
  await expect(help).toBeVisible();
  await expect(help.locator("svg").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
});

test("view: theme, colors and power lines are remembered after a reload", async ({ page }) => {
  await newChart(page, SFC);
  await menu(page, "#view-btn", "Dark");
  await expect(page.locator("html")).toHaveClass(/qsfc-dark/);
  await menu(page, "#view-btn", /color-blind safe/);
  await expect(page.locator("html")).toHaveAttribute("data-syntax", "safe");
  await menu(page, "#view-btn", /Rung power lines/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/qsfc-dark/);
  await expect(page.locator("html")).toHaveAttribute("data-syntax", "safe");
  await page.locator("#view-btn").click();
  await expect(page.getByRole("menuitemcheckbox", { name: /Rung power lines/ })).toHaveAttribute("aria-checked", "true");
});

test("zoom and the overview map", async ({ page }) => {
  await newChart(page, SFC);
  const zoom = () => page.evaluate(() => (window as unknown as { qsfc: { zoom: number } }).qsfc.zoom);
  const z0 = await zoom();
  await page.locator("#zoom-in").click();
  expect(await zoom()).toBeGreaterThan(z0);
  await page.locator("#zoom-reset").click();
  expect(await zoom()).toBe(1);
});

test("a chart larger than the window: fit, the overview map, hide and show it", async ({ page }) => {
  // a long chart (testpack/tp09: many steps and loops)
  await newChart(page, readFileSync("testpack/tp09_stress_loops.qsfc", "utf8").replace(/\r\n/g, "\n").split("\n"));
  const zoom = () => page.evaluate(() => (window as unknown as { qsfc: { zoom: number } }).qsfc.zoom);
  await page.locator("#zoom-reset").click();
  await expect(page.locator("#overview")).toBeVisible();
  await page.locator("#overview-hide").click();
  await expect(page.locator("#overview")).toBeHidden();
  await expect(page.locator("#overview-show")).toBeVisible();
  await page.locator("#overview-show").click();
  await expect(page.locator("#overview")).toBeVisible();
  await page.locator("#zoom-fit").click();
  await expect.poll(zoom).toBeLessThan(1);
});

test("routines: a file with several routines shows its tabs and draws each", async ({ page }) => {
  await newChart(page, [...SFC, "", "st helper", "  x := x + 1;", "", "ladder lad", "rung a  ( b )"]);
  const tabs = page.locator("#routine-tabs");
  await expect(tabs).toContainText("main");
  await expect(tabs).toContainText("helper");
  await expect(tabs).toContainText("lad");
  await tabs.getByText("lad", { exact: true }).click();
  await expect(page.locator("#stage svg.qsfc-ladder")).toBeVisible();
});

test("a chart with errors can't be exported, and says why", async ({ page }) => {
  await newChart(page, ["sfc main", "init idle", "-- x := 1"]);
  await expect.poll(() => problemCodes(page)).toContain("E406");
  // the item is greyed (aria-disabled); a click on it says why
  await menu(page, "#file-btn", /Studio 5000 L5X/, "Export", { force: true });
  await expect(page.locator("#toast")).toContainText(/Fix the/);
});

test("setText round trip: what the editor holds is what was set", async ({ page }) => {
  await newChart(page, SFC);
  await setText(page, ["sfc other", "init a", "-- go -> a"]);
  const text = await page.evaluate(() => (window as unknown as { qsfc: { editor: { getText(): string } } }).qsfc.editor.getText());
  expect(text).toBe("sfc other\ninit a\n-- go -> a");
});

test("print: the dialog asks which parts; the print layout holds the diagram, then clears", async ({ page }) => {
  await newChart(page, SFC);
  await menu(page, "#file-btn", /^Print/);
  await expect(page.locator("#print-dlg")).toBeVisible();
  for (const id of ["#print-diagram", "#print-tags", "#print-code"]) await page.locator(id).uncheck();
  await expect(page.locator("#print-go")).toBeDisabled();
  await page.locator("#print-code").check();
  await expect(page.locator("#print-go")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.locator("#print-dlg")).toBeHidden();
  type Print = { qsfc: { print: { build(o?: object): number; clear(): void } } };
  expect(await page.evaluate(() => (window as unknown as Print).qsfc.print.build())).toBe(1);
  await expect(page.locator("#print-view svg").first()).toBeAttached();
  await expect(page.locator("html")).toHaveClass(/qsfc-printing/);
  await page.evaluate(() => (window as unknown as Print).qsfc.print.clear());
  await expect(page.locator("#print-view svg")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/qsfc-printing/);
});

test("simulation bar: pause, step, reset, the trace, a live switch, a transition fired by a click", async ({ page }) => {
  await newChart(page, SFC);
  await page.locator("#sim-btn").click();
  const clock = page.locator("#sim-clock");
  await page.locator("#sim-play").click(); // pause
  await expect(page.locator("#sim-play")).toContainText("Play");
  const before = await clock.innerText();
  await page.locator("#sim-step").click();
  await expect(clock).not.toHaveText(before);
  // a live switch in the Tags pane turns the input on: the first transition can fire
  await page.locator('#live-tags .live-sw[data-tag="start_btn"]').dispatchEvent("pointerdown", { button: 0 });
  await expect(page.locator('#live-tags .live-sw[data-tag="start_btn"]')).toHaveClass(/on/);
  await page.locator("#sim-step").click();
  const active = page.locator("#stage svg .qsfc-step.qsfc-sim-active");
  await expect(active).toContainText("fill");
  // the trace replaces the problems while simulating
  await expect(page.locator("#trace-list")).toBeVisible();
  await page.locator("#trace-btn").click();
  await expect(page.locator("#trace-list")).toBeHidden();
  // fire `fill.done` by a click on its transition
  await page.locator("#stage svg .qsfc-transition", { hasText: "fill.done" }).click();
  await expect(active).toContainText("drain");
  // reset: back to the initial step
  await page.locator("#sim-reset").click();
  await expect(active).toContainText("idle");
  await page.locator("#sim-stop").click();
  await expect(page.locator("#sim-bar")).toBeHidden();
  await expect(page.locator("#tag-table")).toBeVisible();
});

test("menus by keyboard: arrows open and move, a submenu opens to the right, Escape closes", async ({ page }) => {
  await page.locator("#file-btn").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#file-menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /New chart/ })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // next menu
  await expect(page.locator("#file-menu")).toBeHidden();
  await expect(page.locator("#view-menu")).toBeVisible();
  await page.keyboard.press("ArrowLeft"); // back to File
  await expect(page.locator("#file-menu")).toBeVisible();
  // down to Import ▸, then right opens its submenu
  for (let i = 0; i < 8 && !(await page.locator("#import-item").evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("ArrowDown");
  await expect(page.locator("#import-item")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#import-menu")).toBeVisible();
  await expect(page.locator("#import-menu [role=menuitem]").first()).toBeFocused();
  await page.keyboard.press("Escape"); // closes the submenu, focus back on its trigger
  await expect(page.locator("#import-menu")).toBeHidden();
  await expect(page.locator("#import-item")).toBeFocused();
  await page.keyboard.press("Escape"); // closes the menu, focus back on its button
  await expect(page.locator("#file-menu")).toBeHidden();
  await expect(page.locator("#file-btn")).toBeFocused();
  // a click outside closes an open menu
  await page.locator("#help-btn").click();
  await expect(page.locator("#help-menu")).toBeVisible();
  await page.locator("#status").click();
  await expect(page.locator("#help-menu")).toBeHidden();
});

test("STRING in the simulation: a text field for a STRING input, the chart compares it", async ({ page }) => {
  await newChart(page, ["tag recipe : STRING = 'A'", "sfc main", "init idle", "-- recipe = 'B'", "step run", "-- FALSE -> idle"]);
  await page.locator("#sim-btn").click();
  const field = page.getByRole("textbox", { name: "recipe" });
  await expect(field).toHaveValue("A");
  await field.fill("B");
  await field.press("Enter");
  await expect(page.locator("#stage svg .qsfc-step.qsfc-sim-active")).toContainText("run");
  await page.locator("#sim-stop").click();
});

test("live tags: a BOOL input's Hold button gives the opposite value while held, then the value back", async ({ page }) => {
  await newChart(page, ["tag latched : BOOL \"A latched input\"", ...SFC]);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  // the column names above the buttons
  await expect(page.locator("#live-tags .live-group").first()).toContainText("Toggle");
  await expect(page.locator("#live-tags .live-group").first()).toContainText("Hold");
  const push = page.locator('#live-tags .live-push[data-tag="start_btn"]');
  // the list is rebuilt every scan while playing: the button is found, scrolled into view and
  // measured in one step in the page (a locator's element may be gone a moment later)
  await page.mouse.move(...(await centerOf(page, '#live-tags .live-push[data-tag="start_btn"]')));
  await page.mouse.down();
  // while playing the list is rebuilt every scan: the input stays on while the button is down
  await page.waitForTimeout(400);
  await expect(page.locator('#live-tags .live-push[data-tag="start_btn"]')).toHaveClass(/on/);
  await expect(page.locator("#stage svg .qsfc-step.qsfc-sim-active")).toContainText("fill");
  await page.mouse.up();
  await expect(page.locator('#live-tags .live-push[data-tag="start_btn"]')).not.toHaveClass(/on/);
  await expect(page.locator('#live-tags .live-sw[data-tag="start_btn"]')).not.toHaveClass(/on/);
  // a latched input held: 0 while held (its switch still shows it latched), 1 again when released
  await page.locator('#live-tags .live-sw[data-tag="latched"]').dispatchEvent("pointerdown", { button: 0 });
  await expect(page.locator('#live-tags .live-sw[data-tag="latched"]')).toHaveClass(/on/);
  const bit = page.locator('#live-tags .live-row:has(.live-sw[data-tag="latched"]) .live-bit');
  await expect(bit).toHaveText("1");
  await page.mouse.move(...(await centerOf(page, '#live-tags .live-push[data-tag="latched"]')));
  await page.mouse.down();
  await expect(bit).toHaveText("0");
  await expect(page.locator('#live-tags .live-sw[data-tag="latched"]')).toHaveClass(/on/);
  await page.waitForTimeout(300);
  await expect(bit).toHaveText("0");
  await page.mouse.up();
  await expect(bit).toHaveText("1");
  await expect(page.locator('#live-tags .live-sw[data-tag="latched"]')).toHaveClass(/on/);
  await page.locator("#sim-stop").click();
});

test("live tags: This routine only follows the routine on screen", async ({ page }) => {
  await page.locator("#examples-btn").click();
  await page.locator("#example-items [role=menuitem]", { hasText: "A whole plant" }).click();
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  await page.locator("#sim-play").click(); // pause: the list changes only when asked
  const names = page.locator("#live-tags .live-name");
  await expect(names.filter({ hasText: /^kitchen_txt$/ })).toHaveCount(1);
  await page.locator('#live-tags input[data-filter="routine"]').check();
  const tabs = page.locator("#routine-tabs");
  await tabs.getByText("bottling", { exact: true }).click();
  await expect(page.locator("#live-tags .live-filter")).toContainText("bottling");
  await expect(names.filter({ hasText: /^line_txt$/ })).toHaveCount(1);
  await expect(names.filter({ hasText: /^kitchen_txt$/ })).toHaveCount(0);
  await expect(names.filter({ hasText: /^index$/ })).toHaveCount(1); // a bottling step
  await expect(names.filter({ hasText: /^mix$/ })).toHaveCount(0); // a kitchen step
  await tabs.getByText("kitchen", { exact: true }).click();
  await expect(names.filter({ hasText: /^kitchen_txt$/ })).toHaveCount(1);
  await page.locator('#live-tags input[data-filter="routine"]').uncheck();
  await expect(names.filter({ hasText: /^line_txt$/ })).toHaveCount(1);
  await page.locator("#sim-stop").click();
});

test("problems: a problem's code opens its Help; the rest of the row goes to the line", async ({ page }) => {
  await newChart(page, ["sfc main", "init idle", "-- x := 1"]);
  await expect.poll(() => problemCodes(page)).toContain("E406");
  const row = page.locator("#problem-list button.problem", { hasText: "E406" });
  await row.locator(".code").click();
  const help = page.locator("#help");
  await expect(help).toBeVisible();
  await expect(help.locator(".help-crumb")).toContainText("Problems");
  await expect(help.locator(".help-problem-now")).toContainText("E406");
  await expect(help.locator("tr.on")).toContainText("E406");
  // the example with its problem line marked, beside the example corrected
  await expect(help.locator(".help-fixpane-bad .ln-bad")).not.toHaveCount(0);
  await expect(help.locator(".help-fixpane-bad .help-fixpane-msg")).toContainText("E406");
  await expect(help.locator(".help-fixpane-good .ln-good")).not.toHaveCount(0);
  if (process.env["QSFC_SHOTS"]) await page.screenshot({ path: `${process.env["QSFC_SHOTS"]}/problems-E406.png` });
  // Show: another code in the panes
  await help.locator("tr[data-code='E206'] button", { hasText: "Show" }).click();
  await expect(help.locator(".help-problem-now")).toContainText("E206");
  await expect(help.locator("tr.on")).toContainText("E206");
  await expect(help.locator(".help-fixpane-good pre")).toContainText("NOT a");
  await expect(help.locator(".help-fixpair")).toBeInViewport({ ratio: 1 });
  if (process.env["QSFC_SHOTS"]) await page.screenshot({ path: `${process.env["QSFC_SHOTS"]}/problems-E206.png` });
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  // a click elsewhere on the row still goes to the line, without Help
  await row.locator(".msg").click();
  await expect(help).toBeHidden();
});

test("simulation: the bottom section's arrow collapses the trace too, and opens it again", async ({ page }) => {
  await newChart(page, SFC);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#trace-list")).toBeVisible();
  await page.locator("#problems-toggle").click();
  await expect(page.locator("#trace-list")).toBeHidden();
  // the simulation keeps running (the list is redrawn every scan): it stays collapsed
  await page.waitForTimeout(400);
  await expect(page.locator("#trace-list")).toBeHidden();
  await expect(page.locator("#problem-list")).toBeHidden();
  await page.locator("#problems-toggle").click();
  await expect(page.locator("#trace-list")).toBeVisible();
  await page.locator("#sim-stop").click();
  await expect(page.locator("#problem-list")).toBeVisible();
});

test("live tags: This routine only takes every click while the simulation plays", async ({ page }) => {
  await newChart(page, SFC);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  const box = page.locator('#live-tags input[data-filter="routine"]');
  for (let k = 0; k < 6; k++) {
    // a person's click: down, about 0.15 s, up; the list is rebuilt every scan meanwhile
    await page.mouse.move(...(await centerOf(page, '#live-tags input[data-filter="routine"]')));
    await page.mouse.down();
    await page.waitForTimeout(150);
    await page.mouse.up();
    await expect(box).toBeChecked({ checked: k % 2 === 0 });
  }
  await page.locator("#sim-stop").click();
});

/** An element's center on screen, after scrolling it into view: one step in the page. */
async function centerOf(page: import("@playwright/test").Page, selector: string): Promise<[number, number]> {
  return page.evaluate((sel) => {
    const e = document.querySelector(sel)!;
    // where nothing covers it (the panel's title is sticky): bottom, middle or top of the view
    for (const block of ["end", "center", "start"] as const) {
      e.scrollIntoView({ block });
      const r = e.getBoundingClientRect();
      const at: [number, number] = [r.x + r.width / 2, r.y + r.height / 2];
      if (e.contains(document.elementFromPoint(...at))) return at;
    }
    throw new Error(`${sel} is covered wherever it scrolls`);
  }, selector);
}

test("simulation: a program with only ST routines simulates (a CASE state machine)", async ({ page }) => {
  await newChart(page, [
    "st main",
    "Extend_Cylinder := (Step = 10);",
    "CASE Step OF",
    "  0:",
    "    IF Start_PB THEN",
    "      Step := 10;",
    "    END_IF;",
    "END_CASE;",
  ]);
  await expect.poll(() => problemCodes(page)).toEqual([]);
  await page.locator("#sim-btn").click();
  await expect(page.locator("#sim-bar")).toBeVisible();
  const ext = page.locator('#live-tags .live-row:has-text("Extend_Cylinder") .live-lamp');
  await expect(ext).not.toHaveClass(/\bon\b/);
  await page.locator('#live-tags .live-sw[data-tag="Start_PB"]').dispatchEvent("pointerdown", { button: 0 });
  await expect(ext).toHaveClass(/\bon\b/);
  if (process.env["QSFC_SHOTS"]) await page.screenshot({ path: `${process.env["QSFC_SHOTS"]}/st-only-sim.png` });
  await page.locator("#sim-stop").click();
});

test("a chart in the address opens as a new file, then the address is cleared", async ({ page }) => {
  // the showcase page's link (scripts/build-presentation.ts): <app>/#name=perceuse&code=…
  await page.goto(`${APP_URL}#${chartLink(SHOWCASE_CHART, "perceuse")}`);
  await expect(page.locator("#welcome")).toBeHidden();
  await expect(page.locator(".cm-content")).toContainText("Poste de perçage");
  await expect(page.locator("#stage svg .qsfc-step").first()).toBeVisible();
  await expect.poll(() => problemCodes(page)).toEqual([]);
  await expect(page.locator("#file-name")).toHaveText("perceuse.qsfc");
  expect(new URL(page.url()).hash).toBe("");
});

test("File → Copy link to this chart: a link that opens the same chart", async ({ page }) => {
  // the clipboard, caught (the app is already open: beforeEach)
  await page.evaluate(() => {
    const w = window as unknown as { copied?: string };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (w.copied = t) } });
  });
  await newChart(page, ["sfc tri", 'init attente "Pièce attendue"', "-- go -> attente"]);
  await menu(page, "#file-btn", /Copy link to this chart/);
  await expect(page.locator("#toast")).toContainText("Link copied");
  const link = await page.evaluate(() => (window as unknown as { copied?: string }).copied ?? "");
  // from a copy on disk, the link points to the published app
  expect(link.startsWith("https://francisboudreau7.github.io/quick-sfc/#name=untitled&code=")).toBe(true);
  await page.goto(`${APP_URL}${link.slice(link.indexOf("#"))}`);
  await expect(page.locator(".cm-content")).toContainText("Pièce attendue");
  await expect(page.locator("#file-name")).toHaveText("untitled.qsfc");
});

test("cross reference: each tag's uses, read or written; a click goes to the line", async ({ page }) => {
  await newChart(page, ["tag n : DINT", "st main", "  n := n + 1;", "", "sfc seq", "init idle", "-- n > 5", "step b", "-- go -> idle", ""]);
  await page.locator("#tab-xref").click();
  await expect(page.locator("#tag-table")).toBeHidden();
  const n = page.locator('#xref details[data-tag="n"]');
  await expect(n.locator("summary")).toContainText("1 W · 2 R");
  await expect(n.locator("summary")).toContainText("tag line 1");
  await n.locator("summary").click();
  const uses = n.locator(".xref-use");
  await expect(uses).toHaveCount(4);
  await expect(uses.nth(0)).toContainText("D");
  await expect(uses.nth(1)).toContainText("W");
  await uses.nth(3).click();
  await expect(page.locator("#status")).toContainText("Ln 7");
  // filters: `go` is never written, `n` is
  await page.locator('.xref-filter[data-filter="unwritten"]').click();
  await expect(page.locator("#xref details")).toHaveCount(1);
  await expect(page.locator('#xref details[data-tag="go"]')).toBeVisible();
  await page.locator('.xref-filter[data-filter="all"]').click();
  await expect(page.locator("#xref details")).toHaveCount(2);
  await page.locator("#tab-tags").click();
  await expect(page.locator("#tag-table")).toBeVisible();
});

test("rename: F2 renames a tag in every routine, undone by one Ctrl+Z", async ({ page }) => {
  const lines = ["st main", "  call seq;", "  lamp := valve; // valve", "", ...SFC.map((l) => l.replace("sfc main", "sfc seq"))];
  await newChart(page, lines);
  await page.evaluate(() => (window as unknown as { qsfc: { editor: { goTo(l: number, c: number): void } } }).qsfc.editor.goTo(3, 13));
  await page.keyboard.press("F2");
  await expect(page.locator("#rename-title")).toHaveText("Rename the tag valve");
  await expect(page.locator("#rename-info")).toHaveText("2 places in main, seq");
  // a name in use: said at once, and Enter does nothing
  await page.locator("#rename-input").fill("fill");
  await expect(page.locator("#rename-info")).toHaveText(/already a step/);
  await expect(page.locator("#rename-go")).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect(page.locator("#rename-dlg")).toBeVisible();
  await page.locator("#rename-input").fill("fill_valve");
  await page.keyboard.press("Enter");
  await expect(page.locator("#rename-dlg")).toBeHidden();
  const text = page.locator("#editor .cm-content");
  await expect(text).toContainText("lamp := fill_valve; // valve");
  await expect(text).toContainText("fill_valve := 1;");
  await expect(page.locator("#tag-body")).toContainText("fill_valve");
  expect(await problemCodes(page)).toEqual([]);
  await page.keyboard.press("Control+z");
  await expect(text).not.toContainText("fill_valve");
});

test("rename: from the cross reference; not while simulating, not away from a name", async ({ page }) => {
  await newChart(page, SFC);
  await page.locator("#tab-xref").click();
  await page.locator('#xref details[data-tag="valve"] summary').click();
  await page.getByRole("button", { name: "Rename…" }).click();
  await page.locator("#rename-input").fill("inlet");
  await page.locator("#rename-go").click();
  await expect(page.locator('#xref details[data-tag="inlet"]')).toHaveAttribute("open", "");
  await page.evaluate(() => (window as unknown as { qsfc: { editor: { goTo(l: number, c: number): void } } }).qsfc.editor.goTo(4, 1));
  await page.keyboard.press("F2");
  await expect(page.locator("#toast")).toContainText("isn't a tag");
  await page.keyboard.press("F5");
  await page.keyboard.press("F2");
  await expect(page.locator("#toast")).toContainText("Stop the simulation");
  await expect(page.locator("#rename-dlg")).toBeHidden();
});

test("draft: unsaved text of a closed tab is offered back; an open tab's is not", async ({ page, context }) => {
  await newChart(page, [...SFC, "// my last line"]);
  await page.waitForTimeout(1200);
  const second = await context.newPage();
  await second.goto(APP_URL);
  await second.waitForTimeout(700);
  await expect(second.locator("#draft-banner")).toBeHidden(); // the first tab is still open
  await page.close(); // as a crash: no question asked
  await second.reload();
  await expect(second.locator("#draft-text")).toContainText(`untitled.qsfc, ${SFC.length + 1} lines, today`);
  await second.locator("#draft-restore").click();
  await expect(second.locator("#editor .cm-content")).toContainText("// my last line");
  await expect(second.locator("#draft-banner")).toBeHidden();
  await expect(second.locator("#file-dirty")).toBeVisible();
  // saved: no draft is left for the next start
  await second.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w["showSaveFilePicker"];
  });
  const saved = second.waitForEvent("download");
  await second.keyboard.press("Control+s");
  await saved;
  await expect(second.locator("#file-dirty")).toBeHidden();
  expect(await second.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("qsfc.draft")))).toEqual([]);
});

test("draft: Discard asks a second click, Later keeps it", async ({ page, context }) => {
  await context.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) localStorage.setItem("qsfc.draft.old", JSON.stringify({ name: "tank.qsfc", text: "sfc tank", time: Date.now() }));
    sessionStorage.setItem("seeded", "1");
  });
  await page.reload();
  await page.locator("#draft-later").click();
  await expect(page.locator("#draft-banner")).toBeHidden();
  await page.reload();
  await page.locator("#draft-discard").click();
  await expect(page.locator("#draft-banner")).toBeVisible();
  await page.getByRole("button", { name: "Discard for good?" }).click();
  await expect(page.locator("#draft-banner")).toBeHidden();
  await page.reload();
  await page.waitForTimeout(700);
  await expect(page.locator("#draft-banner")).toBeHidden();
});

test("tests: run after a change, a failure goes to its line, Simulate pauses there", async ({ page }) => {
  const at = SFC.length + 2;
  await newChart(page, [...SFC, "", 'test "fills"', "  pulse start_btn", "  expect fill within 1s", "  expect valve", "end", 'test "wrong"', "  expect fill within 1s", "end"]);
  await expect(page.locator("#tests-btn")).toHaveText("✕ Tests: 1 failed");
  await expect(page.locator("#test-list")).toBeHidden();
  await page.locator("#tests-btn").click();
  await expect(page.locator("#problem-list")).toBeHidden();
  const rows = page.locator("#test-list li");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("fills");
  await expect(rows.nth(0).locator(".passed")).toHaveCount(1);
  await expect(rows.nth(1)).toContainText("fill was not true within 1s: fill is not active");
  await rows.nth(1).locator("button.problem").click();
  await expect(page.locator("#status-cursor")).toContainText(`Ln ${at + 6},`);
  // the diagram of the program stays, the export too
  await expect(page.locator("#stage svg").first()).toBeVisible();
  expect(await problemCodes(page)).toEqual([]);
  await rows.nth(0).hover();
  await page.getByRole("button", { name: "Simulate the test fills" }).click();
  await expect(page.locator("#sim-play")).toHaveText("▶ Play");
  await expect(page.locator("#toast")).toContainText("fills: passed");
  await expect(page.locator("#live-tags .live-active")).toContainText("fill");
  await expect(page.locator("#trace-list")).toBeVisible();
  await page.locator("#tests-btn").click();
  await expect(page.locator("#test-list")).toBeVisible();
  await expect(page.locator("#trace-list")).toBeHidden();
  await page.locator("#sim-stop").click();
  await expect(page.locator("#test-list")).toBeVisible();
});
