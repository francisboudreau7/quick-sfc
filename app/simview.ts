/**
 * Values in the code while simulating (docs/mockups/values: variant E, NOT contacts N3, power
 * flow F2). Pure: from the file's lines, the compiled program and the simulator, it says what
 * the editor marks; app/editor.ts draws it.
 *  - A Boolean tag is colored by its value (on / off); a `NOT x` contact by what it does, with a
 *    chip after it giving x's own value. Numbers, timers and counters get a chip with their
 *    value; an active step's name gets its time.
 *  - Ladder rungs (View → Rung power lines): a line under each part that power reaches, and a
 *    stop mark after the part where it stops; a rail right of `rung` while the routine runs.
 */
import type { CompileResult } from "../src/compile.js";
import { READABLE_MEMBERS } from "../src/model/ast.js";
import { parts, type LNode } from "../src/ladder/model.js";
import { scan, type Tok } from "../src/tags/lexer.js";
import type { PartState } from "../src/sim/ladder.js";
import type { Value } from "../src/st/expr.js";
import { rungAt } from "./ladder-edit.js";

/** What the editor needs from the simulator. */
export interface SimSource {
  valueOf(path: string): { value: Value; bool: boolean; timer?: boolean } | undefined;
  ladderState(routine: string): Array<PartState[] | undefined>;
  ranLastScan(routine: string): boolean;
  stepList(): Array<{ routine: string; name: string; active: boolean; t: number }>;
}

/** Lines are 1-based, columns 0-based (from inclusive, to exclusive). */
export interface SimMark {
  line: number;
  from: number;
  to: number;
  /**
   * sv-pw: the power line under the text (the wire); sv-pw-r / sv-pw-l: only its right / left half
   * of the character (a wire starting or ending at a rail or a bar). sv-bar*: a branch bar power
   * goes through, drawn as a vertical wire: -first from the wire down, -last from the top to the
   * wire, sv-bar through the whole line, -cross a bar the wire only crosses.
   */
  cls: "sv-on" | "sv-off" | "sv-pw" | "sv-pw-r" | "sv-pw-l" | "sv-bar" | "sv-bar-first" | "sv-bar-last" | "sv-bar-cross";
}
export interface SimChip {
  line: number;
  at: number;
  text: string;
  cls: "sv-c1" | "sv-c0" | "sv-cn" | "sv-stop";
}
export interface SimRail {
  line: number;
  col: number;
}
export interface SimView {
  marks: SimMark[];
  chips: SimChip[];
  rails: SimRail[];
}

const fmt = (v: Value, timer = false): string => {
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "string") return `'${v}'`;
  const n = Number.isInteger(v) ? String(v) : v.toFixed(2);
  return timer ? `${n} ms` : n;
};
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function simView(lines: readonly string[], r: CompileResult, sim: SimSource, opts: { power: boolean }): SimView {
  const out: SimView = { marks: [], chips: [], rails: [] };
  const active = new Map(sim.stepList().filter((s) => s.active).map((s) => [s.name.toLowerCase(), s.t]));
  for (const routine of r.routines) {
    const { from, to } = routine.lines;
    for (let n = from + 1; n <= Math.min(to, lines.length); n++) values(lines[n - 1]!, n, sim, active, out);
    if (routine.node.kind === "ladder" && sim.ranLastScan(routine.name)) ladder(lines, routine.node.rungs, sim.ladderState(routine.name), opts.power, out);
  }
  return out;
}

// ---- values ---------------------------------------------------------------------------------

