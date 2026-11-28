/**
 * Builds docs/mockups/ladder/index.html: Phase 5 mockup. Four ways to write ladder rungs in qSFC
 * (each one the same program, next to an SFC routine so you can tell them apart), and the drawn
 * ladder they all mean, with Studio's neutral text under each rung.
 *   npx tsx scripts/mockup-ladder.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------- the program, as Studio sees it
type El =
  | { k: "no" | "nc"; tag: string }
  | { k: "coil"; tag: string; q?: "L" | "U" }
  | { k: "box"; name: string; args: string[] }
  | { k: "ser" | "par"; items: El[] };

const no = (tag: string): El => ({ k: "no", tag });
const nc = (tag: string): El => ({ k: "nc", tag });
const coil = (tag: string, q?: "L" | "U"): El => (q ? { k: "coil", tag, q } : { k: "coil", tag });
const box = (name: string, ...args: string[]): El => ({ k: "box", name, args });
const ser = (...items: El[]): El => ({ k: "ser", items });
const par = (...items: El[]): El => ({ k: "par", items });

interface Rung {
  comment?: string;
  el: El;
  neutral: string;
}

export const RUNGS: Rung[] = [
  { comment: "Start / stop with seal-in", el: ser(par(no("start_btn"), no("motor")), nc("stop_btn"), coil("motor")), neutral: "[XIC(start_btn),XIC(motor)]XIO(stop_btn)OTE(motor);" },
  { el: ser(no("start_btn"), box("ONS", "start_btn_ons"), box("ADD", "count", "1", "count")), neutral: "XIC(start_btn)ONS(start_btn_ons)ADD(count,1,count);" },
  { el: ser(no("part_in"), box("TON", "t1", "2000", "0")), neutral: "XIC(part_in)TON(t1,2000,0);" },
  { el: ser(no("t1.DN"), coil("lamp", "L")), neutral: "XIC(t1.DN)OTL(lamp);" },
  { el: ser(no("reset_btn"), par(coil("lamp", "U"), box("RES", "t1"))), neutral: "XIC(reset_btn)[OTU(lamp),RES(t1)];" },
  { el: ser(box("GEQ", "count", "10"), coil("batch_done")), neutral: "GEQ(count,10)OTE(batch_done);" },
  { comment: "Pump, and the ready lamp", el: ser(no("auto"), nc("fault"), par(coil("pump"), ser(no("ready"), par(coil("ready_lamp"), box("TON", "t2", "5000", "0"))))), neutral: "XIC(auto)XIO(fault)[OTE(pump),XIC(ready)[OTE(ready_lamp),TON(t2,5000,0)]];" },
  { el: box("JSR", "fill_seq", "0"), neutral: "JSR(fill_seq,0);" },
];

// ---------------------------------------------------------------- a small ladder drawing
const ROW = 62;
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function size(e: El): { w: number; h: number } {
  switch (e.k) {
    case "no":
    case "nc":
    case "coil":
      return { w: Math.max(78, e.tag.length * 7.4 + 16), h: 1 };
    case "box":
      return { w: Math.max(96, e.args.join(", ").length * 6.8 + 30), h: 1 };
    case "ser": {
      const s = e.items.map(size);
      return { w: s.reduce((a, b) => a + b.w, 0), h: Math.max(...s.map((x) => x.h)) };
    }
    case "par": {
      const s = e.items.map(size);
      return { w: Math.max(...s.map((x) => x.w)) + 24, h: s.reduce((a, b) => a + b.h, 0) };
    }
  }
}

function draw(e: El, x: number, y: number): string {
  const { w } = size(e);
  const wire = (x1: number, x2: number, yy = y) => (x2 > x1 ? `<path class="w" d="M${x1} ${yy}H${x2}"/>` : "");
  const mid = x + w / 2;
  switch (e.k) {
    case "no":
    case "nc": {
      const a = mid - 9;
      const b = mid + 9;
      return (
        wire(x, a) + wire(b, x + w) +
        `<path class="sym" d="M${a} ${y - 11}V${y + 11}M${b} ${y - 11}V${y + 11}"/>` +
        (e.k === "nc" ? `<path class="sym" d="M${a - 3} ${y + 12}L${b + 3} ${y - 12}"/>` : "") +
        `<text class="tag" x="${mid}" y="${y - 18}" text-anchor="middle">${esc(e.tag)}</text>`
      );
    }
    case "coil": {
      const a = mid - 11;
      const b = mid + 11;
      return (
        wire(x, a) + wire(b, x + w) +
        `<path class="sym coil" d="M${a + 5} ${y - 12}Q${a - 3} ${y} ${a + 5} ${y + 12}M${b - 5} ${y - 12}Q${b + 3} ${y} ${b - 5} ${y + 12}"/>` +
        (e.q ? `<text class="q" x="${mid}" y="${y + 4}" text-anchor="middle">${e.q}</text>` : "") +
        `<text class="tag out" x="${mid}" y="${y - 18}" text-anchor="middle">${esc(e.tag)}</text>`
      );
    }
    case "box": {
      const bx = x + 8;
      const bw = w - 16;
      const top = y - 14;
      return (
        wire(x, bx) + wire(bx + bw, x + w) +
        `<rect class="box" x="${bx}" y="${top}" width="${bw}" height="34" rx="2"/>` +
        `<text class="bname" x="${bx + bw / 2}" y="${top + 13}" text-anchor="middle">${e.name}</text>` +
        `<text class="barg" x="${bx + bw / 2}" y="${top + 27}" text-anchor="middle">${esc(e.args.join(", "))}</text>`
      );
    }
    case "ser": {
      let out = "";
      let cx = x;
      for (const it of e.items) {
        out += draw(it, cx, y);
        cx += size(it).w;
      }
      return out;
    }
    case "par": {
      let out = "";
      let row = 0;
      const ys: number[] = [];
      for (const it of e.items) {
        const s = size(it);
        const yy = y + row * ROW;
        ys.push(yy);
        out += wire(x, x + 12, yy) + draw(it, x + 12, yy) + wire(x + 12 + s.w, x + w, yy);
        row += s.h;
      }
      const last = ys[ys.length - 1]!;
      return out + `<path class="w" d="M${x} ${y}V${last}M${x + w} ${y}V${last}"/>`;
    }
  }
}

export function ladderSvg(rungs: Rung[], hi: number[]): string {
  const width = Math.max(...rungs.map((r) => size(r.el).w)) + 110;
  let y = 14;
  let body = "";
  const L = 40;
  const R = width - 20;
  rungs.forEach((r, i) => {
    const s = size(r.el);
    const top = y;
    if (r.comment) {
      body += `<text class="cmt" x="${L + 8}" y="${y + 12}">${esc(r.comment)}</text>`;
      y += 20;
    }
    const wy = y + 30;
    body += `<text class="num" x="${L - 10}" y="${wy + 4}" text-anchor="end">${i}</text>`;
    body += `<path class="w" d="M${L} ${wy}H${L + 10}"/>` + draw(r.el, L + 10, wy) + `<path class="w" d="M${L + 10 + s.w} ${wy}H${R}"/>`;
    y = wy + (s.h - 1) * ROW + 30;
    body += `<text class="neutral" x="${L + 8}" y="${y + 6}">${esc(r.neutral)}</text>`;
    y += 16;
    if (hi.includes(i)) body = `<rect class="hi" x="${L - 32}" y="${top - 2}" width="${R - L + 44}" height="${y - top}" rx="6"/>` + body;
    body += `<path class="sep" d="M${L} ${y}H${R}"/>`;
    y += 8;
  });
  return `<svg class="ladder" viewBox="0 0 ${width} ${y + 6}" width="${width}" height="${y + 6}" xmlns="http://www.w3.org/2000/svg">
<path class="rail" d="M${L} 6V${y}M${R} 6V${y}"/>${body}</svg>`;
}

// ---------------------------------------------------------------- the four ways to write it
interface Variant {
  id: string;
  title: string;
  idea: string;
  lines: string[];
  pros: string[];
  cons: string[];
}

const SFC = ["sfc fill_seq", "init idle", "-- batch_done AND NOT fault", "step fill 5s", "  on valve", "-- fill.done -> idle"];

const VARIANTS: Variant[] = [
  {
    id: "A",
    title: "A · Fat arrow  =>",
    idea: "<code>conditions =&gt; outputs</code>. <code>-&gt;</code> stays the SFC jump; <code>=&gt;</code> means \"drives\". A rung ending in <code>=&gt;</code> continues below: one output branch per indented line.",
    lines: [
      "ladder main",
      '  "Start / stop with seal-in"',
      "  (start_btn OR motor) AND NOT stop_btn => motor",
      "  rising start_btn => count := count + 1",
      "  part_in => TON t1 2s",
      "  t1.done => set lamp",
      "  reset_btn => reset lamp, RES t1",
      "  count >= 10 => batch_done",
      '  "Pump, and the ready lamp"',
      "  auto AND NOT fault =>",
      "    pump",
      "    ready =>",
      "      ready_lamp",
      "      TON t2 5s",
      "  call fill_seq",
    ],
    pros: ["Reads left to right like the drawing", "One rung = one line in the common case", "Same conditions as transitions"],
    cons: ["<code>=&gt;</code> and <code>-&gt;</code> are close at a glance (the colors help)"],
  },
  {
    id: "B",
    title: "B · Coils and boxes  -( )  -[ ]",
    idea: "Outputs are written like their ladder symbols: <code>-( motor )</code> a coil, <code>-(L lamp)</code> / <code>-(U lamp)</code> latch / unlatch, <code>-[TON t1 2s]</code> a box. A condition alone on a line opens output branches indented below.",
    lines: [
      "ladder main",
      '  "Start / stop with seal-in"',
      "  (start_btn OR motor) AND NOT stop_btn  -( motor )",
      "  rising start_btn  -[ count := count + 1 ]",
      "  part_in  -[TON t1 2s]",
      "  t1.done  -(L lamp)",
      "  reset_btn  -(U lamp)  -[RES t1]",
      "  count >= 10  -( batch_done )",
      '  "Pump, and the ready lamp"',
      "  auto AND NOT fault",
      "    -( pump )",
      "    ready",
      "      -( ready_lamp )",
      "      -[TON t2 5s]",
      "  -[call fill_seq]",
    ],
    pros: ["Unmistakably ladder: nothing looks like SFC", "Coil vs. latch vs. box is visible in the text", "Familiar to anyone who drew ladder on paper"],
    cons: ["More punctuation to type", "<code>(L)</code> / <code>(U)</code> instead of qSFC's <code>set</code> / <code>reset</code> words"],
  },
  {
    id: "C",
    title: "C · if … then",
    idea: "<code>if conditions then outputs</code>, like a sentence. A rung ending in <code>then</code> continues below, indented.",
    lines: [
      "ladder main",
      '  "Start / stop with seal-in"',
      "  if (start_btn OR motor) AND NOT stop_btn then motor",
      "  if rising start_btn then count := count + 1",
      "  if part_in then TON t1 2s",
      "  if t1.done then set lamp",
      "  if reset_btn then reset lamp, RES t1",
      "  if count >= 10 then batch_done",
      '  "Pump, and the ready lamp"',
      "  if auto AND NOT fault then",
      "    pump",
      "    if ready then",
      "      ready_lamp",
      "      TON t2 5s",
      "  call fill_seq",
    ],
    pros: ["Plain English, easy for beginners", "Nothing like SFC's <code>--</code> / <code>-&gt;</code>"],
    cons: [
      "Looks like ST, where <code>IF x THEN motor := 1</code> <b>latches</b>; a ladder coil drops when <code>x</code> is false. A real trap for students",
      "Two extra words on every rung",
    ],
  },
  {
    id: "D",
    title: "D · Colon  :",
    idea: "<code>conditions: outputs</code>, like a label. A rung ending in <code>:</code> continues below, indented (as in Python).",
    lines: [
      "ladder main",
      '  "Start / stop with seal-in"',
      "  (start_btn OR motor) AND NOT stop_btn: motor",
      "  rising start_btn: count := count + 1",
      "  part_in: TON t1 2s",
      "  t1.done: set lamp",
      "  reset_btn: reset lamp, RES t1",
      "  count >= 10: batch_done",
      '  "Pump, and the ready lamp"',
      "  auto AND NOT fault:",
      "    pump",
      "    ready:",
      "      ready_lamp",
      "      TON t2 5s",
      "  call fill_seq",
    ],
    pros: ["Shortest", "Indented blocks read naturally"],
    cons: ["The colon is easy to miss in a long condition", "<code>:</code> already means a type in <code>tag x : BOOL</code>"],
  },
];

// ---------------------------------------------------------------- highlighting (mockup only)
const KW = new Set(["ladder", "sfc", "init", "step", "on", "set", "reset", "call", "rising", "if", "then"]);
const LOGIC = new Set(["AND", "OR", "NOT"]);
const BOXES = new Set(["TON", "TOF", "RTO", "RES", "CTU", "CTD"]);

function hl(line: string, v: string): string {
  if (/^\s*"/.test(line)) return `<span class="c-str">${esc(line)}</span>`;
  const m = /^(\s*)(--)(.*)$/.exec(line);
  if (m) {
    // SFC transition: -- condition -> target
    const [, ind, dash, rest] = m;
    const j = /^(.*?)(\s->\s)(\w+)$/.exec(rest!);
    return `${ind}<span class="c-trans">${dash}</span>${j ? `${words(j[1]!)}<span class="c-jump">${esc(j[2]!)}</span><span class="c-target">${j[3]}</span>` : words(rest!)}`;
  }
  // ladder: split at the operator
  const ops: Record<string, RegExp> = { A: /(\s=>\s?|\s=>$)/, B: /(-\(|-\[)/, C: /(\sthen\b)/, D: /(:\s|:$)/ };
  const op = ops[v]!;
  const at = line.search(op);
  if (at < 0 || /^\s*(ladder|sfc|init|step)\b/.test(line) || /^\s+(on)\b/.test(line)) {
    const indent = /^\s*/.exec(line)![0];
    const body = line.slice(indent.length);
    if (/^(ladder|sfc|init|step|on|call|if)\b/.test(body) || body === "") return indent + words(body);
    return indent + outs(body, v); // an output line under an open rung
  }
  const mOp = op.exec(line.slice(at))![0];
  return words(line.slice(0, at)) + `<span class="c-drive">${esc(mOp)}</span>` + outs(line.slice(at + mOp.length), v);
}

