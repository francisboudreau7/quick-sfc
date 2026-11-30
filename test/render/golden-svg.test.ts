/**
 * Phase 5.5c safety net: the SFC drawing (src/render/svg.ts) of every chart in the repo, compared
 * with a stored snapshot. Each SFC routine is drawn in the studio look, the textbook look (names,
 * then step numbers), without actions, and while simulating (every input on, a few scans), so a
 * refactor of the drawing must leave every file unchanged.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { renderSvg } from "../../src/render/svg.js";
import { Simulator } from "../../src/sim/index.js";
import { importL5X } from "../../src/import/index.js";
import { EXAMPLES } from "../../app/examples.js";
import { LESSONS, REFERENCE } from "../../app/help/content.js";
import { simDraw } from "../../app/sim.js";

const dir = (d: string, ext: string) =>
  readdirSync(d)
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => `${d}/${f}`);

const sources: Array<[string, string]> = [
  ...dir("testpack", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("testpack", ".L5X").map((f): [string, string] => [`${f} (imported)`, importL5X(readFileSync(f, "utf8")).source]),
  ...dir("test/fixtures", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("examples", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...EXAMPLES.map((e, i): [string, string] => [`Examples menu ${i}`, e.source]),
  ...LESSONS.map((l): [string, string] => [`lesson ${l.id}`, l.example]),
  ...REFERENCE.flatMap((r): Array<[string, string]> => (r.example ? [[`reference ${r.id}`, r.example]] : [])),
];

/** Every drawing of every SFC routine of a source, one after the other. */
function drawings(source: string): string {
  const r = compile(source, { fileName: "chart.qsfc" });
  const out: string[] = [];
  // the simulation runs only on a chart without errors (as in the app)
  const sim = r.diagnostics.some((d) => d.severity === "error") ? undefined : new Simulator(r);
  if (sim) {
    for (const t of sim.tagList()) if (t.input && typeof t.value === "boolean") sim.setTag(t.name, true);
    for (let i = 0; i < 3; i++) sim.scan();
  }
  for (const routine of r.routines) {
    if (routine.kind !== "sfc" || !routine.graph || !routine.layout) continue;
    const { graph, layout } = routine;
    out.push(`==== ${routine.name}: studio`, renderSvg(graph, layout, { look: "studio" }));
    out.push(`==== ${routine.name}: textbook`, renderSvg(graph, layout, { look: "textbook" }));
    out.push(`==== ${routine.name}: textbook, numbers`, renderSvg(graph, layout, { look: "textbook", numbering: "numbers" }));
    out.push(`==== ${routine.name}: studio, no actions`, renderSvg(graph, layout, { look: "studio", showActions: false }));
    const live = sim && simDraw(sim, routine);
    if (live) out.push(`==== ${routine.name}: studio, simulating`, renderSvg(graph, layout, { look: "studio", sim: live }));
  }
  return out.join("\n");
}

describe("SFC drawing: golden snapshots (Phase 5.5c)", () => {
  const drawn = sources.map(([name, source]) => [name, drawings(source)] as const).filter(([, svg]) => svg.length > 0);
  it("covers enough charts", () => {
    expect(drawn.length).toBeGreaterThan(40);
  });
  for (const [name, svg] of drawn) {
    it(name, async () => {
      await expect(svg).toMatchFileSnapshot(`__golden__/${name.replace(/[^\w.-]+/g, "_")}.svg.txt`);
    });
  }
});