function values(text: string, n: number, sim: SimSource, active: Map<string, number>, out: SimView): void {
  const step = /^(\s*)(init|step)\s+([A-Za-z_]\w*)/i.exec(text);
  if (step) {
    const t = active.get(step[3]!.toLowerCase());
    if (t !== undefined) {
      const from = step[0].length - step[3]!.length;
      out.marks.push({ line: n, from, to: step[0].length, cls: "sv-on" });
      out.chips.push({ line: n, at: step[0].length, text: seconds(t), cls: "sv-cn" });
    }
    return;
  }
  const toks = scan([{ text, line: n, col: 1 }]).toks;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    const isNot = t.k === "kw" || t.k === "id" ? t.u === "NOT" : false;
    const start = isNot ? i + 1 : i;
    const p = path(toks, start);
    if (!p) continue;
    const v = sim.valueOf(p.path);
    if (!v) {
      i = p.last;
      continue;
    }
    const end = toks[p.last]!.end - 1;
    if (v.bool) {
      const on = !!v.value;
      if (isNot) {
        // N3: the contact colored by what it does, a chip with the tag's own value
        out.marks.push({ line: n, from: t.col - 1, to: end, cls: on ? "sv-off" : "sv-on" });
        out.chips.push({ line: n, at: end, text: on ? "1" : "0", cls: on ? "sv-c1" : "sv-c0" });
      } else out.marks.push({ line: n, from: toks[start]!.col - 1, to: end, cls: on ? "sv-on" : "sv-off" });
    } else out.chips.push({ line: n, at: end, text: fmt(v.value, v.timer), cls: "sv-cn" });
    i = p.last;
  }
}

/** A tag or member path starting at token i: `run`, `fill.done` (as `fill.dn`), `t1.ACC`. */
function path(toks: readonly Tok[], i: number): { path: string; last: number } | undefined {
  const t = toks[i];
  if (!t || t.k !== "id") return undefined;
  let p = t.t;
  let last = i;
  while (toks[last + 1]?.t === "." && toks[last + 1]!.col === toks[last]!.end) {
    const m = toks[last + 2];
    if (!m || m.col !== toks[last + 1]!.end || (m.k !== "id" && m.k !== "kw" && m.k !== "num")) break;
    p += `.${READABLE_MEMBERS[m.t.toLowerCase()] ?? m.t}`;
    last += 2;
  }
  return { path: p, last };
}

// ---- ladder: rail and power lines ----------------------------------------------------------

type Rung = Extract<CompileResult["routines"][number]["node"], { kind: "ladder" }>["rungs"][number];

function ladder(lines: readonly string[], rungs: readonly Rung[], states: Array<PartState[] | undefined>, power: boolean, out: SimView): void {
  rungs.forEach((rung, i) => {
    const at = rungAt(lines, rung.span.line - 1);
    const head = lines[rung.span.line - 1] ?? "";
    const col = head.search(/rung\b/i) + 4;
    if (at && col >= 4) for (let k = at.from; k <= at.to; k++) out.rails.push({ line: k + 1, col });
    const st = states[i];
    if (!power || !st) return;
    // the wire from the rail to the first thing on the rung
    if (at && col >= 4) {
      const first = head.slice(col).search(/\S/);
      if (first > 0) {
        out.marks.push({ line: rung.span.line, from: col, to: col + 1, cls: "sv-pw-r" });
        if (first > 1) out.marks.push({ line: rung.span.line, from: col + 1, to: col + first, cls: "sv-pw" });
      }
    }
    if (!rung.body) return;
    const nodes = [...parts(rung.body)];
    const state = new Map(nodes.map((nd, k) => [nd, st[k]] as const));
    bars(lines, nodes, state, out);
    const segs: Array<{ line: number; from: number; to: number; stop: boolean; node: LNode }> = [];
    nodes.forEach((node, k) => {
      const s = st[k];
      if (!s?.pin) return;
      const r = range(lines, node);
      if (!r) return;
      segs.push({ ...r, stop: s.closed === false, node });
    });
    const next = wired(rung.body);
    // one line per run of powered parts: joined across spaces and bars when one part follows the
    // other in series (not two branches' rows that only share a line), not after a stop
    segs.sort((a, b) => a.line - b.line || a.from - b.from);
    let cur: (typeof segs)[number] | undefined;
    const flush = (): void => {
      if (cur) out.marks.push({ line: cur.line, from: cur.from, to: cur.to, cls: "sv-pw" });
    };
    for (const s of segs) {
      if (s.stop) out.chips.push({ line: s.line, at: s.to, text: "✕", cls: "sv-stop" });
      const gap = cur && cur.line === s.line ? (lines[s.line - 1] ?? "").slice(cur.to, s.from) : undefined;
      if (cur && !cur.stop && gap !== undefined && /^[\s|]*$/.test(gap) && next.get(cur.node)?.has(s.node)) {
        cur.to = s.to;
        cur.stop = s.stop;
        cur.node = s.node;
      } else {
        flush();
        cur = { ...s };
      }
    }
    flush();
  });
}