function words(s: string): string {
  return s.replace(/("[^"]*")|(\b\d+(?:\.\d+)?(?:ms|s)?\b)|(\b[A-Za-z_][\w.]*\b)|([()<>=:+,]|>=|:=)/g, (all, str, num, word, op) => {
    if (str) return `<span class="c-str">${esc(str)}</span>`;
    if (num) return `<span class="c-num">${num}</span>`;
    if (word) {
      if (KW.has(word)) return `<span class="c-kw">${word}</span>`;
      if (LOGIC.has(word)) return `<span class="c-logic">${word}</span>`;
      if (BOXES.has(word)) return `<span class="c-box">${word}</span>`;
      return `<span class="c-tag">${word}</span>`;
    }
    return `<span class="c-op">${esc(op ?? all)}</span>`;
  });
}

/** The output side: output tags in the output color. */
function outs(s: string, v: string): string {
  if (v === "B") {
    return s.replace(/(-\(|-\[)([^)\]]*)([)\]])|([^-]+)/g, (all, open, inner, close, rest) => {
      if (rest !== undefined) return words(rest);
      return `<span class="c-drive">${esc(open)}</span>${outWords(inner)}<span class="c-drive">${close}</span>`;
    });
  }
  // a nested rung on an output line: "ready => ..." / "if ready then" / "ready:"
  const ops: Record<string, RegExp> = { A: /\s=>/, C: /\sthen\b/, D: /:/ };
  const at = s.search(ops[v]!);
  if (at >= 0 && !/:=/.test(s)) return hl(s, v);
  return outWords(s);
}

