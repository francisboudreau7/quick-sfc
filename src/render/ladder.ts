/**
 * The ladder drawing (Phase 5b, mockups docs/mockups/ladder): rails, contacts, coils, boxes and
 * branches, one rung under the other, from the same tree the export writes. Every part carries
 * `data-line` / `data-col` (its place in the text) so a click goes to the code; each rung is a
 * `<g class="qsfc-rung" data-rung data-from data-to>` so the cursor's rung can be lit.
 */
import type { SourceText } from "../model/ast.js";
import { parseNeutral } from "../ladder/format.js";
import { endsWithOutput, isOutput, parts as partsOf, rungTop, type LNode, type RungNode } from "../ladder/model.js";
import { monoWidth, SVG_MONO, SVG_SANS, themeRules, type SvgLook } from "./svg.js";

export interface LadderSvgOptions {
  look?: SvgLook;
  /** Routine name, for the accessible label. */
  name?: string;
  /**
   * Simulation (Phase 5c): per rung, the state of each part in `parts(tree)` order; contacts
   * that are inputs (`isInput`) get `data-input` so a click toggles them.
   */
  sim?: {
    rungs: ReadonlyArray<ReadonlyArray<{ closed?: boolean; power: boolean; pin?: boolean }> | undefined>;
    isInput: (tag: string) => boolean;
    /** Phase 5f (docs/mockups/values-diagram, W1): the routine ran in the last scan: rails and wires lit. */
    ran?: boolean;
    /** View → Rung power lines: the wires lit where power flows, ✕ where it stops. */
    power?: boolean;
    /** A tag or member's value (`settle.ACC`, `level`), for the boxes and comparisons. */
    value?: (path: string) => number | boolean | undefined;
  };
}

type PartLive = { closed?: boolean; power: boolean; pin?: boolean };
/** The live state while drawing one rung (simulation), by part. */
let live: Map<LNode, PartLive> | undefined;
let liveInput: ((tag: string) => boolean) | undefined;
/** Wires lit while drawing this rung (simulating, the routine ran, power lines on). */
let liveWires = false;
let liveValue: ((path: string) => number | boolean | undefined) | undefined;

/** Power arriving at a part (its left), and leaving it (its right). */
const pinOf = (x: LNode): boolean => liveWires && !!live?.get(x)?.pin;
function outOf(x: LNode): boolean {
  if (!liveWires) return false;
  const s = live?.get(x);
  if (!s) return false;
  if (x.k === "box") return !!s.pin && s.closed !== false;
  return s.power;
}
/** The stop mark after a part where power arrives and stops. */
function stopMark(x: LNode, cx: number, y: number): string {
  const s = live?.get(x);
  return liveWires && s?.pin && s.closed === false ? `<text class="ld-x" x="${n(cx)}" y="${n(y + 4)}" text-anchor="middle">✕</text>` : "";
}
const fmtV = (v: number | boolean | undefined): string => (v === undefined ? "—" : typeof v === "boolean" ? (v ? "1" : "0") : Number.isInteger(v) ? String(v) : v.toFixed(2));

/** " ld-on" / " ld-off" while simulating: a contact by its condition, an output by its power. */
function onCls(x: LNode, contact: boolean): string {
  if (!live) return "";
  const s = live.get(x);
  const on = contact ? (s?.closed ?? false) : (s?.power ?? false);
  return on ? " ld-on" : " ld-off";
}

function inputAttr(tag: SourceText): string {
  return live && liveInput?.(tag.text) ? ` data-input="${esc(tag.text)}"` : "";
}

/** Vertical room of one row: the wire is TOP px below the row's top. */
const TOP = 30;
const ROW = 58;
const GAP = 12;
const OPS: Record<string, string> = { GEQ: ">=", GRT: ">", LEQ: "<=", LES: "<", EQU: "=", NEQ: "<>" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v: number) => String(Math.round(v * 10) / 10);
const at = (t: SourceText | undefined) => (t && t.span.line ? ` data-line="${t.span.line}" data-col="${t.span.col}"` : "");

interface Size {
  w: number;
  h: number;
}

