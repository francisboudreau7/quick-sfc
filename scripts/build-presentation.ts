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

/** The page's chart: a drilling station, short enough to read at a glance. */
export const SHOWCASE_CHART = [
  'program perceuse "Poste de perçage"',
  "",
  "sfc cycle",
  'init attente "Attente d\'une pièce"',
  "-- piece_presente AND depart",
  'step serrage "Serrer la pièce"',
  "  on pince",
  "-- pince_fermee",
  'step percage 4s "Percer"',
  "  on moteur, descente",
  "-- bas_atteint OR percage.done",
  'step remontee "Remonter le foret"',
  "  on moteur, montee",
  "-- haut_atteint",
  'step desserrage "Libérer la pièce"',
  "-- after 1s -> attente",
  "",
].join("\n");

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

const codes = PROBLEM_GROUPS.reduce((n, g) => n + g.items.length, 0);
const html = readFileSync("docs/presentation/index.html", "utf8")
  .replace("/*__SYNTAX__*/", () => `:root {\n${vars}\n}\n${rules}`)
  .replace("__CODE__", () => codeHtml(SHOWCASE_CHART))
  .replace("__DIAGRAM__", () => diagramsHtml(r))
  .replace("__CODES__", String(codes))
  .replace("__TESTS__", "3 200+")
  .replace("__VERSION__", pkg.version);

mkdirSync("dist/presentation", { recursive: true });
writeFileSync("dist/presentation/index.html", html, "utf8");
copyFileSync("docs/presentation/app.jpg", "dist/presentation/app.jpg");
console.log(`dist/presentation/index.html  ${(html.length / 1024).toFixed(1)} KiB`);
