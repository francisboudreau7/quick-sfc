/**
 * Reading an ST expression for the tag analysis: what each operand is (a tag, a literal, an
 * arithmetic or Boolean result, a call) and the type evidence it gives its tags; steps, members,
 * other routines' elements and calls are checked on the way (E400–E403, E405, E413, W302).
 */
import { type AoiDecl, type OperandKind, key, operandName } from "../../model/ast.js";
import { type Span, error, warning } from "../../model/diagnostics.js";
import type { Scan, Tok } from "../lexer.js";
import type { TagContext } from "./context.js";
import { resolvePath } from "../../model/structs.js";
import { isFloat, isInteger } from "../../model/types.js";
import { LADDER_FUNCTIONS, LOGIX_FUNCTIONS } from "../../st/expr.js";
import { ACTION_MEMBERS, type CallRef, type EvType, MEMBER_BY_KEY, READABLE, type Ref, STEP_MEMBERS, closest, spanOf } from "./shared.js";

/** The members of Logix's TIMER and COUNTER (as Studio's data shows them; a STRING's: LEN, DATA). */
const OWN_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  TIMER: ["PRE", "ACC", "EN", "TT", "DN"],
  COUNTER: ["PRE", "ACC", "CU", "CD", "DN", "OV", "UN"],
};

/** Logix's ST instructions on an FBD structure (6c): the structure each one takes. */
const FBD_CALLS: Readonly<Record<string, string>> = {
  tonr: "FBD_TIMER", tofr: "FBD_TIMER", rtor: "FBD_TIMER", ctud: "FBD_COUNTER", osri: "FBD_ONESHOT", osfi: "FBD_ONESHOT",
};

/**
 * Instructions and the argument they write (6e): a timer's or a counter's instance (`TON(t, …)`),
 * a coil's tag (a rung's neutral text, `OTE(lamp)`), a box's destination (`MOV(src, dest)`).
 */
const WRITTEN_ARG: Readonly<Record<string, number>> = {
  ton: 0, tof: 0, rto: 0, ctu: 0, ctd: 0, res: 0, ote: 0, otl: 0, otu: 0, ons: 0, osr: 1, osf: 1,
  mov: 1, add: 2, sub: 2, mul: 2, div: 2, mod: 2, cpt: 0, clr: 0, cop: 1,
};

/** Functions whose argument is a REAL by nature (an angle, a logarithm's argument): evidence for an untyped tag. */
const REAL_ARGUMENT = new Set(["ACOS", "ASIN", "ATAN", "COS", "SIN", "TAN", "LN", "LOG"]);

type Cls = "tag" | "arith" | "bool" | "lit" | "call" | "unk";
/** What follows a name. */
type Post =
  | { kind: "member" | "bit"; tok: Tok }
  /** `[i]`: how many indexes, and the index when it is one written number. */
  | { kind: "index"; open: Tok; close?: Tok; count?: number; constant?: number | undefined };
/** What an expression is, for the evidence it gives. */
export interface E {
  cls: Cls;
  tag?: Ref;
  /** arith: tags directly under the arithmetic expression */
  tags: Ref[];
  /** contains a decimal literal */
  real: boolean;
  /** the result of AND / OR / XOR / NOT: a BOOL, or an integer (bit by bit) */
  logic?: boolean;
  lit?: "int01" | "int" | "real" | "bool" | "str" | "other";
  /** An integer literal's value (`-200`), exactly, and where it is written (6c: W405). */
  value?: bigint;
  at?: Span;
}

export const E_UNK = (): E => ({ cls: "unk", tags: [], real: false });
const numericTags = (e: E): Ref[] => (e.cls === "tag" && e.tag ? [e.tag] : e.cls === "arith" ? e.tags : []);

export function emitNumeric(ctx: TagContext, e: E, real: boolean): void {
  for (const r of numericTags(e)) ctx.evid(r, real ? "REAL" : "DINT");
}
/** The expression is used as a Boolean (`logic`: an operand of AND / OR / XOR / NOT, an integer there is fine). */
export function consumeBool(ctx: TagContext, e: E, logic = false): void {
  if (e.cls === "tag" && e.tag) ctx.evid(e.tag, "BOOL", false, false, logic);
  else if (e.cls === "arith") emitNumeric(ctx, e, e.real);
}
/** The expression is used as an integer (an index, a CASE selector, a FOR bound). */
export function consumeInt(ctx: TagContext, e: E): void {
  if (e.cls === "tag" && e.tag) ctx.evid(e.tag, "DINT");
  else if (e.cls === "arith") emitNumeric(ctx, e, e.real);
}
/** The expression is an argument (its type isn't known). */
export function consumeArg(ctx: TagContext, e: E): void {
  if (e.cls === "arith") emitNumeric(ctx, e, e.real);
}

export class ExprParser {
  pos = 0;
  constructor(
    private readonly ctx: TagContext,
    readonly toks: Tok[],
    readonly sc: Scan,
  ) {}

  peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  isP(t: Tok | undefined, s: string): boolean {
    return t !== undefined && t.k === "p" && t.t === s;
  }
  isOp(t: Tok | undefined, s: string): boolean {
    return t !== undefined && t.k === "op" && t.t === s;
  }
  isKw(t: Tok | undefined, s: string): boolean {
    return t !== undefined && t.k === "kw" && t.u === s;
  }

  top(): E[] {
    const out: E[] = [];
    while (this.pos < this.toks.length) {
      const before = this.pos;
      out.push(this.or());
      if (this.pos === before) this.pos++;
    }
    return out;
  }

  or(): E {
    let l = this.xor();
    while (this.isKw(this.peek(), "OR")) {
      this.pos++;
      const r = this.xor();
      consumeBool(this.ctx, l, true);
      consumeBool(this.ctx, r, true);
      l = { cls: "bool", tags: [], real: false, logic: true };
    }
    return l;
  }
  xor(): E {
    let l = this.and();
    while (this.isKw(this.peek(), "XOR")) {
      this.pos++;
      const r = this.and();
      consumeBool(this.ctx, l, true);
      consumeBool(this.ctx, r, true);
      l = { cls: "bool", tags: [], real: false, logic: true };
    }
    return l;
  }
  and(): E {
    let l = this.eq();
    while (this.isKw(this.peek(), "AND") || this.isOp(this.peek(), "&")) {
      this.pos++;
      const r = this.eq();
      consumeBool(this.ctx, l, true);
      consumeBool(this.ctx, r, true);
      l = { cls: "bool", tags: [], real: false, logic: true };
    }
    return l;
  }
  eq(): E {
    let l = this.rel();
    while (this.isOp(this.peek(), "=") || this.isOp(this.peek(), "<>")) {
      this.pos++;
      const r = this.rel();
      const real = l.real || r.real;
      const side = (s: E, o: E): void => {
        if (s.cls === "tag" && s.tag) {
          let t: EvType | undefined;
          if (o.lit === "str") t = "STRING";
          else if (real) t = "REAL";
          else if (o.lit === "int") t = "DINT";
          else if (o.lit === "bool" || o.cls === "bool") t = "BOOL";
          else if (o.cls === "arith") t = "DINT";
          if (t) this.ctx.evid(s.tag, t);
          else if (o.cls === "tag" && o.tag) this.ctx.union(s.tag.key, o.tag.key);
        } else if (s.cls === "arith") emitNumeric(this.ctx, s, real);
      };
      side(l, r);
      side(r, l);
      l = { cls: "bool", tags: [], real: false };
    }
    return l;
  }
  rel(): E {
    let l = this.add();
    for (;;) {
      const t = this.peek();
      if (!(this.isOp(t, "<") || this.isOp(t, ">") || this.isOp(t, "<=") || this.isOp(t, ">="))) break;
      this.pos++;
      const r = this.add();
      if (l.lit === "str" || r.lit === "str") {
        // strings compare too (`name < 'M'`): the tag beside a string literal is a STRING
        for (const s of [l, r]) if (s.cls === "tag" && s.tag) this.ctx.evid(s.tag, "STRING");
      } else {
        const real = l.real || r.real;
        emitNumeric(this.ctx, l, real);
        emitNumeric(this.ctx, r, real);
      }
      l = { cls: "bool", tags: [], real: false };
    }
    return l;
  }
  arith(l: E, r: E): E {
    return { cls: "arith", tags: [...numericTags(l), ...numericTags(r)], real: l.real || r.real };
  }
  add(): E {
    let l = this.mul();
    while (this.isOp(this.peek(), "+") || this.isOp(this.peek(), "-")) {
      this.pos++;
      l = this.arith(l, this.mul());
    }
    return l;
  }
  mul(): E {
    let l = this.pow();
    while (this.isOp(this.peek(), "*") || this.isOp(this.peek(), "/") || this.isKw(this.peek(), "MOD")) {
      this.pos++;
      l = this.arith(l, this.pow());
    }
    return l;
  }
  pow(): E {
    let l = this.unary();
    while (this.isOp(this.peek(), "**")) {
      this.pos++;
      l = this.arith(l, this.unary());
    }
    return l;
  }
  unary(): E {
    const t = this.peek();
    if (this.isKw(t, "NOT")) {
      this.pos++;
      consumeBool(this.ctx, this.unary(), true);
      return { cls: "bool", tags: [], real: false, logic: true };
    }
    if (this.isOp(t, "-") || this.isOp(t, "+")) {
      this.pos++;
      const e = this.unary();
      if (e.cls === "lit") {
        const neg = this.isOp(t, "-") && e.value !== undefined;
        return { ...e, lit: e.lit === "int01" ? "int" : e.lit, ...(neg ? { value: -e.value!, at: { ...e.at!, col: t!.col } } : {}) };
      }
      return { cls: "arith", tags: numericTags(e), real: e.real };
    }
    return this.primary();
  }

