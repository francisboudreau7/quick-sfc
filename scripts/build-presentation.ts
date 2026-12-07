/**
 * Builds the French showcase page (decided 2026-12-07: for a résumé link, read in a minute):
 * docs/presentation/index.html with a real chart and the diagram qSFC draws for it, the editor's
 * colors, and today's figures. Output: dist/presentation/ (index.html, app.jpg), published at
 * <pages>/presentation/ by .github/workflows/pages.yml.
 *
 *   npx tsx scripts/build-presentation.ts
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { codeHtml, compileExample, diagramsHtml } from "../app/help/page.js";
import { PROBLEM_GROUPS } from "../app/help/problems.js";
import { chartLink } from "../app/share.js";
import { SHOWCASE_CHART } from "./showcase-chart.js";

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const r = compileExample(SHOWCASE_CHART);
const problems = r.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning");
if (problems.length) throw new Error(`the showcase chart has problems:\n${problems.map((d) => `${d.code} ${d.message}`).join("\n")}`);

// the editor's colors for the code (the light theme's --syn-* and the .ip-* rules)
const css = readFileSync("app/styles.css", "utf8");
const rootStart = css.indexOf("--syn-", css.indexOf("/* Editor colors by role"));
const rootEnd = css.indexOf("}", rootStart);
const vars = css.slice(rootStart, rootEnd).split("\n").filter((l) => /^\s*--syn-/.test(l)).join("\n");
const rules = css.split("\n").filter((l) => l.startsWith(".ip-")).join("\n");

// the page's animation types the code line by line (one span.ln per line) and fits a linear chart:
// as many steps and transitions as `init`/`step` and `--` lines, no branches
const diagram = diagramsHtml(r);
const src = SHOWCASE_CHART.replace(/\n+$/, "").split("\n").map((l) => l.trim());
const count = (re: RegExp) => (diagram.match(re) ?? []).length;
if (count(/data-id="s\d+"/g) !== src.filter((l) => /^(init|step)\b/.test(l)).length
  || count(/data-id="t\d+"/g) !== src.filter((l) => l.startsWith("--")).length
  || !diagram.includes('<g class="qsfc-branches"></g>')) throw new Error("the showcase chart must stay a linear sequence (the page's animation)");
const code = codeHtml(SHOWCASE_CHART).replace(/(<pre[^>]*>)([\s\S]*?)(<\/pre>)/, (_, open: string, body: string, close: string) =>
  open + body.replace(/\n+$/, "").split("\n").map((l) => `<span class="ln">${l}</span>`).join("") + close);

const codes = PROBLEM_GROUPS.reduce((n, g) => n + g.items.length, 0);
const html = readFileSync("docs/presentation/index.html", "utf8")
  .replace("/*__SYNTAX__*/", () => `:root {\n${vars}\n}\n${rules}`)
  .replace("__CODE__", () => code)
  .replace("__DIAGRAM__", () => diagram)
  // the example opens in the app (at the site's root) from its address: app/share.ts
  .replace(/__OPEN__/g, `../#${chartLink(SHOWCASE_CHART, "perceuse")}`)
  .replace("__CODES__", String(codes))
  .replace("__TESTS__", "3 200+")
  .replace("__VERSION__", pkg.version);

mkdirSync("dist/presentation", { recursive: true });
writeFileSync("dist/presentation/index.html", html, "utf8");
copyFileSync("docs/presentation/app.jpg", "dist/presentation/app.jpg");
console.log(`dist/presentation/index.html  ${(html.length / 1024).toFixed(1)} KiB`);
