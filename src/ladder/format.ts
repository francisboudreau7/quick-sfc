/**
 * Studio's neutral rung text → a rung in the bar syntax (SPEC §4.6): the import (and later the
 * paste from Studio). `XIC(a)[XIO(b),XIC(c)]OTE(d);` → `rung a  | NOT b |  ( d )` / `     | c     |`.
 */
import type { SourceText } from "../model/ast.js";
import { COUNTER_BOXES, TIMER_BOXES, isOutput, parts, type CompareOp, type LNode, type LSeries } from "./model.js";

const NO_SPAN = { line: 0, col: 0 };
const st = (text: string): SourceText => ({ text, span: NO_SPAN });
const COMPARES = new Set(["GEQ", "GRT", "LEQ", "LES", "EQU", "NEQ"]);
const OPS: Record<CompareOp, string> = { GEQ: ">=", GRT: ">", LEQ: "<=", LES: "<", EQU: "=", NEQ: "<>" };

interface Instr {
  name: string;
  args: string[];
}
type Elem = Instr | { branch: Elem[][] };

/** Reads neutral text; undefined when it isn't well formed. */
export function parseNeutral(text: string): LSeries | undefined {
  let i = 0;
  const s = text.trim().replace(/;\s*$/, "");
  const ws = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  const seq = (stops: string): Elem[] | undefined => {
    const out: Elem[] = [];
    for (;;) {
      ws();
      if (i >= s.length || stops.includes(s[i]!)) return out;
      if (s[i] === "[") {
        i++;
        const rows: Elem[][] = [];
        for (;;) {
          const r = seq(",]");
          if (!r) return undefined;
          rows.push(r);
          if (s[i] === ",") i++;
          else if (s[i] === "]") {
            i++;
            break;
          } else return undefined;
        }
        out.push({ branch: rows });
        continue;
      }
      const m = /^[A-Za-z_]\w*/.exec(s.slice(i));
      if (!m) return undefined;
      i += m[0].length;
      ws();
      if (s[i] !== "(") return undefined;
      let d = 0;
      const start = i + 1;
      for (; i < s.length; i++) {
        if (s[i] === "(") d++;
        else if (s[i] === ")" && --d === 0) break;
      }
      if (d !== 0) return undefined;
      const inner = s.slice(start, i);
      i++;
      out.push({ name: m[0].toUpperCase(), args: splitTop(inner) });
    }
  };
  const elems = seq("");
  if (!elems || i < s.length) return undefined;
  return toSeries(elems);
}

function splitTop(inner: string): string[] {
  if (!inner.trim()) return [];
  const out: string[] = [];
  let d = 0;
  let a = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === "(" || c === "[") d++;
    else if (c === ")" || c === "]") d--;
    else if (c === "," && d === 0) {
      out.push(inner.slice(a, i).trim());
      a = i + 1;
    }
  }
  out.push(inner.slice(a).trim());
  return out;
}

function toSeries(elems: Elem[]): LSeries {
  const items: LNode[] = [];
  for (let k = 0; k < elems.length; k++) {
    const e = elems[k]!;
    if ("branch" in e) {
      items.push({ k: "par", rows: e.branch.map(toSeries), form: "bars" });
      continue;
    }
    const [a, b, c] = e.args;
    const next = elems[k + 1];
    // `rising x` when the storage bit is named like the export names it (`x_ons`)
    const ons = next && !("branch" in next) && next.name === "ONS" && next.args.length === 1 ? next.args[0]! : undefined;
    if (e.name === "XIC" && a && ons && ons.toLowerCase() === `${a.replace(/\W/g, "_")}_ons`.toLowerCase()) {
      items.push({ k: "rising", tag: st(a), storage: ons });
      k++;
    } else if ((e.name === "XIC" || e.name === "XIO") && e.args.length === 1) items.push({ k: e.name === "XIC" ? "no" : "nc", tag: st(a!) });
    else if (/^OT[ELU]$/.test(e.name) && e.args.length === 1) items.push({ k: "coil", q: e.name[2] as "E" | "L" | "U", tag: st(a!) });
    else if (COMPARES.has(e.name) && e.args.length === 2) {
      items.push({ k: "cmp", op: e.name as CompareOp, a: st(a!), b: st(b!), text: st(`${a} ${OPS[e.name as CompareOp]} ${b}`) });
    } else if (e.name === "MOV" && e.args.length === 2) items.push(assign("MOV", b!, a!));
    else if (["ADD", "SUB", "MUL", "DIV"].includes(e.name) && e.args.length === 3 && simple(a!) && simple(b!)) {
      items.push(assign(e.name, c!, `${a} ${{ ADD: "+", SUB: "-", MUL: "*", DIV: "/" }[e.name]} ${b}`));
    } else if (e.name === "CPT" && e.args.length === 2) items.push(assign("CPT", a!, b!));
    else items.push({ k: "box", name: e.name, args: e.args.map(st), span: NO_SPAN });
  }
  return { k: "ser", items };
}

