/**
 * Builds docs/mockups/ladder/c.html: Phase 5 mockup, round 3. B2 (`rung` blocks) where the text
 * has the drawing's directions: left to right is in series, top to bottom is in parallel.
 *   npx tsx scripts/mockup-ladder-c.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { RUNGS, ladderSvg } from "./mockup-ladder.js";
import { CSS, type Line, code } from "./mockup-ladder-b.js";

interface Variant {
  id: string;
  title: string;
  idea: string;
  lines: Line[];
  pros: string[];
  cons: string[];
}

const SFC: Line[] = [
  [null, ""],
  [null, "sfc fill_seq"],
  [null, "init idle"],
  [null, "-- batch_done AND NOT fault"],
  [null, "step fill 5s"],
  [null, "  on valve"],
  [null, "-- fill.done -> idle"],
];

/** Rungs 1 to 5 and 7 are the same in C1 and C2. */
const SIMPLE = (r0: Line[]): Line[] => [
  [null, "ladder main"],
  ...r0,
  [1, "rung rising start_btn  «[ count := count + 1 ]»"],
  [2, "rung part_in  «[TON t1 2s]»"],
  [3, "rung t1.done  «(L lamp)»"],
  [4, "rung reset_btn  | «(U lamp)»"],
  [4, "                | «[RES t1]»"],
  [5, "rung count >= 10  «( batch_done )»"],
  [6, 'rung auto AND NOT fault  "Pump, and the ready lamp"'],
  [6, "  | «( pump )»"],
  [6, "  | ready  | «( ready_lamp )»"],
  [6, "           | «[TON t2 5s]»"],
  [7, "rung «[call fill_seq]»"],
];

const VARIANTS: Variant[] = [
  {
    id: "C1",
    title: "C1 · Bars for output branches, OR for input branches",
    idea: "On a line, left to right is <b>in series</b>: contacts, then outputs. A <code>|</code> starts a <b>parallel</b> row, and the rows of one branch line up under each other. Input branches stay a word: <code>start_btn OR motor</code> (drawn as a branch).",
    lines: SIMPLE([[0, 'rung (start_btn OR motor) AND NOT stop_btn  «( motor )»  "Start / stop with seal-in"']]),
    pros: [
      "One meaning per direction: → series, ↓ parallel",
      "A line under a rung always starts with <code>|</code>: it's a branch, never a surprise",
      "Conditions stay as easy to type as transitions",
    ],
    cons: ["The rows of a branch must line up (Enter and Tidy do it)", "Inputs and outputs write branches differently (OR vs <code>|</code>)"],
  },
  {
    id: "C2",
    title: "C2 · Bars everywhere",
    idea: "Same as C1, and input branches are rows too. A branch with something after it closes with <code>|</code> on its right; the rung goes on after it. <code>OR</code> still works and means the same.",
    lines: SIMPLE([
      [0, 'rung | start_btn |  NOT stop_btn  «( motor )»  "Start / stop with seal-in"'],
      [0, "     | motor     |"],
    ]),
    pros: ["The text is the drawing: every branch looks like one", "One way to write any branch, input or output"],
    cons: ["Closing bars to keep aligned on input branches", "More to type than <code>OR</code> for a simple seal-in"],
  },
  {
    id: "C3",
    title: "C3 · branch keyword",
    idea: "No alignment: under a rung, each parallel row starts with <code>branch</code>; indentation shows nesting. Left to right on a line is still in series.",
    lines: [
      [null, "ladder main"],
      [0, 'rung (start_btn OR motor) AND NOT stop_btn  «( motor )»  "Start / stop with seal-in"'],
      [1, "rung rising start_btn  «[ count := count + 1 ]»"],
      [2, "rung part_in  «[TON t1 2s]»"],
      [3, "rung t1.done  «(L lamp)»"],
      [4, "rung reset_btn"],
      [4, "  branch «(U lamp)»"],
      [4, "  branch «[RES t1]»"],
      [5, "rung count >= 10  «( batch_done )»"],
      [6, 'rung auto AND NOT fault  "Pump, and the ready lamp"'],
      [6, "  branch «( pump )»"],
      [6, "  branch ready"],
      [6, "    branch «( ready_lamp )»"],
      [6, "    branch «[TON t2 5s]»"],
      [7, "rung «[call fill_seq]»"],
    ],
    pros: ["Nothing to line up", "Reads aloud: \"rung reset_btn, branch unlatch lamp, branch reset t1\""],
    cons: ["Wordy: a keyword per row", "Nesting is shown by indentation only, less like the drawing"],
  },
];

