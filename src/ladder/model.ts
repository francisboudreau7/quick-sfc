/**
 * Ladder routines (Phase 5, SPEC §4.6): a rung is a tree of instructions in series and in
 * parallel. The text follows the drawing: left to right is in series, `|` rows are a branch.
 */
import type { Name, SourceText } from "../model/ast.js";
import type { Span } from "../model/diagnostics.js";

/** `x` (XIC) or `NOT x` (XIO). */
export interface LContact {
  k: "no" | "nc";
  tag: SourceText;
}

/** `count >= 10` (GEQ, GRT, LEQ, LES, EQU, NEQ). */
export interface LCompare {
  k: "cmp";
  op: CompareOp;
  a: SourceText;
  b: SourceText;
  /** The comparison as written (`count >= 10`). */
  text: SourceText;
}

export type CompareOp = "GEQ" | "GRT" | "LEQ" | "LES" | "EQU" | "NEQ";
/** The operator written in qSFC (and in ST) for each comparison instruction. */
export const COMPARE_SYMBOL: Record<CompareOp, string> = { GEQ: ">=", GRT: ">", LEQ: "<=", LES: "<", EQU: "=", NEQ: "<>" };
/** The comparison instruction for each operator (the inverse of COMPARE_SYMBOL). */
export const COMPARE_OP: Record<string, CompareOp> = Object.fromEntries(Object.entries(COMPARE_SYMBOL).map(([op, sym]) => [sym, op as CompareOp]));

/** `rising x`: XIC(x) ONS(x_ons), the storage bit created. */
export interface LRising {
  k: "rising";
  tag: SourceText;
  /** The ONS storage bit (`x_ons`, or the one the import read). */
  storage: string;
}

/** `( x )` OTE, `(L x)` / `(set x)` OTL, `(U x)` / `(reset x)` OTU. */
export interface LCoil {
  k: "coil";
  q: "E" | "L" | "U";
  tag: SourceText;
}

/** `[TON t1 2s]`, `[x := a + b]`, `[call seq]`, any `[NAME arg, arg]`. */
export interface LBox {
  k: "box";
  /** Upper case (`TON`, `JSR` for `call`, `CPT` / `MOV` / `ADD`… for `:=`). */
  name: string;
  args: SourceText[];
  /** `[x := expr]`. */
  assign?: { target: SourceText; expr: SourceText };
  /** `[x := expr]` and `[call seq]`: the inside of the box as written (ST for the tag analysis). */
  stmt?: SourceText;
  /** Timers: the preset in ms (`2s`); counters: the preset count. Exported in the tag's data. */
  preset?: number;
  span: Span;
}

export interface LSeries {
  k: "ser";
  items: LNode[];
}

/** A branch: `|` rows, or `a OR b` in a condition (`or`). */
export interface LParallel {
  k: "par";
  rows: LNode[];
  form: "bars" | "or";
}

export type LNode = LContact | LCompare | LRising | LCoil | LBox | LSeries | LParallel;

export interface RungNode {
  /** The `rung` line. */
  span: Span;
  /** The rung comment: the `//` lines above the rung, then `"…"` at the end of the rung line; lines joined with `\n`. */
  comment?: string;
  /** First `//` comment line above the rung, when there is one. */
  commentLine?: number;
  /** The rung as a tree (always a series); absent when the rung is Studio text or has errors. */
  body?: LSeries;
  /** `rung XIC(a) OTE(b);`: Studio's neutral text, kept as written. */
  neutral?: SourceText;
}

/** A ladder routine (SPEC §4.6): `ladder name` and its rungs. */
export interface LadderRoutineNode {
  kind: "ladder";
  name: Name;
  rungs: RungNode[];
  /** Every line of the body as written (for printing and the routine list). */
  body: SourceText[];
  span: Span;
}

/** Instructions that sit on the left of a rung (they test, they don't drive). */
export const INPUT_INSTRUCTIONS = new Set(["XIC", "XIO", "ONS", "GEQ", "GRT", "LEQ", "LES", "EQU", "NEQ", "LIM", "MEQ", "CMP"]);

