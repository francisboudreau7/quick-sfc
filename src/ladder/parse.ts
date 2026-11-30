/**
 * Rungs in the bar syntax (SPEC §4.6, mockup docs/mockups/ladder/c.html, variant C2):
 *
 *   rung | start_btn |  NOT stop_btn  ( motor )  "Seal-in"
 *        | motor     |
 *
 * Left to right is in series; a `|` starts a row of a branch, the rows of one branch start on the
 * same column, one under the other; a closing `|` (on the same column in every row) ends a branch
 * that something follows. Lines under a rung that aren't branch rows belong to a nested branch
 * (their first `|` is further right). `AND`, `OR`, `NOT` and parentheses work as in conditions.
 */
import { key, type SourceText } from "../model/ast.js";
import { error, warning, type Diagnostic, type Span } from "../model/diagnostics.js";
import { mask, parseDuration } from "../parse/text.js";
import {
  ARITY,
  COUNTER_BOXES,
  TIMER_BOXES,
  endsWithOutput,
  isOutput,
  parts,
  COMPARE_OP,
  type CompareOp,
  type LBox,
  type LNode,
  type LParallel,
  type LSeries,
  type RungNode,
} from "./model.js";

export interface RawLine {
  line: number;
  raw: string;
}

const COMPARE = COMPARE_OP;
const NEGATE: Record<CompareOp, CompareOp> = { GEQ: "LES", LES: "GEQ", GRT: "LEQ", LEQ: "GRT", EQU: "NEQ", NEQ: "EQU" };
const COIL_HEAD = /^\s*(?:(L|U|set|reset)\s+)?/i;

/**
 * End of a tag operand starting at `c` (before `to`), or -1 when there is none: a name, then
 * any number of `.member` / `.5` (a bit), `.[expr]` (an indirect bit), `[expr]` (a subscript,
 * written right after the name: `Arr[i + 1]`, `Grid[1,2]`), `:segment` (an I/O address:
 * `Local:1:I.Data.0`). Studio's operand forms, as in its rung text.
 */
export function operandEnd(s: string, c: number, to = s.length): number {
  const m = /^[A-Za-z_]\w*/.exec(s.slice(c, to));
  if (!m) return -1;
  let i = c + m[0].length;
  const word = (ch: string | undefined): boolean => ch !== undefined && /\w/.test(ch);
  const closing = (j: number): number => {
    let d = 0;
    for (let x = j; x < to; x++) {
      if (s[x] === "[") d++;
      else if (s[x] === "]" && --d === 0) return x + 1;
    }
    return -1;
  };
  for (;;) {
    if ((s[i] === "." || s[i] === ":") && i + 1 < to && word(s[i + 1])) {
      i++;
      while (i < to && word(s[i])) i++;
    } else if (s[i] === "." && s[i + 1] === "[") {
      const e = closing(i + 1);
      if (e < 0) break;
      i = e;
    } else if (s[i] === "[" && i < to) {
      const e = closing(i);
      if (e < 0) break;
      i = e;
    } else break;
  }
  return i;
}

/** `( x )`, `(L x)`, `(set x)`…: the coil's kind word and tag, or undefined when it isn't one. */
function coilParts(inner: string): { word?: string; name: string } | undefined {
  const h = COIL_HEAD.exec(inner)!;
  const rest = inner.slice(h[0].length).trimEnd();
  const end = operandEnd(rest, 0);
  if (end <= 0 || end !== rest.length) return undefined;
  return h[1] ? { word: h[1], name: rest } : { name: rest };
}

/** A `//` line's text: after `//` and one space, trailing spaces removed. */
const COMMENT_LINE = /^\s*\/\/ ?(.*)$/;

/**
 * A ladder routine's body lines → rungs. Blank and `//` lines separate rungs; the `//` lines
 * directly above a rung (no blank line between) are its comment.
 */
