/**
 * Stage 2 of the tag analysis: every unit of code (an action, a condition, an ST routine, a ladder
 * rung's parts) is scanned, split into statements and read for type evidence; ST slips are
 * reported (E406, E407, E420, E601, E602, W402, W403).
 */
import { type ActionLine, type ActionNode, type AfterTerm, type SourceText, type StepNode, type Sugar, key, walk } from "../../model/ast.js";
import { type Diagnostic, error, warning } from "../../model/diagnostics.js";
import { COUNTER_BOXES, TIMER_BOXES, parts, type LNode } from "../../ladder/model.js";
import { type LineIn, type Scan, type Tok, scan } from "../lexer.js";
import type { TagContext } from "./context.js";
import { type E, E_UNK, ExprParser, consumeArg, consumeBool, consumeInt, emitNumeric } from "./expr.js";
import { spanOf } from "./shared.js";

type SegKind = "stmt" | "bool" | "int" | "for";
interface Seg {
  toks: Tok[];
  kind: SegKind;
  semi?: Tok;
}

/** Reads every routine of the program, in file order. */
export function readRoutines(ctx: TagContext): void {
  for (const r of ctx.program.routines) {
    if (r.kind === "st") {
      ctx.currentRoutine = r.name.text;
      if (r.body.length) processUnit(ctx, r.body.map(toLines), false, `routine \`${r.name.text}\``);
      continue;
    }
    if (r.kind === "ladder") {
      ctx.currentRoutine = r.name.text;
      for (const g of r.rungs) {
        if (g.body) ladderUnits(ctx, g.body);
        else if (g.neutral) processUnit(ctx, [toLines(g.neutral)], false, `routine \`${r.name.text}\``);
      }
      continue;
    }
    ctx.currentRoutine = r.name?.text ?? "";
    for (const el of walk(r.chart.body)) {
      if (el.kind === "step") {
        for (const a of el.actions) processAction(ctx, el, a);
      } else if (el.kind === "transition") {
        if (el.condition.text.length && !el.else) processUnit(ctx, [toLines(el.condition)], true, undefined, undefined, el.after);
      }
    }
  }
}

const boundary = (u: string): SegKind | undefined => {
  switch (u) {
    case "IF":
    case "ELSIF":
    case "WHILE":
    case "UNTIL":
      return "bool";
    case "CASE":
    case "TO":
    case "BY":
      return "int";
    case "FOR":
      return "for";
    case "THEN":
    case "ELSE":
    case "DO":
    case "OF":
    case "REPEAT":
    case "END_IF":
    case "END_CASE":
    case "END_FOR":
    case "END_WHILE":
    case "END_REPEAT":
    case "EXIT":
    case "RETURN":
      return "stmt";
    default:
      return undefined;
  }
};

const segments = (toks: Tok[], initial: SegKind): Seg[] => {
  const out: Seg[] = [];
  let cur: Tok[] = [];
  let kind = initial;
  const flush = (semi?: Tok): void => {
    if (cur.length) out.push({ toks: cur, kind, semi });
    cur = [];
  };
  for (const t of toks) {
    if (t.k === "p" && t.t === ";") {
      flush(t);
      kind = initial === "bool" ? "bool" : "stmt";
    } else if (t.k === "kw" && boundary(t.u) !== undefined) {
      flush();
      kind = boundary(t.u) as SegKind;
    } else cur.push(t);
  }
  flush();
  return out;
};

const isAssign = (t: Tok): boolean => t.k === "op" && (t.t === ":=" || t.t === "[:=]");
const depth0 = (toks: Tok[], pred: (t: Tok) => boolean): number => {
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i] as Tok;
    if (t.k === "p" && (t.t === "(" || t.t === "[")) depth++;
    else if (t.k === "p" && (t.t === ")" || t.t === "]")) depth = Math.max(0, depth - 1);
    else if (depth === 0 && pred(t)) return i;
  }
  return -1;
};

