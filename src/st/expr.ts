/**
 * ST expressions for the logic checks and the simulation (Phase 4e): a parser to a small tree,
 * an evaluator, and the satisfiability of a Boolean condition. Covers what qSFC conditions and
 * the simulation's minimal ST use: AND OR XOR NOT, comparisons, + - * / MOD **, literals,
 * tags, members (`fill.done`, `t1.DN`), `after 5s`. Anything else parses as "unknown". Pure.
 */
import { READABLE_MEMBERS } from "../model/ast.js";
import { scan, type Tok } from "../tags/lexer.js";
import { readStringLiteral } from "../model/types.js";

export type Expr =
  /** `int`: written without a decimal point or exponent (`7`, not `7.0`). */
  | { k: "num"; v: number; int?: boolean }
  | { k: "bool"; v: boolean }
  /** A STRING literal (Phase 6a-2), `'Batch A'`, its value with the `$` escapes read. */
  | { k: "str"; v: string }
  /** A tag, or a member path (`fill.DN`, lower case, readable members written as Studio's). */
  | { k: "var"; path: string; text: string; from: number; to: number }
  | { k: "after"; ms: number; text: string; from: number; to: number }
  /**
   * A path with indexes (Phase 6a-3, 6a-4): `levels[i]`, `l1.pumps[i].speed`. `parts`: the name,
   * then `.member` strings (lower case) and index expressions, in order.
   */
  | { k: "elem"; parts: Array<string | Expr>; text: string; from: number; to: number }
  | { k: "not"; a: Expr }
  | { k: "neg"; a: Expr }
  | { k: "bin"; op: "AND" | "OR" | "XOR" | "+" | "-" | "*" | "/" | "MOD" | "**"; a: Expr; b: Expr }
  | { k: "cmp"; op: "=" | "<>" | "<" | ">" | "<=" | ">="; a: Expr; b: Expr; from: number; to: number }
  /**
   * A function's call, `ABS(x - 5)` (6c): evaluated by the simulation (LOGIX_FUNCTIONS, and the
   * ladder CPT names in LADDER_FUNCTIONS); undecidable for the logic checks.
   */
  | { k: "fn"; name: string; args: Expr[]; text: string; from: number; to: number }
  | { k: "unknown"; text: string };

const DUR = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/i;

/**
 * Logix ST's functions (Studio 5000 Logix Designer help, "Use arithmetic operators and functions",
 * read 2026-12-14): one numeric argument each. "same": the argument's type (DINT stays DINT);
 * "real": a REAL; "whole": a whole number, so `TRUNC(r) / 2` drops the fraction **[Verify]**. MIN, MAX, LIMIT, SEL, EXP are not among them (Studio refuses them).
 */
export const LOGIX_FUNCTIONS: Readonly<Record<string, "same" | "real" | "whole">> = {
  ABS: "same", ACOS: "real", ASIN: "real", ATAN: "real", COS: "real", DEG: "real", LN: "real",
  LOG: "real", RAD: "real", SIN: "real", SQRT: "real", TAN: "real", TRUNC: "whole",
};
/** A ladder CPT / CMP expression's names for the same functions (the instructions' mnemonics). */
export const LADDER_FUNCTIONS: Readonly<Record<string, string>> = { ACS: "ACOS", ASN: "ASIN", ATN: "ATAN", SQR: "SQRT", TRN: "TRUNC" };
/** A function call's name as Logix ST writes it (`SQR` → `SQRT`), or undefined for none. */
const fnName = (name: string): string | undefined => {
  const u = name.toUpperCase();
  return LOGIX_FUNCTIONS[u] ? u : LADDER_FUNCTIONS[u];
};

/** The token of a function call's name (for the syntax check's messages; kept off the tree). */
export const fnToken = new WeakMap<Expr, Tok>();

/**
 * Why a call isn't a Logix ST function call (6c, E426): an unknown name, or not one argument.
 * `ladder`: the ladder names (SQR, TRN…) are allowed too.
 */