/** A box: its title and the lines under it. */
const TIMERS = new Set(["TON", "TOF", "RTO"]);
const COUNTERS = new Set(["CTU", "CTD"]);
/** A timer or counter box: its tag, preset and the bits shown at its right, as Studio online. */
function counterBox(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>): { tag: string; pre: string; unit: string; bits: string[] } | undefined {
  if (b.k !== "box" || b.assign || !(TIMERS.has(b.name) || COUNTERS.has(b.name)) || !b.args[0]) return undefined;
  const timer = TIMERS.has(b.name);
  const pre = b.preset !== undefined ? String(b.preset) : (b.args[1]?.text ?? "?");
  return { tag: b.args[0].text, pre, unit: timer ? " ms" : "", bits: timer ? ["EN", "TT", "DN"] : [b.name === "CTU" ? "CU" : "CD", "DN"] };
}

function boxLines(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>): { title: string; lines: string[] } {
  if (b.k === "cmp") return { title: b.op, lines: [b.a.text, b.b.text] };
  if (b.k === "rising") return { title: "ONS", lines: [b.storage] };
  if (b.assign) return { title: b.name, lines: [`${b.assign.target.text} :=`, b.assign.expr.text.trim()] };
  if (b.name === "JSR") return { title: "JSR", lines: [b.args[0]?.text ?? ""] };
  const c = counterBox(b);
  // room for the live accumulated value, so the box keeps its size while simulating
  if (c) return { title: `${b.name} ${c.tag}`, lines: [`PRE ${c.pre}${c.unit}`, `ACC ${"9".repeat(Math.max(4, c.pre.length))}${c.unit}`] };
  return { title: b.name, lines: b.args.map((a) => a.text) };
}

function boxSize(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>): { w: number; bh: number } {
  const { title, lines } = boxLines(b);
  const bits = counterBox(b) ? 26 : 0;
  const w = Math.max(64, monoWidth(title, 11) + 20, ...lines.map((l) => monoWidth(l, 11) + 16 + bits));
  return { w, bh: 18 + 13 * Math.max(counterBox(b) ? 3 : 1, lines.length) };
}

function label(t: string): number {
  return monoWidth(t, 11.5) + 18;
}

function size(x: LNode): Size {
  switch (x.k) {
    case "no":
    case "nc":
    case "coil":
      return { w: Math.max(64, label(x.tag.text)), h: ROW };
    case "rising": {
      const b = boxSize(x);
      return { w: Math.max(64, label(x.tag.text)) + b.w + 16, h: Math.max(ROW, TOP - 12 + b.bh + 14) };
    }
    case "cmp":
    case "box": {
      const b = boxSize(x);
      return { w: b.w + 16, h: Math.max(ROW, TOP - 12 + b.bh + 14) };
    }
    case "ser": {
      if (!x.items.length) return { w: 40, h: ROW };
      const s = x.items.map(size);
      return { w: s.reduce((a, b) => a + b.w, 0), h: Math.max(...s.map((v) => v.h)) };
    }
    case "par": {
      const s = x.rows.map(size);
      const cols = columns(x);
      const w = cols ? cols.reduce((a, b) => a + b, 0) : Math.max(...s.map((v) => v.w));
      return { w: w + 2 * GAP, h: s.reduce((a, b) => a + b.h, 0) };
    }
  }
}

const rowItems = (r: LNode): LNode[] => (r.k === "ser" ? r.items : [r]);

/**
 * Rows of a branch with the same number of parts, none of them a branch: one width per column,
 * so the contacts of the rows sit right above each other.
 */
function columns(p: Extract<LNode, { k: "par" }>): number[] | undefined {
  const rows = p.rows.map(rowItems);
  const n = rows[0]!.length;
  if (n === 0 || !rows.every((r) => r.length === n && r.every((i) => i.k !== "par" && i.k !== "ser"))) return undefined;
  return Array.from({ length: n }, (_, i) => Math.max(...rows.map((r) => size(r[i]!).w)));
}

/** An output, or a branch at the end whose rows all end with one: drawn against the right rail. */
const outputSide = (x: LNode): boolean => isOutput(x) || (x.k === "par" && x.rows.every(endsWithOutput));

/**
 * Draws `x` with its row's top at `top`; the wire runs at top + TOP. `avail` (at least its width):
 * the room up to the right rail; outputs are pushed to its right end, as Studio draws them.
 */