  primary(): E {
    const t = this.peek();
    if (!t) return E_UNK();
    if (t.k === "num") {
      this.pos++;
      if (t.real) return { cls: "lit", lit: "real", tags: [], real: true };
      if (t.val === null || t.val === undefined) return { cls: "lit", lit: "other", tags: [], real: false };
      // exactly, digits beyond a double's precision too (`9223372036854775807`)
      const value = /^\d+$/.test(t.t.replace(/_/g, "")) ? BigInt(t.t.replace(/_/g, "")) : BigInt(Math.trunc(t.val));
      return { cls: "lit", lit: t.val === 0 || t.val === 1 ? "int01" : "int", tags: [], real: false, value, at: spanOf(t) };
    }
    if (t.k === "str") {
      this.pos++;
      // a 'single-quoted' literal is a STRING (Phase 6a-2); a "double-quoted" one isn't Logix ST
      return { cls: "lit", lit: t.t.startsWith("'") ? "str" : "other", tags: [], real: false };
    }
    if (t.k === "kw" && (t.u === "TRUE" || t.u === "FALSE")) {
      this.pos++;
      return { cls: "lit", lit: "bool", tags: [], real: false };
    }
    if (this.isP(t, "(")) {
      this.pos++;
      const e = this.or();
      if (this.isP(this.peek(), ")")) this.pos++;
      return e;
    }
    if (t.k === "id") return this.ident();
    this.pos++;
    return E_UNK();
  }

  args(): void {
    while (this.pos < this.toks.length) {
      const t = this.peek();
      if (this.isP(t, ")")) {
        this.pos++;
        return;
      }
      const nx = this.toks[this.pos + 1];
      if (t && t.k === "id" && (this.isOp(nx, ":=") || this.isOp(nx, "=>"))) this.pos += 2;
      const before = this.pos;
      if (!this.wholeArg()) consumeArg(this.ctx, this.or());
      if (this.pos === before) this.pos++;
      if (this.isP(this.peek(), ",")) this.pos++;
    }
  }

  /**
   * An argument that is a structure or an array used whole (`COP(src, dst, 1)`, an Add-On
   * Instruction's InOut parameter, `SIZE(levels, 0, n)`): a use of it, no type evidence.
   */
  private wholeArg(): boolean {
    const t = this.peek();
    const nx = this.toks[this.pos + 1];
    if (!t || t.k !== "id" || !(this.isP(nx, ",") || this.isP(nx, ")") || nx === undefined)) return false;
    const k = key(t.t);
    if (!this.ctx.structDecl.has(k) && !this.ctx.declDims.has(k)) return false;
    this.ctx.use(t);
    this.pos++;
    return true;
  }

  sliceText(a: Tok, b: Tok): string {
    if (a.line === b.line) {
      const li = this.sc.lines.get(a.line);
      if (li) return li.text.slice(a.col - li.col, b.end - li.col);
    }
    return a.t;
  }