export function functionProblem(e: Extract<Expr, { k: "fn" }>, ladder = false): string | undefined {
  const u = e.name.toUpperCase();
  if (!LOGIX_FUNCTIONS[u] && !(ladder && LADDER_FUNCTIONS[u])) {
    const hint = { MIN: "an IF", MAX: "an IF", LIMIT: "an IF (or the LIM instruction in ladder)", SEL: "an IF", EXP: "`**`" }[u];
    return `\`${e.name}\` is not a function of Logix ST${hint ? `: write it with ${hint}` : ""} (functions: ${Object.keys(LOGIX_FUNCTIONS).join(", ")})`;
  }
  if (e.args.length !== 1) return `\`${e.name}\` takes one value, not ${e.args.length}`;
  return undefined;
}

/** Every function call in an expression. */
export function functionCalls(e: Expr, out: Array<Extract<Expr, { k: "fn" }>> = []): Array<Extract<Expr, { k: "fn" }>> {
  switch (e.k) {
    case "fn":
      out.push(e);
      e.args.forEach((a) => functionCalls(a, out));
      break;
    case "not":
    case "neg":
      functionCalls(e.a, out);
      break;
    case "bin":
    case "cmp":
      functionCalls(e.a, out);
      functionCalls(e.b, out);
      break;
    case "elem":
      e.parts.forEach((p) => typeof p !== "string" && functionCalls(p, out));
      break;
  }
  return out;
}
const UNIT: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000 };

/** Parses an expression; `from` / `to` of vars and comparisons are offsets in `text`. */
export function parseExpr(text: string): Expr {
  const toks = scan([{ text, line: 1, col: 1 }]).toks;
  const r = readExpr(toks, 0, toks.length, text, (t) => t.col - 1);
  return r.bad || r.next < toks.length ? { k: "unknown", text } : r.e;
}

/** Why an expression can't be read (6c, the ST syntax check E425): the message, at `tok`. */
export interface ExprError {
  tok: Tok | undefined;
  message: string;
}

/**
 * The expression grammar on tokens (6c, one ST parser: src/st/parse.ts reads statements with it):
 * reads `toks[from..to)` as far as it goes. `off(t)` is token t's offset in `text`, for the spans.
 * `bad`: something couldn't be read (the caller makes the whole expression "unknown").
 */