const simple = (x: string) => /^(?:-?\d+(?:\.\d+)?|[A-Za-z_][\w.[\]]*)$/.test(x);
const assign = (name: string, target: string, expr: string): LNode => ({
  k: "box",
  name,
  args: [],
  assign: { target: st(target), expr: st(expr) },
  span: NO_SPAN,
});

export interface FormatOptions {
  /** `call seq` for a `JSR(seq,0)` to a routine of the file. */
  isRoutine?: (name: string) => boolean;
  /** A timer's or counter's preset, written in its box (`[TON t1 2s]`). */
  preset?: (tag: string, box: string) => string | undefined;
}

/** A rung as bar-syntax lines: `rung …` and the rows of its branches under it. */
export function formatRung(body: LSeries, comment: string | undefined, opts: FormatOptions = {}): string[] {
  const b = block(body, true, opts);
  const lines = b.lines.map((l, i) => (i === 0 ? `rung ${l}` : `     ${l}`).trimEnd());
  return withComment(lines, comment);
}

/**
 * A rung with its conditions written as logic (`(a OR b) AND NOT c  ( q )`): the inverse of
 * "Rewrite in bars". The conditions are the items before the first output; what follows (the
 * outputs, and branches of outputs, which have no logic form) stays as in bars.
 */
export function formatRungLogic(body: LSeries, comment: string | undefined, opts: FormatOptions = {}): string[] {
  const hasOut = (n: LNode): boolean => [...parts(n)].some(isOutput);
  const j = body.items.findIndex(hasOut);
  const conds = j < 0 ? body.items : body.items.slice(0, j);
  const tail = j < 0 ? [] : body.items.slice(j);
  const cond = conds.length ? logic({ k: "ser", items: conds }, "top", opts) : "";
  if (!tail.length) return withComment([`rung ${cond}`], comment);
  const b = block({ k: "ser", items: tail }, true, opts);
  const head = cond ? `rung ${cond}  ` : "rung ";
  const lines = b.lines.map((l, i) => (i === 0 ? head + l : " ".repeat(head.length) + l).trimEnd());
  return withComment(lines, comment);
}

/** Conditions as logic: series with AND, branches with OR (in parentheses inside a series). */
function logic(n: LNode, ctx: "top" | "and", opts: FormatOptions): string {
  switch (n.k) {
    case "ser":
      if (n.items.length === 1) return logic(n.items[0]!, ctx, opts);
      return n.items.map((x) => logic(x, "and", opts)).join(" AND ");
    case "par": {
      // a row that is itself a branch keeps its parentheses, so the drawing doesn't change
      const isPar = (r: LNode): boolean => r.k === "par" || (r.k === "ser" && r.items.length === 1 && r.items[0]!.k === "par");
      const s = n.rows.map((r) => logic(r, isPar(r) ? "and" : "top", opts)).join(" OR ");
      return ctx === "and" ? `(${s})` : s;
    }
    default:
      return atom(n, opts);
  }
}

