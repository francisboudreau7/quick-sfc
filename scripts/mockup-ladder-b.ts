/**
 * Builds docs/mockups/ladder/b.html: Phase 5 mockup, round 2. Variations of syntax B (coils and
 * boxes), each one a different answer to "where does a rung start and stop?" and "how are several
 * outputs written?". Same program and drawing as docs/mockups/ladder/index.html.
 *   npx tsx scripts/mockup-ladder-b.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { RUNGS, esc, ladderSvg } from "./mockup-ladder.js";

/** A line of a variant: the rung it belongs to (null: none) and its text. «…» marks the output side. */
export type Line = [number | null, string];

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

const VARIANTS: Variant[] = [
  {
    id: "B1",
    title: "B1 · Rails  |-",
    idea: "Every rung starts with <code>|-</code> (the left rail) at the start of the line; a line starting with <code>|</code> continues it. Outputs: <code>-( )</code> a coil, <code>-(L)</code> / <code>-(U)</code>, <code>-[ ]</code> a box, side by side.",
    lines: [
      [null, "ladder main"],
      [0, '  "Start / stop with seal-in"'],
      [0, "|- (start_btn OR motor) AND NOT stop_btn  «-( motor )»"],
      [1, "|- rising start_btn  «-[ count := count + 1 ]»"],
      [2, "|- part_in  «-[TON t1 2s]»"],
      [3, "|- t1.done  «-(L lamp)»"],
      [4, "|- reset_btn  «-(U lamp)  -[RES t1]»"],
      [5, "|- count >= 10  «-( batch_done )»"],
      [6, '  "Pump, and the ready lamp"'],
      [6, "|- auto AND NOT fault"],
      [6, "|    «-( pump )»"],
      [6, "|    ready"],
      [6, "|      «-( ready_lamp )»"],
      [6, "|      «-[TON t2 5s]»"],
      [7, "|-  «-[call fill_seq]»"],
    ],
    pros: ["The rail shows every rung start, even in a long file", "Looks like the drawing", "No new keywords"],
    cons: ["A rail character on every line", "<code>-(</code> vs <code>-[</code> still one character apart"],
  },
  {
    id: "B2",
    title: "B2 · rung blocks, one output per line",
    idea: "<code>rung</code> + the conditions; the outputs go under it, <b>one per line</b>, stacked like the branches in the drawing: <code>( motor )</code>, <code>(L lamp)</code>, <code>[TON t1 2s]</code>. A line under it that isn't <code>( )</code> or <code>[ ]</code> is a contact on an output branch.",
    lines: [
      [null, "ladder main"],
      [0, 'rung (start_btn OR motor) AND NOT stop_btn  "Start / stop with seal-in"'],
      [0, "  «( motor )»"],
      [1, "rung rising start_btn"],
      [1, "  «[ count := count + 1 ]»"],
      [2, "rung part_in"],
      [2, "  «[TON t1 2s]»"],
      [3, "rung t1.done"],
      [3, "  «(L lamp)»"],
      [4, "rung reset_btn"],
      [4, "  «(U lamp)»"],
      [4, "  «[RES t1]»"],
      [5, "rung count >= 10"],
      [5, "  «( batch_done )»"],
      [6, 'rung auto AND NOT fault  "Pump, and the ready lamp"'],
      [6, "  «( pump )»"],
      [6, "  ready"],
      [6, "    «( ready_lamp )»"],
      [6, "    «[TON t2 5s]»"],
      [7, "rung"],
      [7, "  «[call fill_seq]»"],
    ],
    pros: ["<code>rung</code> opens every rung, like <code>step</code> in SFC", "Outputs never share a line: no question of AND / comma between them", "The text has the drawing's shape (outputs stacked)"],
    cons: ["Twice as many lines", "A one-coil rung takes two lines"],
  },
  {
    id: "B3",
    title: "B3 · One bracket, a verb inside, ; at the end",
    idea: "A single output shape, <code>[verb tag]</code>: <code>[out motor]</code>, <code>[set lamp]</code>, <code>[reset lamp]</code>, <code>[TON t1 2s]</code>, <code>[call seq]</code>. A rung ends with <code>;</code> (as in Studio and ST), so it may span lines.",
    lines: [
      [null, "ladder main"],
      [0, '"Start / stop with seal-in"'],
      [0, "(start_btn OR motor) AND NOT stop_btn  «[out motor];»"],
      [1, "rising start_btn  «[count := count + 1];»"],
      [2, "part_in  «[TON t1 2s];»"],
      [3, "t1.done  «[set lamp];»"],
      [4, "reset_btn  «[reset lamp] [RES t1];»"],
      [5, "count >= 10  «[out batch_done];»"],
      [6, '"Pump, and the ready lamp"'],
      [6, "auto AND NOT fault"],
      [6, "  «[out pump]»"],
      [6, "  ready"],
      [6, "    «[out ready_lamp]»"],
      [6, "    «[TON t2 5s];»"],
      [7, "«[call fill_seq];»"],
    ],
    pros: ["No ( ) vs [ ] to tell apart: the verb says it", "Keeps qSFC's <code>set</code> / <code>reset</code> words", "<code>;</code> ends a rung, like Studio's text"],
    cons: ["A forgotten <code>;</code> runs two rungs together (an error tells you)", "Less like the drawn coil"],
  },
  {
    id: "B4",
    title: "B4 · Output column  |",
    idea: "Conditions on the left, outputs in a column on the right after <code>|</code>, aligned by Tidy. A line with conditions starts a rung; a line that starts in the column adds an output branch.",
    lines: [
      [null, "ladder main"],
      [0, '"Start / stop with seal-in"'],
      [0, "(start_btn OR motor) AND NOT stop_btn    «|( motor )»"],
      [1, "rising start_btn                         «|[ count := count + 1 ]»"],
      [2, "part_in                                  «|[TON t1 2s]»"],
      [3, "t1.done                                  «|(L lamp)»"],
      [4, "reset_btn                                «|(U lamp)»"],
      [4, "                                         «|[RES t1]»"],
      [5, "count >= 10                              «|( batch_done )»"],
      [6, '"Pump, and the ready lamp"'],
      [6, "auto AND NOT fault                       «|( pump )»"],
      [6, "                                         «|ready»"],
      [6, "                                         «|   ( ready_lamp )»"],
      [6, "                                         «|   [TON t2 5s]»"],
      [7, "                                         «|[call fill_seq]»"],
    ],
    pros: ["Inputs and outputs in two columns: scan the right side to see every output", "Each output on its own line, like the drawing"],
    cons: ["Needs alignment (Tidy does it, but typing by hand is fiddly)", "Wide lines; a long condition pushes the column far right"],
  },
];