  /**
   * `Step_017.DN`, `Tran_005`, `Action_002.Q`: an element of a routine that isn't in the file
   * (SPEC §7.3). Not a tag; members are checked; the number is reserved (`outside`).
   */
  outsideRef(
    idTok: Tok,
    op: { kind: OperandKind; number: number },
    first: { kind: "member" | "bit"; tok: Tok } | { kind: "index"; open: Tok } | undefined,
    sp: Span,
  ): E {
    const { diags } = this.ctx;
    if (op.kind !== "action") {
      const mine = this.ctx.pinnedBy[op.kind].get(op.number);
      if (mine !== undefined) {
        diags.push(
          error("E405", spanOf(idTok), `\`${idTok.t}\` is the ${op.kind} \`${mine}\` of this file: write \`${mine}\``,
            "operand names are for steps and transitions of other routines"),
        );
        return E_UNK();
      }
    }
    this.ctx.outside.push({ kind: op.kind, number: op.number, name: idTok.t, span: spanOf(idTok) });
    if (op.kind === "transition") {
      if (first) {
        diags.push(error("E401", sp, `\`${idTok.t}\` is a transition (a BOOL): it has no members`));
        return E_UNK();
      }
      return { cls: "bool", tags: [], real: false };
    }
    const members = op.kind === "step" ? STEP_MEMBERS : ACTION_MEMBERS;
    if (!first || first.kind === "index") {
      diags.push(
        error("E400", sp, `\`${idTok.t}\` is ${op.kind === "step" ? "a step" : "an action"}; use \`${idTok.t}.${members === STEP_MEMBERS ? "X" : "A"}\` (active) or another member`),
      );
      return E_UNK();
    }
    if (first.kind === "bit" || !members.some((m) => m.toLowerCase() === first.tok.t.toLowerCase())) {
      const sug = first.kind === "member" ? closest(first.tok.t, members, 2) : undefined;
      diags.push(
        error("E401", sp, `\`${idTok.t}.${first.tok.t}\`: ${op.kind === "step" ? "steps" : "actions"} have no member \`${first.tok.t}\`${sug ? ` (did you mean \`${sug}\`?)` : ""}`,
          sug ? undefined : `valid members: ${members.join(", ")}`),
      );
    }
    return E_UNK();
  }

  /** A name: a call, an I/O address written in the code, another routine's element, a step, or a tag. */
  ident(): E {
    const idTok = this.toks[this.pos++] as Tok;
    if (this.isP(this.peek(), "(")) return this.call(idTok);
    // `Local:1:I.Data.0` written in the code: an I/O address, not tags `Local` and `I` (SPEC §7.6)
    if (this.isP(this.peek(), ":") && this.peek()!.col === idTok.end) return this.ioAddress(idTok);
    const post = this.postfix();
    const lastTok = (): Tok => {
      const p = post[post.length - 1];
      if (!p) return idTok;
      return p.kind === "index" ? (p.close ?? p.open) : p.tok;
    };
    const whole = (): Span => ({ line: idTok.line, col: idTok.col, endLine: lastTok().line, endCol: lastTok().end });
    const op = operandName(idTok.t);
    if (op) return this.outsideRef(idTok, op, post[0], whole());
    const step = this.ctx.stepsByKey.get(key(idTok.t));
    if (step) return this.stepRef(idTok, step, post[0], whole());
    return this.tagRef(idTok, post, whole);
  }

  /** `name(…)`: a function or instruction call; JSR / SFR / SFP name a routine (SPEC §4.5). */
  private call(idTok: Tok): E {
    const { calls, outside } = this.ctx;
    this.pos++;
    // JSR(routine, ...): the first argument is a routine, not a tag (SPEC §4.5)
    const target = this.peek();
    // SFR(routine, step) / SFP(routine, Execute|Pause): a routine and a step (or a state), not tags
    const fn = key(idTok.t);
    const aoi = this.ctx.aois.get(fn);
    // an instruction's instance (a timer, a counter, an FBD structure, an AOI's data) or its
    // destination (a coil's tag, MOV's second argument) is written (6e)
    const w = aoi || FBD_CALLS[fn] ? 0 : WRITTEN_ARG[fn];
    const dest = w === undefined ? undefined : this.argStart(w);
    if (dest && dest.k === "id") this.ctx.markWrite(dest.t, dest);
    if (aoi) return this.aoiCall(idTok, aoi);
    if (FBD_CALLS[fn]) return this.fbdCall(idTok, FBD_CALLS[fn]!);
    const up = idTok.t.toUpperCase();
    const math = LOGIX_FUNCTIONS[up] ? up : LADDER_FUNCTIONS[up];
    if (math) return this.mathCall(math);
    if ((fn === "sfr" || fn === "sfp") && target && target.k === "id" && this.isP(this.toks[this.pos + 1], ",")) {
      const ref: CallRef = { name: target.t, span: spanOf(target), via: fn, from: this.ctx.currentRoutine };
      this.pos += 2;
      const arg = this.peek();
      const nx = this.toks[this.pos + 1];
      if (arg && (arg.k === "id" || arg.k === "kw") && (nx === undefined || this.isP(nx, ")") || this.isP(nx, ","))) {
        ref.arg = { text: arg.t, span: spanOf(arg) };
        const op = fn === "sfr" ? operandName(arg.t) : undefined;
        if (op?.kind === "step") outside.push({ kind: "step", number: op.number, name: arg.t, span: spanOf(arg) });
        this.pos++;
        if (this.isP(this.peek(), ",")) this.pos++;
      }
      calls.push(ref);
      this.args();
      return { cls: "call", tags: [], real: false };
    }
    if (fn === "gsv" || fn === "ssv") {
      // GSV(Class, Instance, Attribute, Tag): the class, the instance (a module, a task…) and the
      // attribute are names of the controller's objects, not tags; only the last argument is a tag
      for (let names = 0; names < 3 && this.pos < this.toks.length && !this.isP(this.peek(), ")"); ) {
        if (this.isP(this.peek(), ",")) names++;
        this.pos++;
      }
      this.args();
      return { cls: "call", tags: [], real: false };
    }
    if (key(idTok.t) === "jsr" && target && target.k === "id" && !this.isP(this.toks[this.pos + 1], ".")) {
      calls.push({ name: target.t, span: spanOf(target), via: "jsr", from: this.ctx.currentRoutine });
      this.pos++;
      if (this.isP(this.peek(), ",")) this.pos++;
    }
    this.args();
    return { cls: "call", tags: [], real: false };
  }

  /** The first token of argument `n` (from 0) of the call whose `(` was just read. */
  private argStart(n: number): Tok | undefined {
    let depth = 0;
    let at = 0;
    for (let i = this.pos; i < this.toks.length; i++) {
      const t = this.toks[i]!;
      if (at === n && depth === 0 && !this.isP(t, ",")) return this.isP(t, ")") ? undefined : t;
      if (this.isP(t, "(") || this.isP(t, "[")) depth++;
      else if (this.isP(t, ")") || this.isP(t, "]")) {
        if (depth === 0) return undefined;
        depth--;
      } else if (depth === 0 && this.isP(t, ",")) at++;
    }
    return undefined;
  }

  /**
   * `ABS(x)`, `SIN(a)`… (Phase 6c, after the `(`): one numeric value. ABS keeps its argument's type
   * (`x := ABS(y)` ties x to y), TRUNC gives a whole number, the others a REAL; an angle or a
   * logarithm's argument is REAL evidence. Extra arguments are read too (E426 reports them).
   */
  private mathCall(name: string): E {
    const arg = this.isP(this.peek(), ")") ? E_UNK() : this.or();
    while (this.isP(this.peek(), ",")) {
      this.pos++;
      consumeArg(this.ctx, this.or());
    }
    if (this.isP(this.peek(), ")")) this.pos++;
    // ABS(x) is whatever x is: a tag's type follows it through (`m := ABS(s)` with s a REAL)
    if (name === "ABS") return arg.cls === "tag" || arg.cls === "arith" ? arg : { cls: "arith", tags: [], real: arg.real };
    emitNumeric(this.ctx, arg, REAL_ARGUMENT.has(name) || arg.real);
    return { cls: "arith", tags: [], real: name !== "TRUNC" };
  }

  /**
   * `TONR(t)`, `CTUD(pumps[i].count)`… (6c, after the `(`): one argument, a tag (or a member, an
   * element) of the instruction's FBD structure, used whole. E403 otherwise.
   */
  private fbdCall(idTok: Tok, want: string): E {
    const diags = this.ctx.diags;
    const name = idTok.t.toUpperCase();
    const open = this.toks[this.pos - 1] as Tok;
    const first = this.peek();
    let count = 0;
    if (first && first.k === "id" && !this.isP(this.toks[this.pos + 1], "(")) {
      this.pos++;
      const post = this.postfix();
      const last = post[post.length - 1];
      const end = last ? (last.kind === "index" ? (last.close ?? last.open) : last.tok) : first;
      const span: Span = { line: first.line, col: first.col, endLine: end.line, endCol: end.end };
      const text = this.sliceText(first, end);
      const decl = this.ctx.structDecl.get(key(first.t));
      // the indexes' values don't matter for the type: any element
      const rest = text.slice(first.t.length).replace(/\[[^\]]*\]/g, "[0]");
      const shape = decl ? (rest ? resolvePath(this.ctx.types, decl, rest.replace(/^\./, "")).shape : decl) : undefined;
      if (shape && shape.dims === undefined && key(shape.udt ?? "") === key(want)) this.ctx.use(first);
      else {
        const what = shape ? (shape.dims !== undefined ? "an array" : `of type ${shape.udt ?? shape.type}`) : undefined;
        diags.push(error("E403", span, `\`${name}\` works on an ${want}: \`${text}\` is ${what ?? "not declared as one"}${decl ? "" : `; declare \`tag ${first.t} : ${want}\``}`,
          decl ? undefined : `tag ${first.t} : ${want}`));
      }
      count++;
    }
    while (this.pos < this.toks.length && !this.isP(this.peek(), ")")) {
      const before = this.pos;
      if (this.isP(this.peek(), ",")) {
        this.pos++;
        if (count === 0) count++; // `(, x)`: an empty first argument
        continue;
      }
      consumeArg(this.ctx, this.or());
      if (this.pos === before) this.pos++;
      count++;
    }
    const close = this.isP(this.peek(), ")") ? this.toks[this.pos++]! : open;
    if (count !== 1) {
      const input = { FBD_TIMER: "t.PRE := 2000;", FBD_COUNTER: "c.CUEnable := up;", FBD_ONESHOT: "o.InputBit := x;" }[want];
      diags.push(error("E403", { line: idTok.line, col: idTok.col, endLine: close.line, endCol: close.end },
        `\`${name}\` takes one argument, its ${want} tag (its inputs are set before the call: \`${input}\`); this call gives ${count}`));
    }
    return { cls: "call", tags: [], real: false };
  }

  /**
   * `GEMMA(Gma)`, `[GEMMA Gma]` (Phase 6b): an Add-On Instruction's call. Its first argument is
   * an instance (a tag of the instruction's type, used whole), then one tag per InOut parameter.
   */
  private aoiCall(idTok: Tok, aoi: AoiDecl): E {
    const diags = this.ctx.diags;
    const name = aoi.name.text;
    // after the instance, each required parameter in order (InOut ones always are)
    const inouts = aoi.params.filter((p) => p.usage !== "local" && p.required);
    const open = this.toks[this.pos - 1] as Tok;
    let count = 0;
    const first = this.peek();
    if (first && first.k === "id" && !this.isP(this.toks[this.pos + 1], "(")) {
      this.pos++;
      const post = this.postfix();
      const shape = this.ctx.structDecl.get(key(first.t));
      const last = post[post.length - 1];
      const end = last ? (last.kind === "index" ? (last.close ?? last.open) : last.tok) : first;
      const span: Span = { line: first.line, col: first.col, endLine: end.line, endCol: end.end };
      const whole = post.length === 0 && shape?.dims === undefined;
      const element = post.length === 1 && post[0]!.kind === "index" && shape?.dims !== undefined;
      if (shape && key(shape.udt ?? "") === key(name) && (whole || element)) this.ctx.use(first);
      else {
        const text = this.sliceText(first, end);
        diags.push(error("E403", span, `\`${name}\`'s first argument is its instance: \`${text}\` isn't one; declare \`tag ${first.t} : ${name}\``,
          `tag ${first.t} : ${name}`));
      }
      count++;
      if (this.isP(this.peek(), ",")) this.pos++;
    }
    while (this.pos < this.toks.length && !this.isP(this.peek(), ")")) {
      const before = this.pos;
      if (inouts[count - 1]?.type === "MODULE") {
        // a MODULE argument is a module's name (an I/O module of the project), not a tag
        while (this.pos < this.toks.length && !this.isP(this.peek(), ",") && !this.isP(this.peek(), ")")) this.pos++;
      } else if (!this.wholeArg()) consumeArg(this.ctx, this.or());
      if (this.pos === before) this.pos++;
      count++;
      if (this.isP(this.peek(), ",")) this.pos++;
    }
    const close = this.isP(this.peek(), ")") ? this.toks[this.pos++]! : open;
    const want = 1 + inouts.length;
    if (count !== want) {
      const what = inouts.length ? `its instance, then ${inouts.map((p) => `\`${p.name.text}\``).join(", ")} (its required parameters)` : "its instance";
      diags.push(error("E403", { line: idTok.line, col: idTok.col, endLine: close.line, endCol: close.end },
        `\`${name}\` takes ${want} argument${want > 1 ? "s" : ""}, ${what}; this call gives ${count}`));
    }
    return { cls: "call", tags: [], real: false };
  }

  /** E413: an I/O address in the code; it is read to its end and gives no tag. */
  private ioAddress(idTok: Tok): E {
    let last: Tok = idTok;
    for (;;) {
      const t = this.peek();
      if (!t || t.col !== last.end || !(t.k === "id" || t.k === "kw" || t.k === "num" || this.isP(t, ":") || this.isP(t, ".") || this.isP(t, "[") || this.isP(t, "]"))) break;
      last = t;
      this.pos++;
    }
    const span = { line: idTok.line, col: idTok.col, endLine: last.line, endCol: last.end };
    const text = this.sliceText(idTok, last);
    this.ctx.diags.push(
      error("E413", span, `\`${text}\` is an I/O address: give it a name in an \`io\` block and use the name`, `io\n  my_input  ${text}\nend`),
    );
    return E_UNK();
  }

  /** What follows a name: `.member`, `.0` (a bit), `[index]` (its index is read as an integer). */
  private postfix(): Post[] {
    const post: Post[] = [];
    for (;;) {
      const t = this.peek();
      if (this.isP(t, ".") && this.isP(this.toks[this.pos + 1], "[")) {
        // `FOut.[i]`: a bit of an integer chosen at run time (Logix indirect bit address)
        this.pos += 2;
        consumeInt(this.ctx, this.or());
        const close = this.peek();
        if (this.isP(close, "]")) this.pos++;
        post.push({ kind: "bit", tok: close ?? t! });
        continue;
      }
      if (this.isP(t, ".")) {
        const nx = this.toks[this.pos + 1];
        if (nx && (nx.k === "id" || nx.k === "kw")) {
          post.push({ kind: "member", tok: nx });
          this.pos += 2;
          continue;
        }
        if (nx && nx.k === "num") {
          post.push({ kind: "bit", tok: nx });
          this.pos += 2;
          continue;
        }
        break;
      }
      if (this.isP(t, "[") && t) {
        this.pos++;
        let count = 0;
        let constant: number | undefined;
        for (;;) {
          const before = this.pos;
          const lone = this.toks[this.pos];
          consumeInt(this.ctx, this.or());
          if (this.pos === before) break;
          count++;
          // a constant index (`levels[3]`): checked against the array's size
          constant = count === 1 && this.pos === before + 1 && lone?.k === "num" && typeof lone.val === "number" ? lone.val : undefined;
          if (this.isP(this.peek(), ",")) this.pos++;
          else break;
        }
        let close: Tok | undefined;
        if (this.isP(this.peek(), "]")) close = this.toks[this.pos++];
        post.push({ kind: "index", open: t, close, count, constant: count === 1 ? constant : undefined });
        continue;
      }
      break;
    }
    return post;
  }

  /** A step of the file: only its members (E400, E401), `.DN` without a preset (W302). */
  private stepRef(idTok: Tok, step: { presetMs?: number }, first: Post | undefined, sp: Span): E {
    const { diags } = this.ctx;
    if (!first || first.kind === "index") {
      diags.push(
        error("E400", sp, `\`${idTok.t}\` is a step; use \`${idTok.t}.X\` (active) or another member`, `use \`${idTok.t}.X\` for "the step is active"`),
      );
    } else {
      const canon = MEMBER_BY_KEY.get(first.tok.t.toLowerCase());
      if (first.kind === "bit" || !canon) {
        const sug = first.kind === "member" ? closest(first.tok.t, [...STEP_MEMBERS, ...READABLE], 2) : undefined;
        diags.push(
          error(
            "E401",
            sp,
            `\`${idTok.t}.${first.tok.t}\`: steps have no member \`${first.tok.t}\`${sug ? ` (did you mean \`${sug}\`?)` : ""}`,
            sug ? undefined : `valid members: ${STEP_MEMBERS.join(", ")}, and ${READABLE.join(", ")}`,
          ),
        );
      } else if (canon === "DN" && !(step.presetMs !== undefined)) {
        diags.push(
          warning("W302", sp, `\`${idTok.t}.${first.tok.t}\` is used but \`${idTok.t}\` has no preset, so it is TRUE immediately`, "add a duration to the step, e.g. `step name 5s`"),
        );
      }
    }
    return E_UNK();
  }

  /**
   * The members and indexes after a structure tag (`pump1.speed`, `pumps[i].faults[2]`) name
   * something of its type (E401, with the closest member as a suggestion). A variable index is
   * read as 0 for the check; a member of a TIMER / COUNTER / STRING leaf (`.DN`, `.LEN`) is left.
   */
  private checkMembers(idTok: Tok, k: string, post: Post[], whole: () => Span): E {
    const decl = this.ctx.structDecl.get(k);
    if (!decl) return E_UNK();
    let path = "";
    for (const p of post) {
      if (p.kind === "bit") break;
      if (p.kind === "index") path += `[${p.constant ?? 0}]`;
      else {
        // the members of a TIMER, COUNTER or MESSAGE leaf are Logix's own: not checked here; a
        // STRING's LEN and DATA are followed (`d.name.DATA[1]` is a SINT)
        const so = resolvePath(this.ctx.types, decl, path);
        const text = so.shape?.type === "STRING" && ["len", "data"].includes(key(p.tok.t));
        if (path && so.shape && so.shape.type !== "STRUCT" && so.shape.dims === undefined && !text) return E_UNK();
        path += path ? `.${p.tok.t}` : p.tok.t;
      }
    }
    const r = resolvePath(this.ctx.types, decl, path);
    if (r.error === undefined) {
      // a leaf's type is evidence for what it is used with: `x := pump1.speed` makes x a REAL
      const leaf = r.shape;
      if (leaf.dims !== undefined || post[post.length - 1]?.kind === "bit") return E_UNK();
      if (isFloat(leaf.type)) return { cls: "arith", tags: [], real: true };
      if (isInteger(leaf.type)) return { cls: "arith", tags: [], real: false };
      if (leaf.type === "BOOL") return { cls: "bool", tags: [], real: false };
      if (leaf.type === "STRING") return { cls: "lit", lit: "str", tags: [], real: false };
      return E_UNK();
    }
    const last = path.split(".").pop() ?? "";
    const ownerPath = path.slice(0, Math.max(0, path.length - last.length - 1));
    const udt = ownerPath ? resolvePath(this.ctx.types, decl, ownerPath).shape?.udt : decl.udt;
    const names = udt ? (this.ctx.types.get(key(udt))?.members.map((m) => m.name.text) ?? []) : [];
    const sug = closest(last.replace(/\[.*$/, ""), names, 2);
    this.ctx.diags.push(error("E401", whole(), `\`${idTok.t}${path.startsWith("[") ? "" : "."}${path}\`: ${r.error}${sug ? ` (did you mean \`${sug}\`?)` : ""}`));
    return E_UNK();
  }

  /** A tag: a use, and what its index, bit or member says (E402, E403). */
  private tagRef(idTok: Tok, post: Post[], whole: () => Span): E {
    const { diags } = this.ctx;
    const k = key(idTok.t);
    const ref = this.ctx.use(idTok);
    const index = post.find((p) => p.kind === "index");
    const member = post.find((p) => p.kind === "member");
    const dims = this.ctx.declDims.get(k);
    if (this.ctx.declType.get(k) === "STRUCT" && dims === undefined && post[0]?.kind === "member") {
      // a structure's member path, indexes inside it included (`l1.pumps[0].speed`)
      return this.checkMembers(idTok, k, post, whole);
    }
    const builtin = this.ctx.declType.get(k);
    if (dims === undefined && post[0]?.kind === "member" && (builtin === "STRING" || builtin === "MESSAGE")) {
      // a STRING's characters (`s.DATA[i]`, SINTs) or a MESSAGE's members: Logix's own
      const m = post[0];
      if (builtin === "STRING" && !["len", "data"].includes(key(m.tok.t))) {
        const sug = closest(m.tok.t, ["LEN", "DATA"], 2);
        diags.push(error("E401", whole(), `\`${idTok.t}.${m.tok.t}\`: a STRING has no member \`${m.tok.t}\` (members: LEN, DATA)${sug ? `; did you mean \`${sug}\`?` : ""}`));
      }
      return E_UNK();
    }
    if (index && index.kind === "index") {
      const text = index.close ? this.sliceText(idTok, index.close) : `${idTok.t}[`;
      if (dims === undefined) {
        diags.push(error("E403", whole(), `\`${text}\` needs an array tag: declare it, e.g. \`tag ${idTok.t} : ARRAY[0..9] OF DINT\``));
        return E_UNK();
      }
      // an element of a declared array (Phase 6a-3): a use of the array, with the element's type
      if (index !== post[0]) {
        diags.push(error("E403", whole(), `\`${text}\`: the index goes right after the array's name, \`${idTok.t}[i]\``));
        return E_UNK();
      }
      if ((index.count ?? 1) > 1) {
        diags.push(error("E403", whole(), `\`${text}\`: \`${idTok.t}\` has one dimension, so one index: \`${idTok.t}[i]\``));
        return E_UNK();
      }
      if (index.constant !== undefined && (index.constant < 0 || index.constant >= dims)) {
        diags.push(error("E403", whole(), `\`${text}\` is outside \`${idTok.t}\`: its indexes go from 0 to ${dims - 1}`));
        return E_UNK();
      }
      const rest = post.slice(1);
      if (rest.length) {
        // `bits[0].3`, `timers[1].DN`, `pumps[1].speed`: a member or a bit of the element
        if (rest[0]!.kind === "bit") this.ctx.evid(ref, "DINT");
        if (this.ctx.declType.get(k) === "STRUCT") return this.checkMembers(idTok, k, post, whole);
        return E_UNK();
      }
      if (this.ctx.declType.get(k) === "STRUCT") {
        diags.push(error("E403", whole(), `\`${this.sliceText(idTok, index.close ?? idTok)}\` is a structure: use one of its members, \`${idTok.t}[i].member\``));
        return E_UNK();
      }
      return { cls: "tag", tag: ref, tags: [], real: false };
    }
    if (dims !== undefined) {
      // the whole array as a value: Logix copies arrays with COP, not with `:=`
      diags.push(error("E403", whole(), `\`${idTok.t}\` is an array: use one of its elements, \`${idTok.t}[0]\``));
      return E_UNK();
    }
    const first = post[0];
    if (first && first.kind === "bit") {
      this.ctx.evid(ref, "DINT");
      return E_UNK();
    }
    if (this.ctx.declType.get(k) === "STRUCT") {
      // a structure (Phase 6a-4): only through its members; Logix copies a whole one with COP
      if (!member || post[0]?.kind !== "member") {
        diags.push(error("E403", whole(), `\`${idTok.t}\` is a structure: use one of its members, \`${idTok.t}.member\``));
        return E_UNK();
      }
      return this.checkMembers(idTok, k, post, whole);
    }
    if (member && member.kind === "member") {
      const own = OWN_MEMBERS[this.ctx.declType.get(k) ?? ""];
      if (own && !own.some((m) => key(m) === key(member.tok.t))) {
        // a TIMER, a COUNTER, a STRING: Logix's members only (6c)
        const sug = closest(member.tok.t, [...own], 2);
        diags.push(error("E401", whole(), `\`${idTok.t}.${member.tok.t}\`: a ${this.ctx.declType.get(k)} has no member \`${member.tok.t}\` (members: ${own.join(", ")})${sug ? `; did you mean \`${sug}\`?` : ""}`));
        return E_UNK();
      }
      if (!this.ctx.declType.has(k) && !this.ctx.structured.has(k)) {
        // the type to suggest comes from the member: a TIMER's, a COUNTER's, or neither
        const m = member.tok.t.toUpperCase();
        const timer = ["EN", "TT"].includes(m);
        const counter = ["CU", "CD", "OV", "UN"].includes(m);
        const both = ["DN", "PRE", "ACC"].includes(m);
        const text = ["LEN", "DATA"].includes(m);
        const head = `type of \`${idTok.t}\` unknown (it has member \`.${member.tok.t}\`)`;
        diags.push(
          text
            ? error("E402", spanOf(idTok), `${head}: add \`tag ${idTok.t} : STRING\``, "declare the type with a `tag` line")
            : timer || counter || both
            ? error("E402", spanOf(idTok), `${head}: add \`tag ${idTok.t} : ${counter ? "COUNTER" : "TIMER"}\`${both ? ` (or \`COUNTER\`)` : ""}`, "declare the type with a `tag` line")
            : error("E402", spanOf(idTok), `${head}: not a TIMER or COUNTER member; declare it with its type, \`tag ${idTok.t} : MyType\` (a \`type\` block or an \`aoi\` block)`,
                "declare the type with a `type` block (a structure) or an `aoi` block (an Add-On Instruction)"),
        );
      }
      return E_UNK();
    }
    return { cls: "tag", tag: ref, tags: [], real: false };
  }
}