const card = (v: Variant) => `
<section class="card" id="${v.id}">
  <h3>${v.title}</h3>
  <p class="idea">${v.idea}</p>
  ${code([...v.lines, ...SFC])}
  <div class="pc"><ul class="pros">${v.pros.map((p) => `<li>${p}</li>`).join("")}</ul><ul class="cons">${v.cons.map((p) => `<li>${p}</li>`).join("")}</ul></div>
</section>`;

/** The rule, drawn: one rung in text and as ladder, with the directions. */
const legend = `
<div class="legend">
  <div>
    <div class="dir"><b>→</b> left to right: <b>in series</b> (contacts, then outputs)</div>
    <div class="dir"><b>↓</b> top to bottom: <b>in parallel</b> (a branch: each <code>|</code> is a row)</div>
    <p class="muted">Typing: Enter on a <code>|</code> row opens the next row at the same column; Tidy lines the bars up. A one-output rung stays one line.</p>
  </div>
  ${code([
    [6, "rung auto AND NOT fault"],
    [6, "  | «( pump )»"],
    [6, "  | ready  | «( ready_lamp )»"],
    [6, "           | «[TON t2 5s]»"],
  ])}
  <div class="mini">${ladderSvg([RUNGS[6]!], [])}</div>
</div>`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ladder syntax: series and branches</title>
<style>${CSS}
.grid { grid-template-columns:repeat(3, minmax(0, 1fr)); }
.legend { display:grid; grid-template-columns:minmax(260px, 1fr) auto auto; gap:16px; align-items:center; background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:10px 14px; max-width:1400px; margin-bottom:6px; }
.legend .dir { font-size:14px; margin:4px 0; } .legend .dir b:first-child { color:#0e7490; font-size:17px; display:inline-block; width:22px; }
.legend .code { min-width:330px; } .mini svg { display:block; }
.dia.wide { max-height:none; display:inline-block; }
.muted { color:#59626e; font-size:12.5px; margin:6px 0 0; }
@media (max-width: 1500px) { .grid { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
@media (max-width: 1000px) { .grid { grid-template-columns:1fr; } .legend { grid-template-columns:1fr; } }
</style></head><body>
<h1>Phase 5 · Ladder, B2 with the drawing's directions (mockup)</h1>
<p class="lead">In B2 a line under a rung could be an output or a contact on an output branch. Here the text follows the drawing: <b>left to right is in series, top to bottom is in parallel</b>, so a line under a rung is always a branch row. Same program and drawing as before; rung column and bands kept.</p>
<ol class="choices">
  <li><b>Which one?</b> C1 (bars for output branches, <code>OR</code> for inputs), C2 (bars everywhere), C3 (<code>branch</code> keyword).</li>
  <li>Side by side on one line, outputs are <b>in series</b> (Studio allows it: <code>XIC(a)OTE(b)OTE(c)</code>, same behavior as a branch). Rows with <code>|</code> are a branch: <code>XIC(a)[OTE(b),OTE(c)]</code>. Import writes whichever the L5X has.</li>
</ol>
<h2>The rule</h2>
${legend}
<h2>Three ways</h2><div class="grid">${VARIANTS.map(card).join("")}</div>
<h2>What they all mean (rungs 4 and 6 have branches)</h2><div class="dia wide">${ladderSvg(RUNGS, [4, 6])}</div>
</body></html>`;

mkdirSync("docs/mockups/ladder", { recursive: true });
writeFileSync("docs/mockups/ladder/c.html", html);
console.log("docs/mockups/ladder/c.html");