export function parseLadder(lines: readonly RawLine[], diags: Diagnostic[]): RungNode[] {
  const groups: Array<{ lines: RawLine[]; above: RawLine[] }> = [];
  let open: RawLine[] | undefined;
  let above: RawLine[] = [];
  for (const l of lines) {
    const code = mask(l.raw).masked;
    const t = code.trim();
    if (t === "") {
      open = undefined;
      if (COMMENT_LINE.test(l.raw)) above.push(l);
      else above = [];
      continue;
    }
    if (/^rung\b/i.test(t)) {
      open = [l];
      groups.push({ lines: open, above });
      above = [];
      continue;
    }
    above = [];
    if (open && /^\s/.test(l.raw)) open.push(l);
    else {
      const indent = l.raw.length - l.raw.trimStart().length;
      diags.push(
        error("E800", { line: l.line, col: indent + 1, endLine: l.line, endCol: l.raw.trimEnd().length + 1 },
          open === undefined && groups.length ? "this line isn't part of a rung: a blank line ended the rung above" : "a ladder routine is made of `rung` lines",
          "start each rung with `rung`; the rows of a branch go on the lines under it, starting with `|`"),
      );
    }
  }
  const rungs = groups.map((g) => {
    const rung = new RungParser(g.lines, diags).parse();
    if (g.above.length) {
      const text = g.above.map((l) => COMMENT_LINE.exec(l.raw)![1]!.trimEnd());
      rung.comment = rung.comment === undefined ? text.join("\n") : [...text, rung.comment].join("\n");
      rung.commentLine = g.above[0]!.line;
    }
    return rung;
  });
  doubleCoils(rungs, diags);
  shortedBranches(rungs, diags);
  return rungs;
}

/** W801: a condition branch with an empty row is a short: it always passes the power. */
function shortedBranches(rungs: RungNode[], diags: Diagnostic[]): void {
  const isEmpty = (row: LNode): boolean => row.k === "ser" && row.items.length === 0;
  const label = (n: LNode): string[] =>
    n.k === "no" ? [n.tag.text] : n.k === "nc" ? [`NOT ${n.tag.text}`] : n.k === "cmp" ? [n.text.text] : n.k === "rising" ? [`rising ${n.tag.text}`] : n.k === "box" ? [n.name] : [];
  rungs.forEach((r, i) => {
    if (!r.body) return;
    for (const p of parts(r.body)) {
      if (p.k !== "par" || !p.rows.some(isEmpty) || [...parts(p)].some(isOutput)) continue;
      const bypassed = p.rows.filter((row) => !isEmpty(row)).flatMap((row) => [...parts(row)].flatMap(label));
      const what = bypassed.length ? `${bypassed.map((b) => `\`${b}\``).join(", ")} ${bypassed.length === 1 ? "has" : "have"} no effect` : "the branch does nothing";
      diags.push(
        warning("W801", r.span, `rung ${i}: a branch has an empty row, a short: power always goes through it, so ${what}`,
          "remove the empty row, or put a condition on it"),
      );
    }
  });
}

/** W800: a coil written in two rungs: the last rung wins each scan. */
function doubleCoils(rungs: RungNode[], diags: Diagnostic[]): void {
  const seen = new Map<string, number>();
  rungs.forEach((r, i) => {
    if (!r.body) return;
    for (const p of parts(r.body)) {
      if (p.k !== "coil" || p.q !== "E") continue;
      const k = key(p.tag.text);
      const first = seen.get(k);
      if (first === undefined) seen.set(k, i);
      else if (first !== i) {
        diags.push(
          warning("W800", p.tag.span, `\`${p.tag.text}\` is driven by rung ${first} and rung ${i} ( ) coils: each scan, the last rung wins`,
            "drive it from one rung (a branch for the other condition), or latch it with `(L x)` / `(U x)`"),
        );
      }
    }
  });
}

type Tok =
  | { t: "bar"; c: number }
  | { t: "group"; from: number; to: number; c: number }
  | { t: "coil"; q: "E" | "L" | "U"; name: string; nameCol: number; c: number; end: number }
  | { t: "box"; from: number; to: number; c: number }
  | { t: "op"; v: string; c: number }
  | { t: "word"; v: string; c: number }
  | { t: "num"; v: string; c: number }
  | { t: "kw"; v: "AND" | "OR" | "NOT" | "RISING"; c: number };

class RungParser {
  private readonly rows: string[];
  private readonly lines: number[];
  private readonly used: boolean[];

  constructor(
    group: RawLine[],
    private readonly diags: Diagnostic[],
  ) {
    // comments blanked, strings kept (the rung comment)
    this.rows = group.map((l) => {
      const { comment } = mask(l.raw);
      return (comment < 0 ? l.raw : l.raw.slice(0, comment)).replace(/\t/g, " ").trimEnd();
    });
    this.lines = group.map((l) => l.line);
    this.used = group.map(() => false);
    this.api.diags = this.diags;
  }

  private span(r: number, c1: number, c2: number): Span {
    return { line: this.lines[r]!, col: c1 + 1, endLine: this.lines[r]!, endCol: c2 + 1 };
  }
  private src(r: number, c1: number, c2: number): SourceText {
    return { text: this.rows[r]!.slice(c1, c2), span: this.span(r, c1, c2) };
  }
  private at(r: number, c: number): string {
    return this.rows[r]?.[c] ?? " ";
  }
  private err(code: string, span: Span, msg: string, hint?: string, fix?: Diagnostic["fix"]): void {
    this.diags.push(fix ? { ...error(code, span, msg, hint), fix } : error(code, span, msg, hint));
  }