export function readExpr(toks: readonly Tok[], from: number, to: number, src: string, off: (t: Tok) => number): { e: Expr; bad: boolean; next: number; err?: ExprError } {
  let i = from;
  const first = toks[from];
  const lastTok = toks[to - 1];
  const text = first && lastTok ? src.slice(off(first), off(lastTok) + lastTok.end - lastTok.col) : "";
  /** Offset in `src` after token t. */
  const endOf = (t: Tok): number => off(t) + t.end - t.col;
  const peek = (): Tok | undefined => (i < to ? toks[i] : undefined);
  const isKw = (t: Tok | undefined, u: string) => !!t && (t.k === "kw" || t.k === "id") && t.u === u;
  const isOp = (t: Tok | undefined, s: string) => !!t && (t.k === "op" || t.k === "p") && t.t === s;
  let bad = false;
  let err: ExprError | undefined;
  /** The first problem, for the syntax check. */
  const fail = (tok: Tok | undefined, message: string): void => {
    bad = true;
    err ??= { tok, message };
  };

  const or = (): Expr => {
    let a = xor();
    while (isKw(peek(), "OR")) {
      i++;
      a = { k: "bin", op: "OR", a, b: xor() };
    }
    return a;
  };
  const xor = (): Expr => {
    let a = and();
    while (isKw(peek(), "XOR")) {
      i++;
      a = { k: "bin", op: "XOR", a, b: and() };
    }
    return a;
  };
  const and = (): Expr => {
    let a = cmp();
    while (isKw(peek(), "AND") || isOp(peek(), "&")) {
      i++;
      a = { k: "bin", op: "AND", a, b: cmp() };
    }
    return a;
  };
  const cmp = (): Expr => {
    const start = peek();
    let a = add();
    for (;;) {
      const t = peek();
      if (t && t.k === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(t.t)) {
        i++;
        const b = add();
        const last = toks[i - 1]!;
        a = { k: "cmp", op: t.t as "=", a, b, from: start ? off(start) : 0, to: endOf(last) };
        continue;
      }
      return a;
    }
  };
  const add = (): Expr => {
    let a = mul();
    for (;;) {
      const t = peek();
      if (isOp(t, "+") || isOp(t, "-")) {
        i++;
        a = { k: "bin", op: t!.t as "+", a, b: mul() };
      } else return a;
    }
  };
  const mul = (): Expr => {
    let a = unary();
    for (;;) {
      const t = peek();
      if (isOp(t, "*") || isOp(t, "/")) {
        i++;
        a = { k: "bin", op: t!.t as "*", a, b: unary() };
      } else if (isKw(t, "MOD")) {
        i++;
        a = { k: "bin", op: "MOD", a, b: unary() };
      } else return a;
    }
  };
  // IEC 61131-3 / Logix precedence: ** binds tighter than unary - and NOT (-2 ** 2 = -4)
  const unary = (): Expr => {
    const t = peek();
    if (isKw(t, "NOT")) {
      i++;
      return { k: "not", a: unary() };
    }
    if (isOp(t, "-")) {
      i++;
      return { k: "neg", a: unary() };
    }
    if (isOp(t, "+")) {
      i++;
      return unary();
    }
    return pow();
  };
  const pow = (): Expr => {
    let a = primary();
    while (isOp(peek(), "**")) {
      i++;
      // the exponent may carry a sign: 2 ** -1
      const t = peek();
      const b = isOp(t, "-") || isOp(t, "+") ? unary() : primary();
      a = { k: "bin", op: "**", a, b };
    }
    return a;
  };
  const primary = (): Expr => {
    const t = peek();
    if (!t) {
      const prev = i > from ? toks[i - 1] : undefined;
      fail(prev, prev ? `\`${prev.t}\` needs a value after it` : "a value is missing");
      return { k: "unknown", text };
    }
    if (t.k === "num") {
      i++;
      const v = t.val ?? Number(t.t.replace(/_/g, ""));
      if (!Number.isFinite(v)) bad = true;
      // the lexer gives `val` for integer literals only (7, 16#FF), not for 7.0 or 1e3
      return typeof t.val === "number" ? { k: "num", v, int: true } : { k: "num", v };
    }
    if (isKw(t, "TRUE") || isKw(t, "FALSE")) {
      i++;
      return { k: "bool", v: t.u === "TRUE" };
    }
    if (t.k === "str") {
      i++;
      return { k: "str", v: readStringLiteral(t.t, 0).value };
    }
    if (isOp(t, "(")) {
      i++;
      const e = or();
      if (isOp(peek(), ")")) i++;
      else fail(peek() ?? t, peek() ? `unexpected \`${peek()!.t}\`: \`)\` expected` : "`(` is never closed: add `)`");
      return e;
    }
    if (t.k === "id" && t.u === "AFTER") {
      // `after 5s`: the lexer reads `5s` as a number followed by `s`
      const n = i + 1 < to ? toks[i + 1] : undefined;
      const u = i + 2 < to ? toks[i + 2] : undefined;
      const lit = n && u && n.end === u.col ? `${n.t}${u.t}` : n?.t ?? "";
      const m = DUR.exec(lit);
      if (m) {
        i += n && u && n.end === u.col ? 3 : 2;
        return { k: "after", ms: Number(m[1]) * UNIT[m[2]!.toLowerCase()]!, text: src.slice(off(t), endOf(toks[i - 1]!)), from: off(t), to: endOf(toks[i - 1]!) };
      }
    }
    if (t.k === "id") {
      i++;
      if (isOp(peek(), "(")) {
        // a function's call: its arguments, separated by `,`
        i++;
        const args: Expr[] = [];
        if (!isOp(peek(), ")")) {
          for (;;) {
            args.push(or());
            if (isOp(peek(), ",")) {
              i++;
              continue;
            }
            break;
          }
        }
        if (!isOp(peek(), ")")) {
          fail(peek() ?? t, peek() ? `unexpected \`${peek()!.t}\` in the arguments of \`${t.t}\`` : `the arguments of \`${t.t}\` are never closed: add \`)\``);
          return { k: "unknown", text };
        }
        const close = peek()!;
        i++;
        const call: Expr = { k: "fn", name: t.t, args, text: src.slice(off(t), endOf(close)), from: off(t), to: endOf(close) };
        fnToken.set(call, t);
        return call;
      }
      // an I/O address written in the code, `Local:1:I.Data.0` (its parts glued together): an operand
      if (isOp(peek(), ":") && peek()!.col === t.end && i + 1 < to && toks[i + 1]!.col === peek()!.end) {
        let last: Tok = t;
        while (i < to && toks[i]!.col === last.end && toks[i]!.line === last.line && !isOp(toks[i], "(")) last = toks[i++]!;
        return { k: "var", path: src.slice(off(t), endOf(last)).toLowerCase(), text: src.slice(off(t), endOf(last)), from: off(t), to: endOf(last) };
      }
      // a name, then members and indexes in any order: `fill.DN`, `levels[i]`, `l1.pumps[i].speed`
      let last: Tok = t;
      const parts: Array<string | Expr> = [t.t.toLowerCase()];
      let indexed = false;
      for (;;) {
        if (isOp(peek(), "[")) {
          i++;
          const index = or();
          if (!isOp(peek(), "]")) {
            fail(peek() ?? last, peek() ? `unexpected \`${peek()!.t}\` in an index: \`]\` expected` : "`[` is never closed: add `]`");
            return { k: "unknown", text };
          }
          last = peek()!;
          i++;
          parts.push(index);
          indexed = true;
          continue;
        }
        const m = i + 1 < to ? toks[i + 1] : undefined;
        if (isOp(peek(), ".") && isOp(m, "[")) {
          // `FOut.[i]`: a bit of an integer chosen at run time (Logix indirect bit address)
          parts.push(".");
          i++;
          indexed = true;
          continue;
        }
        if (isOp(peek(), ".") && m && (m.k === "id" || m.k === "kw" || m.k === "num")) {
          // a step's readable members (`fill.done` = `fill.DN`), outside arrays and structures
          const member = indexed ? m.t : (READABLE_MEMBERS[m.t.toLowerCase()] ?? m.t);
          parts.push(`.${member.toLowerCase()}`);
          last = m;
          i += 2;
          continue;
        }
        break;
      }
      const span = { text: src.slice(off(t), endOf(last)), from: off(t), to: endOf(last) };
      if (!indexed) return { k: "var", path: (parts as string[]).join(""), ...span };
      return { k: "elem", parts, ...span };
    }
    fail(t, `unexpected \`${t.t}\``);
    i++;
    return { k: "unknown", text };
  };

  if (i >= to) return { e: { k: "unknown", text }, bad: true, next: i, err: { tok: undefined, message: "a value is missing" } };
  const e = or();
  return err ? { e, bad, next: i, err } : { e, bad, next: i };
}