function draw(x: LNode, left: number, top: number, avail?: number): string {
  const natural = size(x).w;
  // a leaf given a wider cell (a column of a branch) is centered in it
  const leaf = x.k !== "ser" && x.k !== "par";
  if (leaf && avail !== undefined && avail > natural && (x.k === "box" || x.k === "cmp" || x.k === "rising")) {
    const pad = (avail - natural) / 2;
    const yy = top + TOP;
    return wireAt(left, left + pad, yy, pinOf(x)) + draw(x, left + pad, top) + wireAt(left + pad + natural, left + avail, yy, outOf(x));
  }
  const w = leaf && avail !== undefined ? Math.max(natural, avail) : natural;
  const y = top + TOP;
  const wire = (a: number, b: number, on = false, yy = y) => wireAt(a, b, yy, on);
  const mid = left + w / 2;
  switch (x.k) {
    case "no":
    case "nc": {
      const a = mid - 8;
      const b = mid + 8;
      return (
        `<g class="ld-part ld-contact${onCls(x, true)}"${at(x.tag)}${inputAttr(x.tag)}>` +
        `<rect class="ld-hit" x="${n(left)}" y="${n(top + 4)}" width="${n(w)}" height="${n(TOP + 12)}"/>` +
        wire(left, a, pinOf(x)) + wire(b, left + w, outOf(x)) +
        `<path class="ld-sym" d="M${n(a)} ${n(y - 10)}V${n(y + 10)}M${n(b)} ${n(y - 10)}V${n(y + 10)}"/>` +
        (x.k === "nc" ? `<path class="ld-sym" d="M${n(a - 3)} ${n(y + 11)}L${n(b + 3)} ${n(y - 11)}"/>` : "") +
        `<text class="ld-tag" x="${n(mid)}" y="${n(y - 16)}" text-anchor="middle">${esc(x.tag.text)}</text>` +
        (x.k === "nc" ? notBadge(x, mid, y) : "") +
        stopMark(x, b + 9, y) +
        `</g>`
      );
    }
    case "coil": {
      const a = mid - 11;
      const b = mid + 11;
      return (
        `<g class="ld-part ld-coil${onCls(x, false)}"${at(x.tag)}>` +
        `<rect class="ld-hit" x="${n(left)}" y="${n(top + 4)}" width="${n(w)}" height="${n(TOP + 12)}"/>` +
        wire(left, a, pinOf(x)) + wire(b, left + w, pinOf(x)) +
        `<path class="ld-sym" d="M${n(a + 5)} ${n(y - 11)}Q${n(a - 3)} ${n(y)} ${n(a + 5)} ${n(y + 11)}M${n(b - 5)} ${n(y - 11)}Q${n(b + 3)} ${n(y)} ${n(b - 5)} ${n(y + 11)}"/>` +
        (x.q !== "E" ? `<text class="ld-q" x="${n(mid)}" y="${n(y + 4)}" text-anchor="middle">${x.q}</text>` : "") +
        `<text class="ld-tag ld-out" x="${n(mid)}" y="${n(y - 16)}" text-anchor="middle">${esc(x.tag.text)}</text></g>`
      );
    }
    case "rising": {
      const cw = Math.max(64, label(x.tag.text));
      const contact: LNode = { k: "no", tag: x.tag };
      // the contact before the ONS shows the tag's state; the ONS box, its pulse
      const rs = live?.get(x);
      if (live) live.set(contact, { closed: rs?.closed ?? false, power: !!rs?.pin && !!rs?.closed, pin: rs?.pin ?? false });
      const through = !!rs?.pin && !!rs?.closed;
      return draw(contact, left, top) + wire(left + cw, left + cw + 8, liveWires && through) + boxAt(x, left + cw + 8, top, x.tag);
    }
    case "cmp":
      return wire(left, left + 8, pinOf(x)) + boxAt(x, left + 8, top, x.text, undefined, true) + wire(left + w - 8, left + w, outOf(x)) + stopMark(x, left + w - 4, y - 10);
    case "box":
      return wire(left, left + 8, pinOf(x)) + boxAt(x, left + 8, top, x.assign?.target ?? x.args[0], x.span) + wire(left + w - 8, left + w, outOf(x)) + stopMark(x, left + w - 4, y - 10);
    case "ser": {
      const full = Math.max(w, avail ?? w);
      if (!x.items.length) return wire(left, left + full, pinOf(x));
      const extra = full - w;
      // the trailing outputs move right by `extra`; an output branch takes it (its rows line up)
      let k = x.items.length;
      while (k > 0 && outputSide(x.items[k - 1]!)) k--;
      let out = "";
      let cx = left;
      let p = pinOf(x);
      x.items.forEach((it, i) => {
        const iw = size(it).w;
        if (i === k && extra > 0 && it.k !== "par") {
          out += wire(cx, cx + extra, p);
          cx += extra;
        }
        if (i === k && extra > 0 && it.k === "par") {
          out += draw(it, cx, top, iw + extra);
          cx += iw + extra;
          p = outOf(it);
          return;
        }
        out += draw(it, cx, top);
        cx += iw;
        p = outOf(it);
      });
      if (k === x.items.length && extra > 0) out += wire(cx, cx + extra, p);
      return out;
    }
    case "par": {
      const full = Math.max(w, avail ?? w);
      const cols = columns(x);
      let out = "";
      let rowTop = top;
      let last = y;
      const pin = pinOf(x);
      const ys: number[] = [];
      const passes: boolean[] = [];
      for (const r of x.rows) {
        const s = size(r);
        const yy = rowTop + TOP;
        last = yy;
        ys.push(yy);
        const rowOut = outOf(r);
        passes.push(rowOut);
        const inner = full - 2 * GAP;
        // rows of an output branch stretch, so their outputs line up on the right
        const stretch = avail !== undefined && endsWithOutput(r);
        if (cols) {
          // parts in columns: the same width for the same place in every row
          const items = rowItems(r);
          const rowW = cols.reduce((a, b) => a + b, 0);
          const extra = stretch ? inner - rowW : 0;
          let k = items.length;
          while (k > 0 && isOutput(items[k - 1]!)) k--;
          let cx = left + GAP;
          out += wire(left, cx, pin, yy);
          let p = pin;
          items.forEach((it, i) => {
            if (i === k && extra > 0) {
              out += wire(cx, cx + extra, p, yy);
              cx += extra;
            }
            out += draw(it, cx, rowTop, cols[i]);
            cx += cols[i]!;
            p = outOf(it);
          });
          out += wire(cx, left + full, rowOut, yy);
        } else {
          out += wire(left, left + GAP, pin, yy) + draw(r, left + GAP, rowTop, stretch ? inner : undefined) + wire(left + GAP + (stretch ? inner : s.w), left + full, rowOut, yy);
        }
        rowTop += s.h;
      }
      // the left vertical when power reaches the branch; the right one down to the last row that passes
      const lastPass = passes.lastIndexOf(true);
      const right = left + full;
      let v = `<path class="ld-w${pin ? " ld-p" : ""}" d="M${n(left)} ${n(y)}V${n(last)}"/>`;
      if (lastPass > 0) v += `<path class="ld-w ld-p" d="M${n(right)} ${n(y)}V${n(ys[lastPass]!)}"/>`;
      if (lastPass < ys.length - 1) v += `<path class="ld-w" d="M${n(right)} ${n(ys[Math.max(0, lastPass)]!)}V${n(last)}"/>`;
      return out + v;
    }
  }
}