  parse(): RungNode {
    const row0 = this.rows[0]!;
    const start = row0.search(/\S/);
    const span = this.span(0, start, row0.length);
    const node: RungNode = { span };
    this.used[0] = true;
    // the rung comment: a string at the end of the rung line
    const m = /"((?:[^"\\]|\\.)*)"\s*$/.exec(row0);
    let end = row0.length;
    if (m) {
      node.comment = m[1]!.replace(/\\(.)/g, "$1");
      end = m.index;
      this.rows[0] = row0.slice(0, end).trimEnd();
    }
    const from = start + 4;
    const rest = this.rows[0]!.slice(from).trim();
    // Studio's own text: `rung XIC(a) OTE(b);`
    if (rest.endsWith(";")) {
      const c = this.rows[0]!.indexOf(rest, from);
      node.neutral = this.src(0, c, c + rest.length);
      for (let r = 1; r < this.rows.length; r++) {
        this.err("E801", this.span(r, this.rows[r]!.search(/\S/), this.rows[r]!.length), "a rung written in Studio's text (ending with `;`) is one line");
      }
      return node;
    }
    const before = this.diags.length;
    const items: LNode[] = [];
    const n = this.rows.length;
    const first = this.series(0, from, this.rows[0]!.length, n);
    items.push(...first.items);
    // an output branch that starts on the next line (`rung auto` / `  | ( pump )` / `  | ( lamp )`)
    let k = this.used.indexOf(false);
    if (k > 0 && this.rows[k]!.trimStart().startsWith("|")) {
      const b = this.branch(k, this.rows[k]!.indexOf("|"), n);
      items.push(b.node);
      if (b.close !== undefined) this.after(b, k);
    }
    for (let r = 1; r < this.rows.length; r++) {
      if (this.used[r]) continue;
      const c = this.rows[r]!.search(/\S/);
      this.err("E801", this.span(r, c, this.rows[r]!.length), "this line isn't part of a branch",
        "the rows of a branch start with `|`, on the column of the branch's first `|`");
    }
    const body: LSeries = { k: "ser", items: flatten(items) };
    if (this.diags.length > before) return node;
    if (!body.items.length) this.err("E807", span, "empty rung: write its conditions, then its outputs", "e.g. `rung start_btn  ( motor )`");
    else if (!endsWithOutput(body)) {
      this.err("E807", span, "a rung ends with an output: a coil `( x )` or a box like `[TON t1 2s]`",
        "every row of a branch at the end of a rung ends with an output too");
    } else node.body = body;
    return node;
  }

  /** Text after a branch's closing bar on its other rows is an error (it goes on the first row). */
  private after(b: { rows: number[]; close?: number }, r0: number): void {
    for (const r of b.rows) {
      if (r === r0 || b.close === undefined) continue;
      const tail = this.rows[r]!.slice(b.close + 1);
      const c = tail.search(/\S/);
      // a branch beside this one, on the same lines (`| a | | x |`): it starts on r0 at or left
      // of this bar (the bar is its row, or a row of a branch nested in one of its rows)
      const pos = b.close + 1 + c;
      const beside = c >= 0 && tail[c] === "|" && this.rows[r0]!.slice(b.close + 1, pos + 1).includes("|");
      if (c >= 0 && !beside) {
        this.err("E803", this.span(r, b.close + 1 + c, this.rows[r]!.length), "what follows a branch goes on its first row",
          "after the closing `|`, only the first row of the branch goes on");
      }
    }
  }

  // ---- branches ---------------------------------------------------------------------------

  /**
   * The branch whose first `|` is at (r0, c0), its rows before line `limit` (the next row of the
   * branch it sits in): rows with `|` on column c0; lines with a space there belong to a branch
   * nested in a row. Returns its closing column if it has one.
   */
  private branch(r0: number, c0: number, limit: number): { node: LParallel; close?: number; rows: number[] } {
    const rows = [r0];
    const sub: number[] = [];
    /** Lines of a nested branch that repeat this branch's bar (it passes through them, as drawn). */
    const through = new Set<number>();
    for (let k = r0 + 1; k < limit; k++) {
      const ch = this.at(k, c0);
      if (ch === "|") {
        // `|    | c |`: only spaces, then a bar on the column of a bar above: a nested row
        const m = /^( +)\|/.exec(this.rows[k]!.slice(c0 + 1));
        const x = m ? c0 + 1 + m[1]!.length : -1;
        // (an empty row `|   |` has nothing after its second bar: it is a row of this branch)
        const nested = m && this.rows[k]!.slice(x + 1).trim() !== "";
        // ...unless it is a row of this branch that starts with its own nested branch, as
        // `| | n < 3 |` over `  | NOT e |`: one space before the bar, and the line under it is a
        // row of that new branch (written without this branch's bar)
        // (or of a branch nested deeper in it: `| | | a |` over `    | b |`)
        const next = k + 1 < limit ? this.rows[k + 1]! : "";
        const nx = next.slice(c0 + 1).search(/\S/) + c0 + 1;
        const ownBranch = m?.[1] === " " && this.at(k + 1, c0) === " " && nx >= x && next[nx] === "|";
        if (nested && !ownBranch && [...rows, ...sub].some((r) => this.at(r, x) === "|")) {
          sub.push(k);
          through.add(k);
        } else rows.push(k);
      } else if (ch === " " && this.rows[k]!.length > c0) sub.push(k);
      else break;
    }
    // A branch nested in a row, with an empty row, drawn with the outer bars passing through
    // (`| a  | b |  |` over `|    |   |  |`): read as a nested line above, it is this branch's
    // empty row when it is spaces, then a bar on this branch's closing column, then only bars.
    // The closing column: where the other rows close, or (one row so far) the first row's next bar.
    const closeOf = (rs: number[]): number | undefined => {
      const line = this.rows[r0]!;
      for (let x = c0 + 1; x < line.length; x++) {
        if (line[x] !== "|") continue;
        if (rs.length < 2) return x;
        if (rs.every((k) => this.at(k, x) === "|") && !sub.some((k) => !through.has(k) && this.at(k, x) === "|")) return x;
      }
      return undefined;
    };
    const closeCol = closeOf(rows);
    for (const k of [...through]) {
      const m = /^( +)\|[ |]*$/.exec(this.rows[k]!.slice(c0 + 1));
      if (!m || c0 + 1 + m[1]!.length !== closeCol) continue;
      rows.push(k);
      sub.splice(sub.indexOf(k), 1);
      through.delete(k);
    }
    rows.sort((a, b) => a - b);
    const plainSub = sub.filter((k) => !through.has(k));
    if (rows.length < 2) {
      this.err("E802", this.span(r0, c0, c0 + 1), "a branch needs at least two rows",
        "put the next row on the line below, its `|` under this one");
    }
    // closing bar: a column where every row has `|` (and no line of a nested branch does)
    let close: number | undefined;
    const first = this.rows[r0]!;
    for (let x = c0 + 1; x < first.length && rows.length > 1; x++) {
      if (first[x] !== "|") continue;
      if (rows.every((k) => this.at(k, x) === "|") && !plainSub.some((k) => this.at(k, x) === "|")) {
        close = x;
        break;
      }
    }
    if (close === undefined && rows.length > 1) {
      // bars that line up on some rows only: say so rather than reading a nested branch
      for (let x = c0 + 1; x < first.length; x++) {
        if (first[x] !== "|") continue;
        const n = rows.filter((k) => this.at(k, x) === "|").length;
        if (n > 1 && !plainSub.some((k) => this.at(k, x) === "|")) {
          this.err("E802", this.span(r0, c0, x + 1), "the closing `|` of this branch is not on the same column in every row",
            "line the closing bars up (the quick fix Line up does it)");
          break;
        }
      }
    }
    const nodes: LNode[] = [];
    rows.forEach((k, i) => {
      this.used[k] = true;
      nodes.push(this.series(k, c0 + 1, close ?? this.rows[k]!.length, rows[i + 1] ?? limit));
    });
    return { node: { k: "par", rows: nodes, form: "bars" }, close, rows };
  }

  // ---- a row segment: tokens and expressions ----------------------------------------------

  /** Parse row `r` from `from` to `to` (exclusive) as a series; its branches end before line `limit`. */
  private series(r: number, from: number, to: number, limit: number): LSeries {
    const p = new SegmentParser(this, r, from, to, limit);
    const n = p.parseAll();
    return n.k === "ser" ? n : { k: "ser", items: [n] };
  }

  /** For SegmentParser. */
  readonly api = {
    row: (r: number) => this.rows[r]!,
    span: (r: number, a: number, b: number) => this.span(r, a, b),
    src: (r: number, a: number, b: number) => this.src(r, a, b),
    err: (code: string, span: Span, msg: string, hint?: string, fix?: Diagnostic["fix"]) => this.err(code, span, msg, hint, fix),
    branch: (r: number, c: number, limit: number) => {
      const b = this.branch(r, c, limit);
      if (b.close !== undefined) this.after(b, r);
      return b;
    },
    diags: [] as Diagnostic[],
  };
}