export function hasUnknown(e: Expr): boolean {
  switch (e.k) {
    case "unknown":
      return true;
    case "fn":
      return e.args.some(hasUnknown);
    case "not":
    case "neg":
      return hasUnknown(e.a);
    case "bin":
    case "cmp":
      return hasUnknown(e.a) || hasUnknown(e.b);
    default:
      return false;
  }
}

/** A tag's value: BOOL, a number, or a STRING (Phase 6a-2). */
export type Value = number | boolean | string;
export interface Env {
  /** A tag or member path (lower case). Unknown paths are 0 / FALSE. */
  get(path: string): Value;
  /** `after 5s`: has the step above been active that long? */
  after?(ms: number): boolean;
  /** Whether a path holds a whole number (DINT, BOOL, a timer's ACC…): `/` between two of them drops the fraction. */
  isInt?(path: string): boolean;
  /** A division or a MOD by zero (6c): the controller's minor fault (type 4, code 4); `divisor` as written ("" when not a tag). */
  divideByZero?(op: "/" | "MOD", divisor: string): void;
}

/** A divisor as written, for a note: a tag's path, a call; "" for a constant or an expression. */
const shown = (e: Expr): string => (e.k === "var" || e.k === "elem" || e.k === "fn" ? e.text : "");

/** Whether an expression is a whole number in Logix / IEC typing: DINT / DINT is a DINT (7 / 2 = 3). */
export function isIntExpr(e: Expr, env: Env): boolean {
  switch (e.k) {
    case "num":
      return !!e.int;
    case "bool":
    case "cmp":
    case "not":
      return true;
    case "var":
      return env.isInt?.(e.path) ?? false;
    case "elem":
      return env.isInt?.(e.parts.map((p) => (typeof p === "string" ? p : "[0]")).join("")) ?? false;
    case "neg":
      return isIntExpr(e.a, env);
    case "fn": {
      const f = fnName(e.name);
      if (f && LOGIX_FUNCTIONS[f] === "whole") return true;
      return !!f && LOGIX_FUNCTIONS[f] === "same" && e.args.length === 1 && isIntExpr(e.args[0]!, env);
    }
    case "bin":
      if (e.op === "**") return false;
      return isIntExpr(e.a, env) && isIntExpr(e.b, env);
    default:
      return false;
  }
}