function boxAt(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>, left: number, top: number, link?: SourceText, span?: { line: number; col: number }, test = false): string {
  const { w, bh } = boxSize(b);
  const { title, lines } = boxLines(b);
  const y = top + TOP;
  const bt = y - 12;
  const where = link && link.span.line ? at(link) : span && span.line ? ` data-line="${span.line}" data-col="${span.col}"` : "";
  const c = counterBox(b);
  let inside: string;
  if (c) {
    // timers and counters as Studio online: PRE, ACC (live) and the bits at the right, lit when on
    const acc = live ? liveValue?.(`${c.tag}.ACC`) : undefined;
    inside =
      `<text class="ld-barg" x="${n(left + 6)}" y="${n(bt + 27)}">PRE <tspan class="ld-val">${esc(c.pre)}${c.unit}</tspan></text>` +
      `<text class="ld-barg" x="${n(left + 6)}" y="${n(bt + 40)}">ACC <tspan class="ld-val ld-acc">${live ? fmtV(acc) : "—"}${live ? c.unit : ""}</tspan></text>` +
      c.bits.map((bit, k) => `<text class="ld-bit${live && liveValue?.(`${c.tag}.${bit}`) === true ? " ld-biton" : ""}" x="${n(left + w - 5)}" y="${n(bt + 25 + k * 11)}" text-anchor="end">${bit}</text>`).join("");
  } else inside = lines.map((l, i) => `<text class="ld-barg" x="${n(left + w / 2)}" y="${n(bt + 27 + i * 13)}" text-anchor="middle">${esc(l)}</text>`).join("");
  // a comparison: its tag's value above the box; a box that writes a tag (MOV, ADD, CPT…): its value
  const shown = b.k === "cmp" ? (/^[A-Za-z_]/.test(b.a.text) ? b.a.text : undefined) : b.k === "box" ? writtenTag(b) : undefined;
  const cmpVal = shown && live && liveValue ? liveValue(shown) : undefined;
  return (
    `<g class="ld-part ld-box${onCls(b, test)}"${where}>` +
    `<rect class="ld-boxr" x="${n(left)}" y="${n(bt)}" width="${n(w)}" height="${n(bh)}" rx="2"/>` +
    `<text class="ld-bname" x="${n(left + w / 2)}" y="${n(bt + 13)}" text-anchor="middle">${esc(title)}</text>` +
    inside +
    (cmpVal !== undefined ? `<text class="ld-cval" x="${n(left + w / 2)}" y="${n(bt - 4)}" text-anchor="middle">${esc(shown ?? "")} = ${fmtV(cmpVal)}</text>` : "") +
    `</g>`
  );
}