const assignEvidence = (ctx: TagContext, lhs: E, rhs: E): void => {
  const a = lhs.cls === "tag" ? lhs.tag : undefined;
  switch (rhs.cls) {
    case "lit":
      if (!a) return;
      if (rhs.lit === "str") ctx.evid(a, "STRING");
      else if (rhs.lit === "real") ctx.evid(a, "REAL", false, true);
      else if (rhs.lit === "int") ctx.evid(a, "DINT");
      else if (rhs.lit === "int01") ctx.evid(a, "BOOL", true);
      else if (rhs.lit === "bool") ctx.evid(a, "BOOL");
      return;
    case "tag":
      if (a && rhs.tag) ctx.union(a.key, rhs.tag.key);
      return;
    case "arith":
      emitNumeric(ctx, rhs, rhs.real);
      if (a) ctx.evid(a, rhs.real ? "REAL" : "DINT");
      return;
    case "bool":
      if (a) ctx.evid(a, "BOOL", false, false, !!rhs.logic);
      return;
    default:
  }
};

/**
 * Tokens of a sugar line (SPEC §4.3): `name [:=] 1 ;` / `name := 1 ;` / `name := 0 ;` per
 * name. The name tokens sit on the names; the others are empty, at the end of each name.
 */
const sugarTokens = (line: number, sg: Sugar): Tok[] => {
  const out: Tok[] = [];
  const op = sg.verb === "on" ? "[:=]" : ":=";
  const v = sg.verb === "reset" ? 0 : 1;
  for (const nm of sg.names) {
    const col = nm.span.col;
    const end = nm.span.endCol ?? col + nm.text.length;
    out.push(
      { k: "id", t: nm.text, u: nm.text.toUpperCase(), line, col, end },
      { k: "op", t: op, u: op, line, col: end, end },
      { k: "num", t: String(v), u: String(v), line, col: end, end, real: false, val: v },
      { k: "p", t: ";", u: ";", line, col: end, end },
    );
  }
  return out;
};

/**
 * One unit of code.
 * `label`: what the W402 message names, e.g. "the action of `fill`".
 * `sugar`: sugar lines of the unit (by line number), analyzed as their expansion.
 * `after`: the `after 5s` terms of a condition (SPEC §4.4), analyzed as a Boolean operand
 * (they become `step.T >= ms` on export and hold no tag).
 */
function processUnit(
  ctx: TagContext,
  lines: LineIn[],
  isCond: boolean,
  label = "the action",
  sugar: ReadonlyMap<number, Sugar> = new Map(),
  after: readonly AfterTerm[] = [],
): void {
  const { diags } = ctx;
  const sc = unitTokens(ctx, lines, sugar, after);
  const toks = sc.toks;
  checkBrackets(ctx, sc);

  // E602: `call` anywhere in a condition (SPEC §4.5)
  if (isCond) {
    const callTok = toks.find((t) => t.k === "id" && key(t.t) === "call");
    if (callTok) {
      diags.push(error("E602", spanOf(callTok), "`call` is a statement: it can't be used in a condition", "call the routine from an action, or test its result in the condition"));
      return;
    }
  }

  // W402: the last code token of an action must be `;`
  if (!isCond && toks.length) {
    const last = toks[toks.length - 1] as Tok;
    if (!(last.k === "p" && last.t === ";")) {
      diags.push(warning("W402", spanOf(last), `${label} doesn't end with \`;\``, "end the last statement with `;`"));
    }
  }

  readStatements(ctx, sc, isCond);
}

/**
 * The tokens of a unit: sugar lines replaced by their expansion, `after` terms by TRUE, and
 * `==` / `!=` read as `=` / `<>` after E420.
 */