/** Argument counts of the instructions qSFC knows (min, max). Others pass through unchecked. */
export const ARITY: Record<string, [number, number]> = {
  XIC: [1, 1], XIO: [1, 1], OTE: [1, 1], OTL: [1, 1], OTU: [1, 1], ONS: [1, 1], OSR: [2, 2], OSF: [2, 2],
  TON: [1, 3], TOF: [1, 3], RTO: [1, 3], CTU: [1, 3], CTD: [1, 3], RES: [1, 1],
  MOV: [2, 2], ADD: [3, 3], SUB: [3, 3], MUL: [3, 3], DIV: [3, 3], CPT: [2, 2], CLR: [1, 1], COP: [3, 3],
  GEQ: [2, 2], GRT: [2, 2], LEQ: [2, 2], LES: [2, 2], EQU: [2, 2], NEQ: [2, 2], LIM: [3, 3], CMP: [1, 1],
  JSR: [1, 99], SFR: [2, 2], SFP: [2, 2], NOP: [0, 0],
};

/**
 * The arguments (from 0) each instruction writes (6e: the cross reference's W), in ladder and in ST:
 * a timer's or a counter's instance, a coil's tag, a box's destination, an array it changes.
 */
export const WRITTEN_ARGS: Readonly<Record<string, readonly number[]>> = {
  TON: [0], TOF: [0], RTO: [0], CTU: [0], CTD: [0], RES: [0],
  OTE: [0], OTL: [0], OTU: [0], ONS: [0], OSR: [0, 1], OSF: [0, 1],
  MOV: [1], MVM: [2], BTD: [2], SWPB: [2], CLR: [0], COP: [1], CPS: [1], FLL: [1],
  ADD: [2], SUB: [2], MUL: [2], DIV: [2], MOD: [2], XPY: [2], CPT: [0],
  AND: [2], OR: [2], XOR: [2], NOT: [1], NEG: [1], ABS: [1], SQR: [1], SQRT: [1],
  SIN: [1], COS: [1], TAN: [1], ASN: [1], ACS: [1], ATN: [1], LN: [1], LOG: [1], DEG: [1], RAD: [1], TRN: [1], TOD: [1], FRD: [1],
  GSV: [3], MSG: [0], PID: [0, 3], SIZE: [2],
  CONCAT: [2], MID: [3], FIND: [3], INSERT: [3], DELETE: [3], UPPER: [1], LOWER: [1],
  DTOS: [1], STOD: [1], RTOS: [1], STOR: [1],
  FAL: [0, 4], AVE: [2, 3], STD: [2, 3], SRT: [0, 2],
  FFL: [1, 2], LFL: [1, 2], FFU: [0, 1, 2], LFU: [0, 1, 2], BSL: [0, 1], BSR: [0, 1],
};

export const TIMER_BOXES = new Set(["TON", "TOF", "RTO"]);
export const COUNTER_BOXES = new Set(["CTU", "CTD"]);

/** Does this part drive something (an output instruction)? */
export function isOutput(n: LNode): boolean {
  if (n.k === "coil") return true;
  if (n.k === "box") return !INPUT_INSTRUCTIONS.has(n.name);
  return false;
}

/** Does a rung (or a branch row) end with an output, as Studio requires? */
export function endsWithOutput(n: LNode): boolean {
  if (n.k === "ser") {
    const last = n.items[n.items.length - 1];
    return last !== undefined && endsWithOutput(last);
  }
  if (n.k === "par") return n.rows.every(endsWithOutput);
  return isOutput(n);
}

/** Every part of a rung, depth first. */
export function* parts(n: LNode): Generator<LNode> {
  yield n;
  if (n.k === "ser") for (const i of n.items) yield* parts(i);
  else if (n.k === "par") for (const r of n.rows) yield* parts(r);
}

/** The rung's first source line: its first `//` comment line, else the `rung` line. */
export function rungTop(r: RungNode): number {
  return r.commentLine ?? r.span.line;
}