/** A whole ladder routine: its rungs, each rung's last line up to `endLine` (the routine's last line). */
export function ladderRoutineSvg(rungs: readonly RungNode[], endLine: number, options: LadderSvgOptions = {}): string {
  const last = rungs.map((_, i) => (rungs[i + 1] ? rungTop(rungs[i + 1]!) : endLine + 1) - 1);
  return renderLadderSvg(rungs, last, options);
}

/** The rung's tree: written in bars, or Studio's text read back; undefined when unreadable. */
export function rungTree(r: RungNode): LNode | undefined {
  return r.body ?? (r.neutral ? parseNeutral(r.neutral.text) : undefined);
}

/** The whole ladder routine as SVG. `lines` gives each rung's last source line (for the cursor). */
export function renderLadderSvg(rungs: readonly RungNode[], lastLines: readonly number[], options: LadderSvgOptions = {}): string {
  const look = options.look ?? "textbook";
  const trees = rungs.map(rungTree);
  const width = Math.max(420, ...trees.map((t) => (t ? size(t).w : 300))) + 110;
  const L = 44;
  const R = width - 22;
  let y = 14;
  const body: string[] = [];
  rungs.forEach((r, i) => {
    const t = trees[i];
    const st = options.sim?.rungs[i];
    if (t && st) {
      live = new Map();
      [...partsOf(t)].forEach((p, k) => live!.set(p, st[k] ?? { power: false }));
      liveInput = options.sim!.isInput;
      liveWires = !!options.sim!.ran && options.sim!.power !== false;
      liveValue = options.sim!.value;
    } else {
      live = undefined;
      liveWires = false;
    }
    const top = y;
    let parts = "";
    if (r.comment) {
      const lines = r.comment.split("\n");
      lines.forEach((l, k) => {
        parts += `<text class="ld-cmt" x="${L + 10}" y="${n(y + 13 + k * 16)}">${esc(l)}</text>`;
      });
      y += 20 + (lines.length - 1) * 16;
    }
    const rowTop = y;
    const wy = rowTop + TOP;
    parts += `<text class="ld-num" x="${L - 10}" y="${n(wy + 4)}" text-anchor="end">${i}</text>`;
    if (t) {
      const s = size(t);
      // outputs against the right rail (10 px from it), as in Studio
      const avail = R - 10 - (L + 10);
      parts += wireAt(L, L + 10, wy, liveWires) + draw(t, L + 10, rowTop, avail) + wireAt(L + 10 + Math.max(s.w, avail), R, wy, outOf(t));
      y = rowTop + s.h;
    } else {
      const text = r.neutral?.text ?? "";
      parts += `<text class="ld-raw" x="${L + 12}" y="${n(wy + 4)}"${at(r.neutral)}>${esc(text)}</text>`;
      y = rowTop + ROW;
    }
    y += 6;
    const from = rungTop(r);
    const to = lastLines[i] ?? from;
    body.push(
      `<g class="qsfc-rung" data-rung="${i}" data-from="${from}" data-to="${to}">` +
        `<rect class="ld-band" x="4" y="${n(top - 4)}" width="${n(width - 8)}" height="${n(y - top + 2)}" rx="6" data-line="${from}" data-col="1"/>` +
        parts +
        `</g>`,
    );
    body.push(`<path class="ld-sep" d="M${L} ${n(y)}H${R}"/>`);
    y += 8;
  });
  live = undefined;
  liveWires = false;
  const railLit = !!options.sim?.ran;
  if (!rungs.length) {
    body.push(`<text class="ld-cmt" x="${L + 12}" y="${n(y + 34)}">No rung yet: write \`rung start_btn  ( motor )\`</text>`);
    y += 60;
  }
  const h = y + 8;
  const style = [
    ...themeRules(look),
    `.qsfc-ladder .qsfc-bg{fill:var(--qsfc-bg)}`,
    `.qsfc-ladder text{font-family:${SVG_MONO};font-size:11.5px;fill:var(--qsfc-code)}`,
    `.qsfc-ladder .ld-rail{stroke:var(--qsfc-line);stroke-width:3}`,
    `.qsfc-ladder .ld-w{fill:none;stroke:var(--qsfc-line);stroke-width:1.5}`,
    `.qsfc-ladder .ld-sym{fill:none;stroke:var(--qsfc-line);stroke-width:2}`,
    `.qsfc-ladder .ld-q{font-family:${SVG_SANS};font-size:11px;font-weight:700}`,
    `.qsfc-ladder .ld-out{font-weight:700}`,
    `.qsfc-ladder .ld-boxr{fill:var(--qsfc-box-fill);stroke:var(--qsfc-box-stroke);stroke-width:1.3}`,
    `.qsfc-ladder .ld-bname{font-family:${SVG_SANS};font-size:11px;font-weight:700;fill:var(--qsfc-name)}`,
    `.qsfc-ladder .ld-barg{font-size:11px}`,
    `.qsfc-ladder .ld-num{font-family:${SVG_SANS};font-size:11px;font-weight:600;fill:var(--qsfc-caption)}`,
    `.qsfc-ladder .ld-cmt{font-family:${SVG_SANS};font-size:12px;font-style:italic;fill:var(--qsfc-label)}`,
    `.qsfc-ladder .ld-raw{fill:var(--qsfc-caption)}`,
    `.qsfc-ladder .ld-sep{stroke:var(--qsfc-box-stroke);stroke-opacity:.15}`,
    `.qsfc-ladder .ld-band{fill:transparent}`,
    `.qsfc-ladder .ld-hit{fill:transparent}`,
    `.qsfc-ladder .ld-part,.qsfc-ladder .ld-band{cursor:pointer}`,
    `.qsfc-ladder .ld-part:hover .ld-sym,.qsfc-ladder .ld-part:hover .ld-boxr{stroke:#1d5fd1}`,
    // simulation (Phase 5c): green = closed contact / energized output
    `.qsfc-ladder{--ld-on:#15803d;--ld-on-fill:#dcfce7;--ld-off:#b42318;--ld-val:#0a6f7a}`,
    `@media (prefers-color-scheme: dark){.qsfc-ladder:not(.qsfc-light *){--ld-on:#4ade80;--ld-on-fill:#123a22;--ld-off:#ff7b72;--ld-val:#56d4dd}}`,
    `.qsfc-dark .qsfc-ladder{--ld-on:#4ade80;--ld-on-fill:#123a22;--ld-off:#ff7b72;--ld-val:#56d4dd}`,
    // Phase 5f (W1): wires and the left rail lit where power flows, ✕ where it stops, values
    `.qsfc-ladder .ld-w.ld-p{stroke:var(--ld-on);stroke-width:3}`,
    `.qsfc-ladder .ld-rail.ld-p{stroke:var(--ld-on);stroke-width:4}`,
    `.qsfc-ladder .ld-x{font-family:${SVG_SANS};font-size:13px;font-weight:700;fill:var(--ld-off)}`,
    `.qsfc-ladder .ld-val{fill:var(--ld-val)}`,
    `.qsfc-ladder .ld-acc{font-weight:700}`,
    `.qsfc-ladder .ld-cval{font-size:10.5px;fill:var(--ld-val)}`,
    `.qsfc-ladder .ld-bit{font-family:${SVG_SANS};font-size:9.5px;font-weight:600;fill:var(--qsfc-caption);opacity:.55}`,
    `.qsfc-ladder .ld-bit.ld-biton{fill:var(--ld-on);opacity:1;font-weight:800}`,
    `.qsfc-ladder .ld-badge{font-family:${SVG_SANS};font-size:9.5px;font-weight:800}`,
    `.qsfc-ladder .ld-on .ld-sym{stroke:var(--ld-on);stroke-width:2.6}`,
    `.qsfc-ladder .ld-on .ld-tag,.qsfc-ladder .ld-on .ld-q{fill:var(--ld-on);font-weight:700}`,
    `.qsfc-ladder .ld-on .ld-boxr{stroke:var(--ld-on);fill:var(--ld-on-fill);stroke-width:2}`,
    `.qsfc-ladder .ld-on .ld-hit{fill:var(--ld-on);fill-opacity:.1}`,
    `.qsfc-ladder [data-input]{cursor:pointer}`,
    `.qsfc-ladder [data-input]:hover .ld-hit{fill:#1d5fd1;fill-opacity:.12}`,
    `.qsfc-ladder .qsfc-rung.qsfc-cursor .ld-band{fill:#1d5fd1;fill-opacity:.07;stroke:#1d5fd1;stroke-opacity:.35}`,
  ].join("\n");
  const name = options.name ? ` aria-label="Ladder diagram of ${esc(options.name)}"` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="qsfc-look-${look} qsfc-ladder" viewBox="0 0 ${n(width)} ${n(h)}" width="${n(width)}" height="${n(h)}" role="img"${name}>` +
    `<style>${style}</style>` +
    `<rect class="qsfc-bg" x="0" y="0" width="${n(width)}" height="${n(h)}"/>` +
    `<path class="ld-rail${railLit ? " ld-p" : ""}" d="M${L} 8V${n(h - 8)}"/><path class="ld-rail" d="M${R} 8V${n(h - 8)}"/>` +
    body.join("") +
    `</svg>`
  );
}

/** A wire from a to b at height y, lit when power flows through it. */
function wireAt(a: number, b: number, y: number, on: boolean): string {
  return b > a ? `<path class="ld-w${on ? " ld-p" : ""}" d="M${n(a)} ${n(y)}H${n(b)}"/>` : "";
}

/** A NOT contact's badge while simulating: its tag's own value, 0 or 1 (the contact shows what it does). */
function notBadge(x: LNode, mid: number, y: number): string {
  const st = live?.get(x);
  if (!st || x.k !== "nc") return "";
  const v = st.closed ? 0 : 1;
  const bx = mid + monoWidth(x.tag.text, 11.5) / 2 + 3;
  return (
    `<rect x="${n(bx)}" y="${n(y - 26)}" width="11" height="12" rx="3" fill="${v ? "var(--ld-on-fill)" : "var(--ld-off)"}" fill-opacity="${v ? 1 : 0.2}"/>` +
    `<text class="ld-badge" x="${n(bx + 5.5)}" y="${n(y - 17)}" text-anchor="middle" fill="${v ? "var(--ld-on)" : "var(--ld-off)"}">${v}</text>`
  );
}

/** The tag a box writes: `[x := …]`'s target, MOV's destination, ADD / SUB / MUL / DIV's third argument, CPT's first. */
function writtenTag(b: Extract<LNode, { k: "box" }>): string | undefined {
  if (b.assign) return b.assign.target.text;
  const a = b.args.map((x) => x.text);
  const t = b.name === "MOV" ? a[1] : ["ADD", "SUB", "MUL", "DIV"].includes(b.name) ? a[2] : b.name === "CPT" ? a[0] : undefined;
  return t && /^[A-Za-z_]/.test(t) ? t : undefined;
}