function unitTokens(ctx: TagContext, lines: LineIn[], sugar: ReadonlyMap<number, Sugar>, after: readonly AfterTerm[]): Scan {
  let input = sugar.size ? lines.map((l) => (sugar.has(l.line) ? { ...l, text: "" } : l)) : lines;
  if (after.length && input[0]) {
    let text = input[0].text;
    for (const a of after) text = text.slice(0, a.start) + " ".repeat(a.end - a.start) + text.slice(a.end);
    input = [{ ...input[0], text }, ...input.slice(1)];
  }
  const sc = scan(input);
  if (sugar.size) {
    const synth = [...sugar].flatMap(([line, sg]) => sugarTokens(line, sg));
    // a sugar line has no tokens of its own: a stable sort by line puts its tokens in place
    sc.toks = [...sc.toks, ...synth].sort((a, b) => a.line - b.line);
  }
  if (after.length && input[0]) {
    const { line, col } = input[0];
    const synth = after.map((a): Tok => ({ k: "kw", t: "TRUE", u: "TRUE", line, col: col + a.start, end: col + a.end }));
    sc.toks = [...sc.toks, ...synth].sort((a, b) => a.line - b.line || a.col - b.col);
  }
  const toks = sc.toks;
  // `==` and `!=` (C style): Logix ST writes `=` and `<>`, and Studio rejects the others (E420)
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i]!;
    const b = toks[i + 1]!;
    if (b.t !== "=" || a.line !== b.line || b.col !== a.end || (a.t !== "=" && a.t !== "!")) continue;
    const want = a.t === "=" ? "=" : "<>";
    const span = { line: a.line, col: a.col, endLine: b.line, endCol: b.end };
    ctx.diags.push({
      ...error("E420", span, `\`${a.t}=\` is not an operator in Logix ST: write \`${want}\``, a.t === "=" ? "`=` compares (`fill.Count = 5`); `:=` assigns" : "`<>` means not equal (`fill.Count <> 5`)"),
      fix: { label: `Write ${want}`, text: want },
    });
    // read on as the operator meant, so the rest of the line is checked as usual
    toks.splice(i, 2, { ...a, k: "op", t: want, u: want, end: b.end });
  }
  return sc;
}

/** E407: an unterminated string, else unbalanced brackets (one per unit). */
function checkBrackets(ctx: TagContext, sc: Scan): void {
  const bad = sc.unterminated[0];
  if (bad) {
    const q = bad.t.charAt(0);
    ctx.diags.push(error("E407", spanOf(bad), `ST string ${q} is not closed: add ${q}`));
    return;
  }
  const stack: Tok[] = [];
  let problem: Diagnostic | undefined;
  for (const t of sc.toks) {
    if (t.k !== "p") continue;
    if (t.t === "(" || t.t === "[") stack.push(t);
    else if (t.t === ")" || t.t === "]") {
      const open = stack.pop();
      const want = t.t === ")" ? "(" : "[";
      if (!open) {
        problem = error("E407", spanOf(t), `unbalanced \`${t.t}\`: there is no matching \`${want}\``);
        break;
      }
      if (open.t !== want) {
        problem = error("E407", spanOf(open), `unbalanced \`${open.t}\`: it is closed by \`${t.t}\``);
        break;
      }
    }
  }
  if (!problem && stack.length) {
    const open = stack[stack.length - 1] as Tok;
    problem = error("E407", spanOf(open), `unbalanced \`${open.t}\`: missing \`${open.t === "(" ? ")" : "]"}\``);
  }
  if (problem) ctx.diags.push(problem);
}