/**
 * For each part, the parts the wire goes to next: in a series, the last parts of one item (of
 * every row, for a branch) lead to the first part of the next item.
 */
function wired(body: LNode): Map<LNode, Set<LNode>> {
  const out = new Map<LNode, Set<LNode>>();
  const first = (n: LNode): LNode | undefined => (n.k === "ser" ? (n.items[0] ? first(n.items[0]) : undefined) : n.k === "par" ? (n.rows[0] ? first(n.rows[0]) : undefined) : n);
  const lasts = (n: LNode): LNode[] => (n.k === "ser" ? (n.items.length ? lasts(n.items[n.items.length - 1]!) : []) : n.k === "par" ? n.rows.flatMap(lasts) : [n]);
  const walk = (n: LNode): void => {
    if (n.k === "ser") {
      n.items.forEach((it, i) => {
        const nx = n.items[i + 1];
        const f = nx ? first(nx) : undefined;
        if (f) for (const l of lasts(it)) (out.get(l) ?? out.set(l, new Set()).get(l)!).add(f);
        walk(it);
      });
    } else if (n.k === "par") n.rows.forEach(walk);
  };
  walk(body);
  return out;
}

/**
 * Branch bars (written in bars) that power reaches: each row's opening bar when power gets to the
 * branch, the closing bar on each row that passes it on. Drawn as the power line, vertically.
 */