class SegmentParser {
  private pos: number;
  private toks: Tok[] = [];
  private i = 0;

  constructor(
    private readonly rp: RungParser,
    private readonly r: number,
    from: number,
    private readonly to: number,
    private readonly limit: number,
    private readonly inGroup = false,
  ) {
    this.pos = from;
  }

  private get row(): string {
    return this.rp.api.row(this.r);
  }

  /** Next token, read lazily (a bar ends the reading: the branch takes over the row). */
  private peek(): Tok | undefined {
    if (this.i < this.toks.length) return this.toks[this.i];
    const t = this.lex();
    if (t) this.toks.push(t);
    return t;
  }
  private next(): Tok | undefined {
    const t = this.peek();
    if (t) this.i++;
    return t;
  }

  private lex(): Tok | undefined {
    const s = this.row;
    while (this.pos < this.to && s[this.pos] === " ") this.pos++;
    if (this.pos >= this.to) return undefined;
    const c = this.pos;
    const ch = s[c]!;
    if (ch === "|") {
      this.pos++;
      return { t: "bar", c };
    }
    if (ch === "(" || ch === "[") {
      const close = ch === "(" ? ")" : "]";
      let depth = 0;
      let e = -1;
      for (let x = c; x < this.to; x++) {
        if (s[x] === ch) depth++;
        else if (s[x] === close && --depth === 0) {
          e = x;
          break;
        }
      }
      if (e < 0) {
        this.rp.api.err("E804", this.rp.api.span(this.r, c, c + 1), `\`${ch}\` is never closed: add \`${close}\``);
        this.pos = this.to;
        return undefined;
      }
      this.pos = e + 1;
      if (ch === "[") return { t: "box", from: c + 1, to: e, c };
      const m = coilParts(s.slice(c + 1, e));
      if (m && !/^(AND|OR|NOT|rising)$/i.test(m.name)) {
        const w = (m.word ?? "").toLowerCase();
        const q = w === "l" || w === "set" ? "L" : w === "u" || w === "reset" ? "U" : "E";
        const nameCol = s.indexOf(m.name, c + 1 + (m.word ? s.slice(c + 1).indexOf(m.word) + m.word.length : 0));
        return { t: "coil", q, name: m.name, nameCol, c, end: e + 1 };
      }
      return { t: "group", from: c + 1, to: e, c };
    }
    if (ch === ")" || ch === "]") {
      this.rp.api.err("E804", this.rp.api.span(this.r, c, c + 1), `\`${ch}\` has no matching \`${ch === ")" ? "(" : "["}\``);
      this.pos++;
      return this.lex();
    }
    // `==` and `!=` are read so the rung can say what to write instead (E420)
    const op = /^(>=|<=|<>|==|!=|>|<|=)/.exec(s.slice(c, this.to));
    if (op) {
      this.pos += op[0].length;
      return { t: "op", v: op[0], c };
    }
    const num = /^-?\d+(?:\.\d+)?/.exec(s.slice(c, this.to));
    if (num) {
      this.pos += num[0].length;
      return { t: "num", v: num[0], c };
    }
    const end = operandEnd(s, c, this.to);
    if (end > c) {
      const v = s.slice(c, end);
      this.pos = end;
      const u = v.toUpperCase();
      if (u === "AND" || u === "OR" || u === "NOT" || u === "RISING") return { t: "kw", v: u, c };
      return { t: "word", v, c };
    }
    this.rp.api.err("E810", this.rp.api.span(this.r, c, c + 1), `unexpected \`${ch}\` in a rung`);
    this.pos++;
    return this.lex();
  }