const num = (v: Value): number => (typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "string" ? 0 : v);
const bool = (v: Value): boolean => (typeof v === "boolean" ? v : typeof v === "string" ? v !== "" : v !== 0);

export function evaluate(e: Expr, env: Env): Value {
  switch (e.k) {
    case "num":
      return e.v;
    case "bool":
    case "str":
      return e.v;
    case "var":
      return env.get(e.path);
    case "elem":
      return env.get(elementPath(e, env));
    case "after":
      return env.after ? env.after(e.ms) : false;
    case "fn":
      return callFunction(e, env);
    case "not": {
      // NOT of an integer is bitwise (Logix): NOT 5 = -6
      const v = evaluate(e.a, env);
      return typeof v === "number" ? ~Math.trunc(v) : !bool(v);
    }
    case "neg":
      return -num(evaluate(e.a, env));
    case "cmp": {
      const x = evaluate(e.a, env);
      const y = evaluate(e.b, env);
      if (typeof x === "string" || typeof y === "string") {
        // STRINGs compare character by character (Logix: by their codes)
        const a = String(x);
        const b = String(y);
        return e.op === "=" ? a === b : e.op === "<>" ? a !== b : e.op === "<" ? a < b : e.op === ">" ? a > b : e.op === "<=" ? a <= b : a >= b;
      }
      const a = num(x);
      const b = num(y);
      return e.op === "=" ? a === b : e.op === "<>" ? a !== b : e.op === "<" ? a < b : e.op === ">" ? a > b : e.op === "<=" ? a <= b : a >= b;
    }
    case "bin": {
      if (e.op === "AND" || e.op === "OR" || e.op === "XOR") {
        const x = evaluate(e.a, env);
        const y = evaluate(e.b, env);
        // two integers are combined bit by bit (Logix: DINT AND DINT is a DINT)
        if (typeof x === "number" && typeof y === "number") {
          const a = BigInt(Math.trunc(x));
          const b = BigInt(Math.trunc(y));
          return Number(BigInt.asIntN(64, e.op === "AND" ? a & b : e.op === "OR" ? a | b : a ^ b));
        }
        if (e.op === "AND") return bool(x) && bool(y);
        if (e.op === "OR") return bool(x) || bool(y);
        return bool(x) !== bool(y);
      }
      const a = num(evaluate(e.a, env));
      const b = num(evaluate(e.b, env));
      switch (e.op) {
        case "+":
          return a + b;
        case "-":
          return a - b;
        case "*":
          return a * b;
        case "/": {
          const whole = isIntExpr(e.a, env) && isIntExpr(e.b, env);
          if (b === 0) {
            // Logix (DIV): the dividend for an integer divide, infinity for a REAL one; a minor fault
            env.divideByZero?.("/", shown(e.b));
            return whole ? a : a === 0 ? NaN : a > 0 ? Infinity : -Infinity;
          }
          return whole ? Math.trunc(a / b) : a / b;
        }
        case "MOD":
          if (b === 0) {
            // Logix (MOD): 0, and a minor fault
            env.divideByZero?.("MOD", shown(e.b));
            return 0;
          }
          return a % b;
        default:
          return a ** b;
      }
    }
    default:
      return false;
  }
}

