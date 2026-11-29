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
  sim?: { rungs: ReadonlyArray<ReadonlyArray<{ closed?: boolean; power: boolean }> | undefined>; isInput: (tag: string) => boolean };
}

/** The live state while drawing one rung (simulation), by part. */
let live: Map<LNode, { closed?: boolean; power: boolean }> | undefined;
let liveInput: ((tag: string) => boolean) | undefined;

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
function boxLines(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>): { title: string; lines: string[] } {
  if (b.k === "cmp") return { title: b.op, lines: [b.a.text, b.b.text] };
  if (b.k === "rising") return { title: "ONS", lines: [b.storage] };
  if (b.assign) return { title: b.name, lines: [`${b.assign.target.text} :=`, b.assign.expr.text.trim()] };
  if (b.name === "JSR") return { title: "JSR", lines: [b.args[0]?.text ?? ""] };
  return { title: b.name, lines: b.args.map((a) => a.text) };
}

function boxSize(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>): { w: number; bh: number } {
  const { title, lines } = boxLines(b);
  const w = Math.max(64, monoWidth(title, 11) + 20, ...lines.map((l) => monoWidth(l, 11) + 16));
  return { w, bh: 18 + 13 * Math.max(1, lines.length) };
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
    return `<path class="ld-w" d="M${n(left)} ${n(yy)}H${n(left + pad)}"/>` + draw(x, left + pad, top) + `<path class="ld-w" d="M${n(left + pad + natural)} ${n(yy)}H${n(left + avail)}"/>`;
  }
  const w = leaf && avail !== undefined ? Math.max(natural, avail) : natural;
  const y = top + TOP;
  const wire = (a: number, b: number, yy = y) => (b > a ? `<path class="ld-w" d="M${n(a)} ${n(yy)}H${n(b)}"/>` : "");
  const mid = left + w / 2;
  switch (x.k) {
    case "no":
    case "nc": {
      const a = mid - 8;
      const b = mid + 8;
      return (
        `<g class="ld-part ld-contact${onCls(x, true)}"${at(x.tag)}${inputAttr(x.tag)}>` +
        `<rect class="ld-hit" x="${n(left)}" y="${n(top + 4)}" width="${n(w)}" height="${n(TOP + 12)}"/>` +
        wire(left, a) + wire(b, left + w) +
        `<path class="ld-sym" d="M${n(a)} ${n(y - 10)}V${n(y + 10)}M${n(b)} ${n(y - 10)}V${n(y + 10)}"/>` +
        (x.k === "nc" ? `<path class="ld-sym" d="M${n(a - 3)} ${n(y + 11)}L${n(b + 3)} ${n(y - 11)}"/>` : "") +
        `<text class="ld-tag" x="${n(mid)}" y="${n(y - 16)}" text-anchor="middle">${esc(x.tag.text)}</text></g>`
      );
    }
    case "coil": {
      const a = mid - 11;
      const b = mid + 11;
      return (
        `<g class="ld-part ld-coil${onCls(x, false)}"${at(x.tag)}>` +
        `<rect class="ld-hit" x="${n(left)}" y="${n(top + 4)}" width="${n(w)}" height="${n(TOP + 12)}"/>` +
        wire(left, a) + wire(b, left + w) +
        `<path class="ld-sym" d="M${n(a + 5)} ${n(y - 11)}Q${n(a - 3)} ${n(y)} ${n(a + 5)} ${n(y + 11)}M${n(b - 5)} ${n(y - 11)}Q${n(b + 3)} ${n(y)} ${n(b - 5)} ${n(y + 11)}"/>` +
        (x.q !== "E" ? `<text class="ld-q" x="${n(mid)}" y="${n(y + 4)}" text-anchor="middle">${x.q}</text>` : "") +
        `<text class="ld-tag ld-out" x="${n(mid)}" y="${n(y - 16)}" text-anchor="middle">${esc(x.tag.text)}</text></g>`
      );
    }
    case "rising": {
      const cw = Math.max(64, label(x.tag.text));
      const contact: LNode = { k: "no", tag: x.tag };
      // the contact before the ONS shows the tag's state; the ONS box, its pulse
      if (live) live.set(contact, { closed: live.get(x)?.closed ?? false, power: false });
      return draw(contact, left, top) + wire(left + cw, left + cw + 8) + boxAt(x, left + cw + 8, top, x.tag);
    }
    case "cmp":
      return wire(left, left + 8) + boxAt(x, left + 8, top, x.text, undefined, true) + wire(left + w - 8, left + w);
    case "box":
      return wire(left, left + 8) + boxAt(x, left + 8, top, x.assign?.target ?? x.args[0], x.span) + wire(left + w - 8, left + w);
    case "ser": {
      const full = Math.max(w, avail ?? w);
      if (!x.items.length) return wire(left, left + full);
      const extra = full - w;
      // the trailing outputs move right by `extra`; an output branch takes it (its rows line up)
      let k = x.items.length;
      while (k > 0 && outputSide(x.items[k - 1]!)) k--;
      let out = "";
      let cx = left;
      x.items.forEach((it, i) => {
        const iw = size(it).w;
        if (i === k && extra > 0 && it.k !== "par") {
          out += wire(cx, cx + extra);
          cx += extra;
        }
        if (i === k && extra > 0 && it.k === "par") {
          out += draw(it, cx, top, iw + extra);
          cx += iw + extra;
          return;
        }
        out += draw(it, cx, top);
        cx += iw;
      });
      if (k === x.items.length && extra > 0) out += wire(cx, cx + extra);
      return out;
    }
    case "par": {
      const full = Math.max(w, avail ?? w);
      const cols = columns(x);
      let out = "";
      let rowTop = top;
      let last = y;
      for (const r of x.rows) {
        const s = size(r);
        const yy = rowTop + TOP;
        last = yy;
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
          out += wire(left, cx, yy);
          items.forEach((it, i) => {
            if (i === k && extra > 0) {
              out += wire(cx, cx + extra, yy);
              cx += extra;
            }
            out += draw(it, cx, rowTop, cols[i]);
            cx += cols[i]!;
          });
          out += wire(cx, left + full, yy);
        } else {
          out += wire(left, left + GAP, yy) + draw(r, left + GAP, rowTop, stretch ? inner : undefined) + wire(left + GAP + (stretch ? inner : s.w), left + full, yy);
        }
        rowTop += s.h;
      }
      return out + `<path class="ld-w" d="M${n(left)} ${n(y)}V${n(last)}M${n(left + full)} ${n(y)}V${n(last)}"/>`;
    }
  }
}