// ---------------------------------------------------------------- highlighting (mockup only)
const KW = new Set(["ladder", "sfc", "init", "step", "on", "rung", "rising", "branch"]);
const OUTKW = new Set(["out", "set", "reset", "call", "L", "U"]);
const LOGIC = new Set(["AND", "OR", "NOT"]);
const BOXES = new Set(["TON", "TOF", "RTO", "RES", "CTU", "CTD"]);

function cond(s: string): string {
  return s.replace(/("[^"]*")|(\b\d+(?:ms|s)?\b)|(\b[A-Za-z_][\w.]*\b)|(>=|:=|[()<>=+,])|(\|)/g, (all, str, num, word, op, bar) => {
    if (bar) return `<span class="c-bar">|</span>`;
    if (str) return `<span class="c-str">${esc(str)}</span>`;
    if (num) return `<span class="c-num">${num}</span>`;
    if (word) {
      if (KW.has(word)) return `<span class="c-kw">${word}</span>`;
      if (LOGIC.has(word)) return `<span class="c-logic">${word}</span>`;
      return `<span class="c-tag">${word}</span>`;
    }
    return `<span class="c-op">${esc(op)}</span>`;
  });
}

function out(s: string): string {
  let seenAssign = false;
  return s.replace(/(-\(|-\[|\|\(|\|\[|\||[()[\];])|(:=)|(\b\d+(?:ms|s)?\b)|(\b[A-Za-z_][\w.]*\b)|([+])/g, (all, sym, asg, num, word, plus) => {
    if (sym) return `<span class="c-sym">${esc(sym)}</span>`;
    if (asg) {
      seenAssign = true;
      return `<span class="c-op">:=</span>`;
    }
    if (num) return `<span class="c-num">${num}</span>`;
    if (plus) return `<span class="c-op">+</span>`;
    if (OUTKW.has(word)) return `<span class="c-kw">${word}</span>`;
    if (BOXES.has(word)) return `<span class="c-box">${word}</span>`;
    if (word === "ready") return `<span class="c-tag">${word}</span>`; // a contact on an output branch
    return seenAssign ? `<span class="c-tag">${word}</span>` : `<span class="c-out">${word}</span>`;
  });
}

export function hl(text: string): string {
  if (/^\s*--/.test(text)) {
    const m = /^(\s*)(--)(.*?)(\s->\s)(\w+)$/.exec(text);
    if (m) return `${m[1]}<span class="c-trans">--</span>${cond(m[3]!)}<span class="c-jump">${m[4]}</span><span class="c-target">${m[5]}</span>`;
    return text.replace(/^(\s*)(--)(.*)$/, (a, i, d, r) => `${i}<span class="c-trans">${d}</span>${cond(r)}`);
  }
  let rail = "";
  let rest = text;
  const r = /^(\|-|\|)(?!\()/.exec(text);
  if (r && !text.includes("«|")) {
    rail = `<span class="c-rail">${r[1]}</span>`;
    rest = text.slice(r[1]!.length);
  }
  const parts = rest.split(/«|»/);
  return rail + parts.map((p, i) => (i % 2 ? out(p) : cond(p))).join("");
}

export function code(lines: Line[]): string {
  let prev: number | null = null;
  const rows = lines.map(([rung, text], i) => {
    const first = rung !== null && rung !== prev;
    prev = rung ?? prev;
    const band = rung === null ? "" : rung % 2 ? " odd" : " even";
    return `<span class="ln${band}${first ? " first" : ""}"><span class="no">${i + 1}</span><span class="rg">${first ? rung : ""}</span>${hl(text.replace(/«|»/g, (m) => m))}</span>`;
  });
  return `<pre class="code">${rows.join("")}</pre>`;
}

const card = (v: Variant) => `
<section class="card" id="${v.id}">
  <h3>${v.title}</h3>
  <p class="idea">${v.idea}</p>
  ${code([...v.lines, ...SFC])}
  <div class="pc"><ul class="pros">${v.pros.map((p) => `<li>${p}</li>`).join("")}</ul><ul class="cons">${v.cons.map((p) => `<li>${p}</li>`).join("")}</ul></div>
</section>`;

export const CSS = `body { margin:0; padding:16px; font:14px/1.45 system-ui,sans-serif; background:#e9ecf0; color:#1d2228; }
h1 { font-size:18px; margin:0 0 4px; } h2 { font-size:15px; margin:22px 0 8px; } h3 { font-size:14.5px; margin:0 0 4px; }
.lead { color:#59626e; max-width:1150px; margin:0 0 10px; }
.choices { background:#fff8e6; border:1px solid #e3c770; border-radius:8px; padding:10px 14px 10px 30px; max-width:1150px; margin:0; }
.choices li { margin:3px 0; }
code { font:12.5px ui-monospace,Consolas,monospace; background:#eef0f3; padding:0 3px; border-radius:3px; }
.layout { display:grid; grid-template-columns:auto minmax(0, 1fr); gap:16px; align-items:start; }
.left { position:sticky; top:8px; }
.grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:14px; }
.card { background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:12px 14px; }
.idea { margin:0 0 8px; color:#38404a; font-size:13px; }
.code { margin:0; padding:6px 0; background:#fafbfc; border:1px solid #e1e5ea; border-radius:6px; font:13px/1.6 ui-monospace,Consolas,monospace; overflow:auto; }
.ln { display:block; white-space:pre; } .no { display:inline-block; width:26px; padding-right:6px; text-align:right; color:#a0a8b2; }
.rg { display:inline-block; width:18px; margin-right:8px; text-align:center; font:700 11px/1.6 ui-monospace,Consolas,monospace; color:#0e7490; }
.ln.even { background:#f2f7fa; } .ln.odd { background:#fff; } .ln.first { box-shadow: inset 0 1px 0 #cfdbe3; }
.ln.even .rg, .ln.odd .rg { background:#e3eef4; }
.pc { display:grid; grid-template-columns:1fr 1fr; gap:10px; font-size:12.5px; margin-top:8px; }
.pc ul { margin:0; padding-left:18px; } .pros li::marker { content:"+  "; color:#15803d; font-weight:700; } .cons li::marker { content:"−  "; color:#b42318; font-weight:700; }
.c-kw { color:#7c3aed; font-weight:700; } .c-logic { color:#1f2328; font-weight:700; } .c-tag { color:#1f2328; }
.c-out { color:#15803d; font-weight:700; } .c-sym { color:#15803d; font-weight:800; } .c-rail { color:#0e7490; font-weight:800; }
.c-box { color:#0e7490; font-weight:700; } .c-num { color:#be185d; } .c-str { color:#6b7280; font-style:italic; } .c-op { color:#6b7280; }
.c-trans { color:#1d5fd1; font-weight:800; } .c-jump { color:#b4440a; font-weight:800; } .c-target { color:#b4440a; font-weight:700; }
.dia { background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:10px; overflow:auto; max-height:calc(100vh - 60px); }
.ladder .rail { stroke:#1d2228; stroke-width:3; } .ladder .w { stroke:#1d2228; stroke-width:1.4; fill:none; }
.ladder .sym { stroke:#1d2228; stroke-width:2; fill:none; } .ladder .coil { stroke:#15803d; }
.ladder .tag { font:12px ui-monospace,Consolas,monospace; fill:#1d2228; } .ladder .out { fill:#15803d; font-weight:700; }
.ladder .q { font:700 11px system-ui; fill:#15803d; }
.ladder .box { fill:#f4f8fb; stroke:#0e7490; stroke-width:1.4; } .ladder .bname { font:700 11.5px system-ui; fill:#0e7490; } .ladder .barg { font:11px ui-monospace,Consolas,monospace; fill:#1d2228; }
.ladder .num { font:600 11px system-ui; fill:#8a939e; } .ladder .cmt { font:italic 12px system-ui; fill:#59626e; }
.ladder .neutral { font:10.5px ui-monospace,Consolas,monospace; fill:#8a939e; } .ladder .sep { stroke:#e1e5ea; } .ladder .hi { fill:#fff8e6; stroke:#e3c770; }
.note { max-width:1150px; background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:10px 14px; font-size:13px; }
.note p { margin:4px 0; }
@media (max-width: 1300px) { .layout { grid-template-columns:1fr; } .left { position:static; } }
@media (max-width: 1000px) { .grid { grid-template-columns:1fr; } .pc { grid-template-columns:1fr; } }
.c-bar { color:#0e7490; font-weight:900; background:#e3eef4; border-radius:2px; }
`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ladder syntax B variations</title>
<style>
${CSS}</style></head><body>
<h1>Phase 5 · Ladder, variations of B (mockup)</h1>
<p class="lead">Four answers to "where does a rung start and stop?" and "how are several outputs written?". Same program and drawing as the first mockup. In every variant the editor adds a <b>rung column</b> (the rung number, like the S/T column) and shades every other rung, so the boundaries show even before you read the text.</p>
<ol class="choices">
  <li><b>Which variation?</b> B1, B2, B3, B4, or a mix (e.g. B2's <code>rung</code> with B3's <code>[set lamp]</code>).</li>
  <li><b>The rung column and bands</b>: keep them in the editor? (They work with any variant.)</li>
</ol>

<div class="layout">
  <div class="left"><h2>What they all mean</h2><div class="dia">${ladderSvg(RUNGS, [6])}</div></div>
  <div>
    <h2>Four variations</h2>
    <div class="grid">${VARIANTS.map(card).join("")}</div>
    <h2>Why not AND between outputs?</h2>
    <div class="note">
      <p>In the drawing, <code>AND</code> between conditions is contacts <b>in series</b>; outputs side by side are <b>parallel branches</b>. Writing <code>-(U lamp) AND -[RES t1]</code> would make AND mean series on the left and parallel on the right. And <code>OR</code> has no meaning between outputs (every output on a true rung runs). So outputs are either listed side by side (B1, B3) or one per line (B2, B4), which is what the drawing shows: a stack.</p>
    </div>
  </div>
</div>
</body></html>`;

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  mkdirSync("docs/mockups/ladder", { recursive: true });
  writeFileSync("docs/mockups/ladder/b.html", html);
  console.log("docs/mockups/ladder/b.html");
}