export const truthy = bool;

/**
 * A function's value (6c). Logix computes in REAL; a DINT argument of ABS / TRUNC stays whole.
 * SQRT of a negative value takes the root of its absolute value (Logix's SQR) **[Verify]**; LN / LOG
 * of 0 or less, ASIN / ACOS outside -1..1 give NaN (a math overflow in the controller). An unknown
 * function or a call that isn't one value gives 0 (the syntax check reports it, E426).
 */
function callFunction(e: Extract<Expr, { k: "fn" }>, env: Env): Value {
  const f = fnName(e.name);
  if (!f || e.args.length !== 1) return 0;
  const x = num(evaluate(e.args[0]!, env));
  switch (f) {
    case "ABS":
      return Math.abs(x);
    case "TRUNC":
      return Math.trunc(x);
    case "SQRT":
      return Math.sqrt(Math.abs(x));
    case "ACOS":
      return Math.acos(x);
    case "ASIN":
      return Math.asin(x);
    case "ATAN":
      return Math.atan(x);
    case "COS":
      return Math.cos(x);
    case "SIN":
      return Math.sin(x);
    case "TAN":
      return Math.tan(x);
    case "DEG":
      return (x * 180) / Math.PI;
    case "RAD":
      return (x * Math.PI) / 180;
    case "LN":
      return x > 0 ? Math.log(x) : NaN;
    default:
      return x > 0 ? Math.log10(x) : NaN;
  }
}

/** The path of an array element at the index's value now: `levels[3]`, `timers[1].dn`. */
export function elementPath(e: Extract<Expr, { k: "elem" }>, env: Env): string {
  return chainPath(e.parts, env);
}

/** A path with its indexes at their values now: `levels[2]`; after a lone `.`, a bit: `FOut.3`. */
export function chainPath(parts: ReadonlyArray<string | Expr>, env: Env): string {
  return parts.map((p, i) => (typeof p === "string" ? p : parts[i - 1] === "." ? `${Math.trunc(num(evaluate(p, env)))}` : `[${Math.trunc(num(evaluate(p, env)))}]`)).join("");
}

// ---- satisfiability (logic checks, SPEC §9 W700-W704) ------------------------------------------

/** An atom of a condition: a Boolean tag / member, an `after`, or a comparison of a tag with a number. */
interface Atoms {
  bools: Set<string>;
  /** Numeric tags compared with constants, and the constants they meet. */
  nums: Map<string, Set<number>>;
}

function collect(e: Expr, out: Atoms): boolean {
  switch (e.k) {
    case "var":
      out.bools.add(e.path);
      return true;
    case "after":
      out.bools.add(`after:${e.ms}`);
      return true;
    case "num":
    case "bool":
      return true;
    case "not":
      return collect(e.a, out);
    case "cmp": {
      const v = e.a.k === "var" && e.b.k === "num" ? [e.a.path, e.b.v] : e.b.k === "var" && e.a.k === "num" ? [e.b.path, e.a.v] : undefined;
      if (!v) return false;
      const set = out.nums.get(v[0] as string) ?? new Set<number>();
      set.add(v[1] as number);
      out.nums.set(v[0] as string, set);
      return true;
    }
    case "bin":
      if (!["AND", "OR", "XOR"].includes(e.op)) return false;
      return collect(e.a, out) && collect(e.b, out);
    default:
      return false;
  }
}