function bars(lines: readonly string[], nodes: readonly LNode[], state: Map<LNode, PartState | undefined>, out: SimView): void {
  const text = (line: number): string => lines[line - 1] ?? "";
  /** Where a node starts: its first part, or its first row's opening bar for a branch. */
  const start = (n: LNode): { line: number; col: number } | undefined => {
    if (n.k === "ser") return n.items[0] ? start(n.items[0]) : undefined;
    if (n.k === "par") return n.rows[0] ? rowBar(n.rows[0]) : undefined;
    const r = range(lines, n);
    return r ? { line: r.line, col: r.from } : undefined;
  };
  /** The bar right before a row: the nearest `|` on its left, past spaces. */
  const rowBar = (row: LNode): { line: number; col: number } | undefined => {
    const s = start(row);
    if (!s) return undefined;
    const t = text(s.line);
    let c = s.col - 1;
    while (c >= 0 && t[c] === " ") c--;
    return c >= 0 && t[c] === "|" ? { line: s.line, col: c } : undefined;
  };
  /** Where a node ends on its first line (after its closing bar for a branch). */
  const end = (n: LNode): { line: number; col: number } | undefined => {
    if (n.k === "ser") return n.items.length ? end(n.items[n.items.length - 1]!) : undefined;
    if (n.k === "par") {
      const c = close(n);
      return c ? { line: c.line, col: c.col + 1 } : undefined;
    }
    const r = range(lines, n);
    return r ? { line: r.line, col: r.to } : undefined;
  };
  /** A branch's closing bar on its first row: the first `|` after the row, past spaces. */
  const close = (par: Extract<LNode, { k: "par" }>): { line: number; col: number } | undefined => {
    const e = par.rows[0] ? end(par.rows[0]) : undefined;
    if (!e) return undefined;
    const t = text(e.line);
    let c = e.col;
    while (c < t.length && t[c] === " ") c++;
    return t[c] === "|" ? { line: e.line, col: c } : undefined;
  };
  const after = (line: number, c: number): number => {
    const t = text(line);
    let x = c;
    while (x < t.length && t[x] === " ") x++;
    return x;
  };
  const wire = (line: number, from: number, to: number): void => {
    if (to > from) out.marks.push({ line, from, to, cls: "sv-pw" });
  };
  /** A vertical wire on column `col` from line a to line b (over the bars and the spaces between rows). */
  const vertical = (col: number, a: number, b: number): void => {
    for (let l = a; l <= b; l++) {
      const ch = text(l)[col];
      if (ch !== "|" && ch !== " ") continue;
      const cls = a === b ? "sv-bar-cross" : l === a ? "sv-bar-first" : l === b ? "sv-bar-last" : "sv-bar";
      out.marks.push({ line: l, from: col, to: col + 1, cls });
    }
  };
  for (const n of nodes) {
    if (n.k !== "par" || n.form !== "bars" || !state.get(n)?.pin) continue;
    const bs = n.rows.map(rowBar);
    const b0 = bs[0];
    if (!b0) continue;
    const lastLine = Math.max(...bs.map((b) => b?.line ?? b0.line));
    // the opening bar: power reaches every row
    vertical(b0.col, b0.line, lastLine);
    for (const b of bs) {
      if (!b) continue;
      out.marks.push({ line: b.line, from: b.col, to: b.col + 1, cls: "sv-pw-r" });
      wire(b.line, b.col + 1, after(b.line, b.col + 1));
    }
    // the closing bar joins the rows that pass back to the first row: down to the last one
    const c = close(n);
    let lastPassing = -1;
    n.rows.forEach((row, k) => {
      if (state.get(row)?.power) lastPassing = k;
    });
    if (!c || lastPassing < 0) continue;
    vertical(c.col, b0.line, bs[lastPassing]?.line ?? b0.line);
    n.rows.forEach((row, k) => {
      const b = bs[k];
      const e = end(row);
      if (!b || !e || e.line !== b.line || !state.get(row)?.power) return;
      wire(b.line, e.col, c.col);
      out.marks.push({ line: b.line, from: c.col, to: c.col + 1, cls: "sv-pw-l" });
    });
    if (state.get(n)?.power) {
      out.marks.push({ line: c.line, from: c.col, to: c.col + 1, cls: "sv-pw-r" });
      wire(c.line, c.col + 1, after(c.line, c.col + 1));
    }
  }
}

/** Where a part is written: its tag, `NOT x`, `rising x`, `( x )`, a comparison, a box. */
function range(lines: readonly string[], n: LNode): { line: number; from: number; to: number } | undefined {
  const of = (sp: { line: number; col: number; endCol?: number }) => ({ line: sp.line, from: sp.col - 1, to: (sp.endCol ?? sp.col + 1) - 1 });
  switch (n.k) {
    case "no":
      return of(n.tag.span);
    case "nc":
    case "rising": {
      const r = of(n.tag.span);
      const before = (lines[r.line - 1] ?? "").slice(0, r.from);
      const m = (n.k === "nc" ? /NOT\s+$/i : /rising\s+$/i).exec(before);
      return m ? { ...r, from: m.index } : r;
    }
    case "cmp":
      return of(n.text.span);
    case "coil": {
      const r = of(n.tag.span);
      const text = lines[r.line - 1] ?? "";
      const open = text.lastIndexOf("(", r.from);
      const close = text.indexOf(")", r.to);
      return { line: r.line, from: open >= 0 ? open : r.from, to: close >= 0 ? close + 1 : r.to };
    }
    case "box":
      return of(n.span);
    default:
      return undefined;
  }
}