function outWords(s: string): string {
  // "count := count + 1": the target is an output, the rest are reads
  const asg = /^(\s*)(\w+)(\s*:=\s*)(.*)$/.exec(s);
  if (asg) return `${asg[1]}<span class="c-out">${asg[2]}</span><span class="c-op">${esc(asg[3]!)}</span>${words(asg[4]!)}`;
  return s.replace(/(\b(?:set|reset|call|L|U)\b)|(\b(?:TON|TOF|RTO|RES|CTU|CTD)\b)|(\b\d+(?:ms|s)?\b)|(\b[A-Za-z_][\w.]*\b)/g, (all, kw, bx, num, word) => {
    if (kw) return `<span class="c-kw">${kw}</span>`;
    if (bx) return `<span class="c-box">${bx}</span>`;
    if (num) return `<span class="c-num">${num}</span>`;
    return `<span class="c-out">${word}</span>`;
  });
}

const code = (lines: string[], v: string) =>
  `<pre class="code">${lines.map((l, i) => `<span class="ln"><span class="no">${i + 1}</span>${hl(l, v)}</span>`).join("")}</pre>`;

const card = (v: Variant) => `
<section class="card" id="v${v.id}">
  <h3>${v.title}</h3>
  <p class="idea">${v.idea}</p>
  ${code([...v.lines, "", ...SFC], v.id)}
  <div class="pc"><ul class="pros">${v.pros.map((p) => `<li>${p}</li>`).join("")}</ul><ul class="cons">${v.cons.map((p) => `<li>${p}</li>`).join("")}</ul></div>
</section>`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ladder syntax mockup</title>
<style>
body { margin:0; padding:16px; font:14px/1.45 system-ui,sans-serif; background:#e9ecf0; color:#1d2228; }
h1 { font-size:18px; margin:0 0 4px; } h2 { font-size:15px; margin:24px 0 8px; } h3 { font-size:14.5px; margin:0 0 4px; }
.lead { color:#59626e; max-width:1150px; margin:0 0 10px; }
.choices { background:#fff8e6; border:1px solid #e3c770; border-radius:8px; padding:10px 14px 10px 30px; max-width:1150px; margin:0; }
.choices li { margin:3px 0; }
code { font:12.5px ui-monospace,Consolas,monospace; background:#eef0f3; padding:0 3px; border-radius:3px; }
.layout { display:grid; grid-template-columns:auto minmax(0, 1fr); gap:16px; align-items:start; }
.left { position:sticky; top:8px; }
.grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:14px; }
.card { background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:12px 14px; }
.idea { margin:0 0 8px; color:#38404a; font-size:13px; }
.code { margin:0; padding:8px 0; background:#fafbfc; border:1px solid #e1e5ea; border-radius:6px; font:13px/1.6 ui-monospace,Consolas,monospace; overflow:auto; }
.ln { display:block; white-space:pre; } .no { display:inline-block; width:28px; padding-right:10px; text-align:right; color:#a0a8b2; }
.pc { display:grid; grid-template-columns:1fr 1fr; gap:10px; font-size:12.5px; margin-top:8px; }
.pc ul { margin:0; padding-left:18px; } .pros li::marker { content:"+  "; color:#15803d; font-weight:700; } .cons li::marker { content:"−  "; color:#b42318; font-weight:700; }
.c-kw { color:#7c3aed; font-weight:700; } .c-logic { color:#1f2328; font-weight:700; } .c-tag { color:#1f2328; }
.c-out { color:#15803d; font-weight:700; } .c-drive { color:#15803d; font-weight:800; background:#e7f6ec; border-radius:3px; }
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
.rules { max-width:1150px; background:#fff; border:1px solid #c9cfd6; border-radius:10px; padding:10px 14px 10px 32px; margin:0; font-size:13px; }
.rules li { margin:3px 0; }
@media (max-width: 1300px) { .layout { grid-template-columns:1fr; } .left { position:static; } }
@media (max-width: 1000px) { .grid { grid-template-columns:1fr; } .pc { grid-template-columns:1fr; } }
</style></head><body>
<h1>Phase 5 · Ladder in qSFC (mockup)</h1>
<p class="lead">The same program written four ways, under an SFC routine of the same file, so you can see which one never gets confused with SFC (<code>-- condition</code> is a transition, <code>-&gt; idle</code> is a jump). All four export exactly the rungs drawn below.</p>
<ol class="choices">
  <li><b>Which way to write rungs?</b> A, B, C or D (or a mix: e.g. A's layout with B's <code>-(L)</code>).</li>
  <li><b>Output branches</b> (rung 6, highlighted): each variant shows its way: a rung that ends in its operator continues on indented lines, one branch per line.</li>
  <li>A line with no conditions (<code>call fill_seq</code>) is a rung that always runs. Any rung can still be written in Studio's own text: <code>rung XIC(a) [XIO(b),XIC(c)] OTE(d);</code></li>
</ol>

<div class="layout">
  <div class="left"><h2>What they all mean (drawn live, like the SFC)</h2><div class="dia">${ladderSvg(RUNGS, [6])}</div></div>
  <div><h2>Four ways to write it</h2><div class="grid">${VARIANTS.map(card).join("")}</div></div>
</div>

<h2>Shared by every variant</h2>
<ul class="rules">
  <li>Conditions are the transition conditions: <code>AND</code> = contacts in series, <code>OR</code> = a branch, <code>NOT x</code> = XIO, <code>count &gt;= 10</code> = GEQ, <code>t1.done</code> = <code>t1.DN</code>.</li>
  <li>Outputs use the action words: a tag = OTE, <code>set</code> / <code>reset</code> = OTL / OTU, <code>x := expr</code> = MOV / ADD / CPT, <code>TON t1 2s</code>, <code>RES t1</code>, <code>call seq</code> = JSR. Several outputs: commas.</li>
  <li><code>rising x</code> = XIC(x) ONS(x_ons); the storage bit <code>x_ons</code> is created. Import turns ONS back into <code>rising</code>.</li>
  <li>A <code>"string"</code> line is the comment of the next rung (as in Studio).</li>
  <li>Import writes this form when a rung maps to it exactly; otherwise the Studio text line, so the file always mirrors the L5X.</li>
</ul>
</body></html>`;

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  mkdirSync("docs/mockups/ladder", { recursive: true });
  writeFileSync("docs/mockups/ladder/index.html", html);
  console.log("docs/mockups/ladder/index.html");
}