/** Each statement (or each part of a condition): `call`, an assignment, or an expression. */
function readStatements(ctx: TagContext, sc: Scan, isCond: boolean): void {
  const { diags, calls } = ctx;
  const mkParser = (ts: Tok[]): ExprParser => new ExprParser(ctx, ts, sc);
  for (const seg of segments(sc.toks, isCond ? "bool" : "stmt")) {
    let ts = seg.toks;
    const ai0 = depth0(ts, isAssign);
    if (!isCond && seg.kind === "stmt") {
      // CASE label (`1, 2:` or `3..5:`): skipped
      // (not the colons of an I/O address: `Local:2:O.Data.3`, glued to what is around them)
      const ci = depth0(ts, (t) => {
        if (t.k !== "p" || t.t !== ":") return false;
        const i = ts.indexOf(t);
        const a = ts[i - 1];
        const b = ts[i + 1];
        return !(a && b && a.end === t.col && b.col === t.end);
      });
      if (ci >= 0 && (ai0 < 0 || ci < ai0)) ts = ts.slice(ci + 1);
    }
    if (!ts.length) continue;
    // `call routine;` (SPEC §4.5)
    const c0 = ts[0] as Tok;
    if (c0.k === "id" && key(c0.t) === "call") {
      const target = ts[1];
      const end = ts[ts.length - 1] as Tok;
      const whole = { line: c0.line, col: c0.col, endLine: end.line, endCol: end.end };
      if (isCond) {
        diags.push(error("E602", whole, "`call` is a statement: it can't be used in a condition", "call the routine from an action, or test its result in the condition"));
      } else if (ts.length === 2 && target && target.k === "id") {
        calls.push({ name: target.t, span: spanOf(target), via: "call", from: ctx.currentRoutine });
      } else {
        diags.push(error("E601", whole, "write `call routine_name;`", "one routine name after `call`, then `;`"));
      }
      continue;
    }
    const ai = depth0(ts, isAssign);
    if (ai >= 0) {
      const opTok = ts[ai] as Tok;
      const lp = mkParser(ts.slice(0, ai));
      const lhsAll = lp.top();
      const lhs = lhsAll[0] ?? E_UNK();
      for (const x of lhsAll.slice(1)) consumeArg(ctx, x);
      const rp = mkParser(ts.slice(ai + 1));
      const rhsAll = rp.top();
      const rhs = rhsAll[0] ?? E_UNK();
      for (const x of rhsAll.slice(1)) consumeArg(ctx, x);
      if (isCond) {
        diags.push(error("E406", spanOf(opTok), `\`${opTok.t}\` in a condition: did you mean \`=\`?`, "a condition compares with `=`; assignments belong in actions"));
        consumeArg(ctx, rhs);
      } else if (seg.kind === "for") {
        if (lhs.tag) ctx.evid(lhs.tag, "DINT");
        consumeInt(ctx, rhs);
      } else assignEvidence(ctx, lhs, rhs);
      continue;
    }
    const p = mkParser(ts);
    const es = p.top();
    const first = es[0] ?? E_UNK();
    if (seg.kind === "bool") consumeBool(ctx, first);
    else if (seg.kind === "int" || seg.kind === "for") consumeInt(ctx, first);
    else if (isCond) consumeBool(ctx, first);
    else consumeArg(ctx, first);
    for (const x of es.slice(1)) consumeArg(ctx, x);
    if (!isCond && seg.kind === "stmt" && depth0(ts, (t) => t.k === "op" && t.t === "=") >= 0) {
      const a = ts[0] as Tok;
      const b = seg.semi ?? (ts[ts.length - 1] as Tok);
      diags.push(warning("W403", spanOf(a), `\`${p.sliceText(a, b)}\` compares and does nothing; did you mean \`:=\`?`, "assignment is `:=`; `=` only compares"));
    }
  }
}

const toLines = (st: SourceText): LineIn => ({ text: st.text, line: st.span.line, col: st.span.col });

/** W402 names the qualifier when the step has several actions or a non-N one (SPEC §4.3). */
const actionLabel = (step: StepNode, a: ActionNode): string =>
  step.actions.length === 1 && a.qualifier === "N"
    ? `the action of \`${step.name.text}\``
    : `the ${a.qualifier} action of \`${step.name.text}\``;