  /**
   * A row: conditions (`a OR b` binds looser than the series, as in transitions), then outputs.
   * Outputs end a condition: `a OR b  ( c )` is `(a OR b)` then the coil.
   */
  parseAll(): LNode {
    const items: LNode[] = [];
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.t === "coil" || t.t === "box") {
        this.next();
        const p = this.primary(t);
        if (p) items.push(p);
        continue;
      }
      if (this.isKw(t, "OR") || this.isKw(t, "AND")) {
        this.next();
        if (this.isKw(t, "AND")) this.outputAfterAnd();
        const prev = items[items.length - 1];
        if (this.isKw(t, "OR") && prev && isOutput(prev)) {
          this.rp.api.err("E806", this.rp.api.span(this.r, t.c, t.c + 2), "`OR` joins conditions, not outputs",
            "outputs in parallel are a branch: one `|` row per output");
          return { k: "ser", items };
        }
        if (this.isKw(t, "OR")) {
          this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + 2), "`OR` needs a condition before it");
          return { k: "ser", items };
        }
        continue;
      }
      const before = this.i;
      items.push(this.or());
      if (this.i === before) {
        const x = this.next()!;
        const what = x.t === "kw" || x.t === "word" || x.t === "op" || x.t === "num" ? `\`${x.v}\`` : "this";
        this.rp.api.err("E810", this.rp.api.span(this.r, x.c, this.to), `unexpected ${what} here`);
        break;
      }
    }
    return items.length === 1 ? items[0]! : { k: "ser", items: flatten(items) };
  }

  private or(): LNode {
    const first = this.and();
    const rows = [first];
    while (this.isKw(this.peek(), "OR")) {
      const t = this.next()!;
      let b = this.and();
      // an output branch ends the condition, as a coil does: `a OR b  | ( q )` / `| ( r )` is
      // `(a OR b)`, then the branch of outputs
      const items = b.k === "ser" ? b.items : [b];
      const j = items.findIndex((n) => n.k === "par" && [...parts(n)].some(isOutput));
      if (j > 0 && ![...rows].some((n) => [...parts(n)].some(isOutput))) {
        b = j === 1 ? items[0]! : { k: "ser", items: items.slice(0, j) };
        rows.push(b);
        return { k: "ser", items: [{ k: "par", rows, form: "or" }, ...items.slice(j)] };
      }
      if ([first, b].some((n) => [...parts(n)].some(isOutput))) {
        this.rp.api.err("E806", this.rp.api.span(this.r, t.c, t.c + 2), "`OR` joins conditions, not outputs",
          "outputs in parallel are a branch: one `|` row per output");
      }
      rows.push(b);
    }
    return rows.length > 1 ? { k: "par", rows, form: "or" } : first;
  }

  private and(): LNode {
    const items: LNode[] = [];
    for (;;) {
      const t = this.peek();
      if (!t || this.isKw(t, "OR") || t.t === "coil" || t.t === "box") break;
      if (this.isKw(t, "AND")) {
        this.next();
        this.outputAfterAnd();
        continue;
      }
      const before = this.i;
      const u = this.unary();
      if (u) items.push(u);
      if (this.i === before) break;
    }
    return items.length === 1 ? items[0]! : { k: "ser", items: flatten(items) };
  }

  /**
   * E812: `a AND (b)`: a single tag in parentheses is a coil, so an output right after `AND` is
   * almost always a contact written in parentheses. (After `OR` and `NOT` it is E806 / E805.)
   */
  private outputAfterAnd(): void {
    const n = this.peek();
    if (!n || (n.t !== "coil" && n.t !== "box")) return;
    const end = n.t === "coil" ? n.end : n.to + 1;
    const text = this.row.slice(n.c, end);
    if (n.t === "coil" && n.q === "E") {
      this.rp.api.err("E812", this.rp.api.span(this.r, n.c, end), `\`${text}\` after \`AND\` is a coil (an output), not a contact`,
        `to test \`${n.name}\`, drop the parentheses: \`AND ${n.name}\`; a coil comes after the conditions, without \`AND\``);
    } else {
      this.rp.api.err("E812", this.rp.api.span(this.r, n.c, end), `\`${text}\` after \`AND\` is an output`,
        "outputs come after the conditions, without `AND`");
    }
  }

  private unary(): LNode | undefined {
    const t = this.next();
    if (!t) return undefined;
    if (t.t === "kw" && t.v === "NOT") {
      const u = this.unary();
      if (!u) {
        this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + 3), "`NOT` needs a condition after it");
        return undefined;
      }
      return this.negate(u, t.c);
    }
    if (t.t === "kw" && t.v === "RISING") {
      const w = this.next();
      if (!w || w.t !== "word") {
        this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + 6), "`rising` needs a tag after it: `rising start_btn`");
        return undefined;
      }
      const tag = this.rp.api.src(this.r, w.c, w.c + w.v.length);
      return { k: "rising", tag, storage: `${w.v.replace(/\W/g, "_")}_ons` };
    }
    return this.primary(t);
  }

  private primary(t: Tok): LNode | undefined {
    switch (t.t) {
      case "bar":
        if (this.inGroup) {
          this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + 1), "a branch can't start inside parentheses");
          return undefined;
        } else {
          const b = this.rp.api.branch(this.r, t.c, this.limit);
          // the branch took the rest of its rows; on this row, the rung goes on after the closing bar
          this.pos = b.close !== undefined ? b.close + 1 : this.to;
          return b.node;
        }
      case "group": {
        const p = new SegmentParser(this.rp, this.r, t.from, t.to, this.limit, true);
        return p.parseAll();
      }
      case "coil":
        return { k: "coil", q: t.q, tag: this.rp.api.src(this.r, t.nameCol, t.nameCol + t.name.length) };
      case "box":
        return this.box(t.from, t.to, t.c);
      case "word":
      case "num": {
        const op = this.peek();
        if (op && op.t === "op") {
          this.next();
          if (op.v === "==" || op.v === "!=") {
            const want = op.v === "==" ? "=" : "<>";
            this.rp.api.err("E420", this.rp.api.span(this.r, op.c, op.c + 2), `\`${op.v}\` is not an operator in Logix: write \`${want}\``, undefined, { label: `Write ${want}`, text: want });
            op.v = want;
          }
          const b = this.next();
          if (!b || (b.t !== "word" && b.t !== "num")) {
            this.rp.api.err("E810", this.rp.api.span(this.r, op.c, op.c + op.v.length), `\`${op.v}\` needs a tag or a number after it`);
            return undefined;
          }
          return {
            k: "cmp",
            op: COMPARE[op.v]!,
            a: this.rp.api.src(this.r, t.c, t.c + t.v.length),
            b: this.rp.api.src(this.r, b.c, b.c + b.v.length),
            text: this.rp.api.src(this.r, t.c, b.c + b.v.length),
          };
        }
        if (t.t === "num") {
          this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + t.v.length), `a number alone is not a condition: compare it, e.g. \`count >= ${t.v}\``);
          return undefined;
        }
        return { k: "no", tag: this.rp.api.src(this.r, t.c, t.c + t.v.length) };
      }
      case "op":
        this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + t.v.length), `\`${t.v}\` needs a tag before it`);
        return undefined;
      case "kw":
        this.rp.api.err("E810", this.rp.api.span(this.r, t.c, t.c + t.v.length), `unexpected \`${t.v}\``);
        return undefined;
    }
  }

  private negate(n: LNode, c: number): LNode | undefined {
    switch (n.k) {
      case "no":
        return { k: "nc", tag: n.tag };
      case "nc":
        return { k: "no", tag: n.tag };
      case "cmp":
        return { ...n, op: NEGATE[n.op] };
      case "ser": {
        const rows = n.items.map((i) => this.negate(i, c));
        return rows.every((x) => x) ? { k: "par", rows: rows as LNode[], form: "or" } : undefined;
      }
      case "par": {
        if (n.form === "bars") break;
        const items = n.rows.map((i) => this.negate(i, c));
        return items.every((x) => x) ? { k: "ser", items: flatten(items as LNode[]) } : undefined;
      }
      default:
        break;
    }
    this.rp.api.err("E805", this.rp.api.span(this.r, c, c + 3), "`NOT` applies to conditions only",
      n.k === "rising" ? "a falling edge is `[OSF storage, bit]`" : "outputs and branches can't be negated");
    return undefined;
  }

  // ---- boxes ------------------------------------------------------------------------------

  private box(from: number, to: number, c: number): LBox | undefined {
    const s = this.row;
    const inner = s.slice(from, to);
    const lead = inner.length - inner.trimStart().length;
    const text = inner.trim();
    const at = from + lead;
    const span = this.rp.api.span(this.r, c, to + 1);
    const src = (a: number, b: number) => this.rp.api.src(this.r, at + a, at + b);
    if (text === "") {
      this.rp.api.err("E808", span, "empty box: write an instruction, e.g. `[TON t1 2s]`");
      return undefined;
    }
    const tEnd = operandEnd(text, 0);
    const rhs = tEnd > 0 ? /^\s*:=\s*(.*)$/.exec(text.slice(tEnd)) : null;
    const asg = rhs ? [text, text.slice(0, tEnd), rhs[1]!] : null;
    if (asg) {
      const target = src(0, asg[1]!.length);
      const eStart = text.indexOf(asg[2]!, asg[1]!.length);
      const expr = src(eStart, text.length);
      if (!expr.text.trim()) {
        this.rp.api.err("E808", span, `\`${target.text} :=\` needs a value`);
        return undefined;
      }
      return { k: "box", name: assignInstruction(expr.text), args: [], assign: { target, expr }, stmt: src(0, text.length), span };
    }
    const call = /^call\s+([A-Za-z_]\w*)$/i.exec(text);
    if (call) return { k: "box", name: "JSR", args: [src(text.length - call[1]!.length, text.length)], stmt: src(0, text.length), span };
    const w = /^[A-Za-z_]\w*/.exec(text);
    if (!w) {
      this.rp.api.err("E808", span, `\`[${text}]\`: a box starts with an instruction name, e.g. \`[TON t1 2s]\``);
      return undefined;
    }
    const name = w[0].toUpperCase();
    let spans = splitArgs(text, w[0].length);
    // an expression as the last argument may hold spaces: `[CMP ATN(t) > 1.0]`, `[CPT x a + b]`
    const lastExpr = EXPR_LAST[name];
    if (lastExpr !== undefined && spans.length > lastExpr) {
      spans = [...spans.slice(0, lastExpr - 1), [spans[lastExpr - 1]![0], spans[spans.length - 1]![1]]];
    }
    const args = spans.map(([a, b]) => src(a, b));
    const box: LBox = { k: "box", name, args, span };
    const arity = ARITY[name];
    if (arity && (args.length < arity[0] || args.length > arity[1])) {
      const n = arity[0] === arity[1] ? `${arity[0]}` : `${arity[0]} to ${arity[1]}`;
      this.rp.api.err("E808", span, `\`${name}\` takes ${n} argument${arity[1] === 1 ? "" : "s"}, not ${args.length}`);
      return undefined;
    }
    if ((TIMER_BOXES.has(name) || COUNTER_BOXES.has(name)) && args[1] && args[1].text !== "?") {
      const p = args[1];
      if (TIMER_BOXES.has(name) && !/^\d+$/.test(p.text)) {
        const ms = parseDuration(p.text, p.span, this.rp.api.diags);
        if (ms !== undefined) box.preset = ms;
      } else if (/^\d+$/.test(p.text)) box.preset = Number(p.text);
      else this.rp.api.err("E808", p.span, `the preset of \`${name}\` is a ${TIMER_BOXES.has(name) ? "duration like `2s`" : "number"}`);
    }
    return box;
  }

  private isKw(t: Tok | undefined, v: string): boolean {
    return t !== undefined && t.t === "kw" && t.v === v;
  }
}