export interface Witness {
  bools: Map<string, boolean>;
  nums: Map<string, number>;
}

/**
 * A valuation that makes every condition of `all` true at once, or null when there is none;
 * undefined when it can't be decided (functions, arithmetic on tags, too many atoms).
 */
export function satisfiable(all: readonly Expr[], maxAtoms = 14): Witness | null | undefined {
  const atoms: Atoms = { bools: new Set(), nums: new Map() };
  for (const e of all) if (!collect(e, atoms)) return undefined;
  // a numeric tag is also used as a Boolean somewhere: undecidable here
  for (const n of atoms.nums.keys()) if (atoms.bools.has(n)) return undefined;
  const bools = [...atoms.bools];
  const nums = [...atoms.nums].map(([name, cs]) => {
    const sorted = [...cs].sort((a, b) => a - b);
    const cand = new Set<number>();
    for (const c of sorted) [c - 1, c - 0.5, c, c + 0.5, c + 1].forEach((x) => cand.add(x));
    return { name, cand: [...cand] };
  });
  let combos = 2 ** bools.length;
  for (const n of nums) combos *= n.cand.length;
  if (bools.length > maxAtoms || combos > 200000) return undefined;
  const valB = new Map<string, boolean>();
  const valN = new Map<string, number>();
  const env: Env = { get: (p) => (valN.has(p) ? valN.get(p)! : (valB.get(p) ?? false)), after: () => false };
  const afterEnv = (ms: number) => valB.get(`after:${ms}`) ?? false;
  env.after = afterEnv;
  const tryNums = (k: number): boolean => {
    if (k === nums.length) return all.every((e) => truthy(evaluate(e, env)));
    for (const c of nums[k]!.cand) {
      valN.set(nums[k]!.name, c);
      if (tryNums(k + 1)) return true;
    }
    return false;
  };
  for (let mask = 0; mask < 2 ** bools.length; mask++) {
    bools.forEach((b, j) => valB.set(b, (mask & (1 << j)) !== 0));
    // a longer `after` can't be true while a shorter one is false
    const afters = bools.filter((b) => b.startsWith("after:")).map((b) => [Number(b.slice(6)), valB.get(b)!] as const);
    if (afters.some(([ms, v]) => v && afters.some(([ms2, v2]) => ms2 < ms && !v2))) continue;
    if (tryNums(0)) return { bools: new Map(valB), nums: new Map(valN) };
  }
  return null;
}

/** A short reading of a witness, limited to the atoms of `of`: `ok AND big AND count = 5`. */
export function describeWitness(w: Witness, of: readonly Expr[]): string {
  const atoms: Atoms = { bools: new Set(), nums: new Map() };
  for (const e of of) collect(e, atoms);
  // the names as written (`Step_001.T`), not the lower-case paths
  const written = new Map<string, string>();
  const names = (e: Expr): void => {
    if (e.k === "var" && !written.has(e.path)) written.set(e.path, e.text);
    if (e.k === "not" || e.k === "neg") names(e.a);
    if (e.k === "bin" || e.k === "cmp") {
      names(e.a);
      names(e.b);
    }
  };
  of.forEach(names);
  const parts: string[] = [];
  for (const b of atoms.bools) {
    const v = w.bools.get(b);
    const name = b.startsWith("after:") ? `after ${Number(b.slice(6)) / 1000}s` : (written.get(b) ?? b);
    parts.push(v ? name : `NOT ${name}`);
  }
  for (const n of atoms.nums.keys()) parts.push(`${written.get(n) ?? n} = ${w.nums.get(n)}`);
  return parts.join(" AND ");
}