function processAction(ctx: TagContext, step: StepNode, a: ActionNode): void {
  const sugar = new Map<number, Sugar>();
  for (const l of a.lines as ActionLine[]) if (l.sugar) sugar.set(l.span.line, l.sugar);
  processUnit(ctx, a.lines.map(toLines), false, actionLabel(step, a), sugar);
  // sugar tags are BOOL (SPEC §4.3); a name that is not a tag (a step: E400) gets none
  for (const sg of sugar.values()) {
    for (const nm of sg.names) {
      const k = key(nm.text);
      if (ctx.recs.has(k) && !ctx.stepsByKey.has(k)) ctx.evid({ key: k, name: nm.text, span: nm.span }, "BOOL");
    }
  }
}

/** A ladder rung's tags: contacts and coils are BOOL, boxes as ST (SPEC §4.6). */
function ladderUnits(ctx: TagContext, body: LNode): void {
  const direct = (t: SourceText): void => {
    // an element of a declared array (`[TON t[1] 2s]`, Phase 6a-3), or a member of a structure
    // (`[TON p.t 2s]`, 6a-4), is a use of the array or of the structure
    const base = /^(\w+)\s*[[.]/.exec(t.text)?.[1];
    if (base && (ctx.declDims.has(key(base)) || ctx.structDecl.has(key(base)))) {
      ctx.getRec(key(base)).uses.push({ name: base, span: { ...t.span, endCol: t.span.col + base.length } });
      return;
    }
    ctx.getRec(key(t.text)).uses.push({ name: t.text, span: t.span });
  };
  for (const p of parts(body)) {
    switch (p.k) {
      case "no":
      case "nc":
      case "coil":
        processUnit(ctx, [toLines(p.tag)], true);
        break;
      case "cmp":
        processUnit(ctx, [toLines(p.text)], true);
        break;
      case "rising": {
        processUnit(ctx, [toLines(p.tag)], true);
        const ref = { key: key(p.storage), name: p.storage, span: p.tag.span };
        ctx.getRec(ref.key).uses.push({ name: p.storage, span: p.tag.span });
        ctx.evid(ref, "BOOL");
        break;
      }
      case "box": {
        if (p.stmt) {
          processUnit(ctx, [{ text: `${p.stmt.text};`, line: p.stmt.span.line, col: p.stmt.span.col }], false);
          break;
        }
        if (ctx.aois.has(key(p.name))) {
          // an Add-On Instruction (Phase 6b): checked as its ST call, `GEMMA(Gma)`
          const at = p.args[0]?.span ?? p.span;
          const text = `${p.name}(${p.args.map((a) => a.text).join(", ")});`;
          processUnit(ctx, [{ text, line: at.line, col: Math.max(1, at.col - p.name.length - 1) }], false);
          break;
        }
        const [a0, a1] = p.args;
        if (!a0) break;
        if (TIMER_BOXES.has(p.name) || COUNTER_BOXES.has(p.name) || p.name === "RES") {
          direct(a0);
          break;
        }
        if (p.name === "GSV" || p.name === "SSV") {
          // the class, the instance and the attribute are object names; the last argument is the tag
          const last = p.args[3];
          if (last && last.text !== "?") processUnit(ctx, [{ text: `F(${last.text});`, line: last.span.line, col: last.span.col - 2 }], false);
          break;
        }
        if (p.name === "JSR" || p.name === "SFR" || p.name === "SFP") {
          const text = `${p.name}(${a0.text}${p.name === "JSR" ? ",0" : a1 ? `, ${a1.text}` : ""});`;
          processUnit(ctx, [{ text, line: a0.span.line, col: a0.span.col - p.name.length - 1 }], false);
          break;
        }
        for (const a of p.args) {
          if (/^-?\d/.test(a.text) || a.text === "?") continue;
          processUnit(ctx, [{ text: `F(${a.text});`, line: a.span.line, col: a.span.col - 2 }], false);
        }
        break;
      }
      default:
        break;
    }
  }
}