/** Instructions whose last argument (at this position) is an expression that may hold spaces. */
const EXPR_LAST: Readonly<Record<string, number>> = { CMP: 1, CPT: 2 };

/** A value a move can take: a number, or a tag operand (`Arr[i + 1]`, `Local:1:I.Data.0`). */
function isOperand(e: string): boolean {
  return /^-?\d+(?:\.\d+)?$/.test(e) || (operandEnd(e, 0) > 0 && operandEnd(e, 0) === e.length);
}

/** `MOV` for a plain value, `ADD` / `SUB` / `MUL` / `DIV` for `a op b`, else `CPT`. */
export function assignInstruction(expr: string): string {
  const e = expr.trim();
  if (isOperand(e)) return "MOV";
  // one operator outside brackets and parentheses, between two operands
  let d = 0;
  const ops: number[] = [];
  for (let i = 0; i < e.length; i++) {
    const ch = e[i]!;
    if (ch === "(" || ch === "[") d++;
    else if (ch === ")" || ch === "]") d--;
    else if (d === 0 && "+-*/".includes(ch) && e.slice(0, i).trim() !== "") ops.push(i);
  }
  if (ops.length === 1) {
    const i = ops[0]!;
    if (isOperand(e.slice(0, i).trim()) && isOperand(e.slice(i + 1).trim())) return { "+": "ADD", "-": "SUB", "*": "MUL", "/": "DIV" }[e[i]!]!;
  }
  return "CPT";
}

/** Arguments after the name: split on commas when there is one (outside parentheses), else on spaces. */
function splitArgs(text: string, start: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const rest = text.slice(start);
  const comma = (() => {
    let d = 0;
    for (const ch of rest) {
      if (ch === "(" || ch === "[") d++;
      else if (ch === ")" || ch === "]") d--;
      else if (ch === "," && d === 0) return true;
    }
    return false;
  })();
  let d = 0;
  let a = start;
  const push = (b: number): void => {
    const piece = text.slice(a, b);
    const l = piece.length - piece.trimStart().length;
    const t = piece.trim();
    if (t) out.push([a + l, a + l + t.length]);
  };
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "(" || ch === "[") d++;
    else if (ch === ")" || ch === "]") d--;
    else if (d === 0 && (comma ? ch === "," : ch === " ")) {
      push(i);
      a = i + 1;
    }
  }
  push(text.length);
  return out;
}

function flatten(items: LNode[]): LNode[] {
  return items.flatMap((i) => (i.k === "ser" ? flatten(i.items) : [i]));
}