/**
 * A rung's lines with its comment: one line goes at the end of the rung line (`"…"`), several go
 * above it as `//` lines (line breaks kept).
 */
export function withComment(lines: readonly string[], comment: string | undefined): string[] {
  const c = comment?.replace(/\r\n/g, "\n");
  if (!c) return [...lines];
  if (c.includes("\n")) return [...c.split("\n").map((l) => `// ${l}`.trimEnd()), ...lines];
  return [`${lines[0]}  "${c.replace(/(["\\])/g, "\\$1")}"`, ...lines.slice(1)];
}

interface Block {
  lines: string[];
  width: number;
}

function block(n: LNode, last: boolean, opts: FormatOptions): Block {
  switch (n.k) {
    case "ser": {
      if (!n.items.length) return { lines: [""], width: 0 };
      const parts = n.items.map((x, i) => block(x, last && i === n.items.length - 1, opts));
      const rows = Math.max(...parts.map((p) => p.lines.length));
      const lines: string[] = [];
      for (let r = 0; r < rows; r++) {
        let line = "";
        parts.forEach((p, i) => {
          const gap = i === 0 ? "" : "  ";
          line += gap + (p.lines[r] ?? "").padEnd(p.width);
        });
        lines.push(line);
      }
      const width = parts.reduce((w, p, i) => w + p.width + (i ? 2 : 0), 0);
      return { lines, width };
    }
    case "par": {
      const rows = n.rows.map((x) => block(x, last, opts));
      // A row that starts with a branch (`| | a |`) whose bar would sit under a bar of a line
      // above reads like a line of that branch (a row repeating this branch's bar): it is moved
      // right until its bar is under no other (the parser then reads it as a new row).
      const above: string[] = [];
      const shifts = rows.map((r) => {
        let s = 0;
        if (r.lines[0]!.startsWith("|")) while (above.some((l) => l[s] === "|")) s++;
        above.push(...r.lines.map((l) => " ".repeat(s) + l));
        return s;
      });
      const w = Math.max(0, ...rows.map((r, i) => r.width + shifts[i]!));
      const lines: string[] = [];
      rows.forEach((r, k) => {
        const pad = " ".repeat(shifts[k]!);
        r.lines.forEach((l, i) => {
          if (i === 0) lines.push(last ? `| ${pad}${l}` : `| ${(pad + l).padEnd(w)} |`);
          else lines.push(`  ${pad}${l}`);
        });
      });
      return { lines, width: w + (last ? 2 : 4) };
    }
    default: {
      const t = atom(n, opts);
      return { lines: [t], width: t.length };
    }
  }
}

function atom(n: LNode, opts: FormatOptions): string {
  switch (n.k) {
    case "no":
      return n.tag.text;
    case "nc":
      return `NOT ${n.tag.text}`;
    case "cmp":
      return `${n.a.text} ${OPS[n.op]} ${n.b.text}`;
    case "rising":
      return `rising ${n.tag.text}`;
    case "coil":
      return n.q === "E" ? `( ${n.tag.text} )` : `(${n.q} ${n.tag.text})`;
    case "box": {
      if (n.assign) return `[${n.assign.target.text} := ${n.assign.expr.text}]`;
      const args = n.args.map((a) => a.text);
      if (n.name === "JSR" && args.length === 2 && args[1] === "0" && opts.isRoutine?.(args[0]!)) return `[call ${args[0]}]`;
      if ((TIMER_BOXES.has(n.name) || COUNTER_BOXES.has(n.name)) && args.length === 3 && args[1] === "?" && args[2] === "?") {
        const p = opts.preset?.(args[0]!, n.name);
        return `[${n.name} ${args[0]}${p ? ` ${p}` : ""}]`;
      }
      const sep = args.some((a) => /\s|,/.test(a)) ? ", " : " ";
      return `[${n.name}${args.length ? ` ${args.join(sep)}` : ""}]`;
    }
    default:
      return "";
  }
}