function boxAt(b: Extract<LNode, { k: "box" | "cmp" | "rising" }>, left: number, top: number, link?: SourceText, span?: { line: number; col: number }, test = false): string {
  const { w, bh } = boxSize(b);
  const { title, lines } = boxLines(b);
  const y = top + TOP;
  const bt = y - 12;
  const where = link && link.span.line ? at(link) : span && span.line ? ` data-line="${span.line}" data-col="${span.col}"` : "";
  return (
    `<g class="ld-part ld-box${onCls(b, test)}"${where}>` +
    `<rect class="ld-boxr" x="${n(left)}" y="${n(bt)}" width="${n(w)}" height="${n(bh)}" rx="2"/>` +
    `<text class="ld-bname" x="${n(left + w / 2)}" y="${n(bt + 13)}" text-anchor="middle">${esc(title)}</text>` +
    lines.map((l, i) => `<text class="ld-barg" x="${n(left + w / 2)}" y="${n(bt + 27 + i * 13)}" text-anchor="middle">${esc(l)}</text>`).join("") +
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
    } else live = undefined;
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
      parts += `<path class="ld-w" d="M${L} ${n(wy)}H${L + 10}"/>` + draw(t, L + 10, rowTop, avail) + `<path class="ld-w" d="M${n(L + 10 + Math.max(s.w, avail))} ${n(wy)}H${R}"/>`;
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
    `.qsfc-ladder{--ld-on:#15803d;--ld-on-fill:#dcfce7}`,
    `@media (prefers-color-scheme: dark){.qsfc-ladder:not(.qsfc-light *){--ld-on:#4ade80;--ld-on-fill:#123a22}}`,
    `.qsfc-dark .qsfc-ladder{--ld-on:#4ade80;--ld-on-fill:#123a22}`,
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
    `<path class="ld-rail" d="M${L} 8V${n(h - 8)}M${R} 8V${n(h - 8)}"/>` +
    body.join("") +
    `</svg>`
  );
}
